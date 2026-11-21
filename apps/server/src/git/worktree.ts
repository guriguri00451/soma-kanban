import fs from 'node:fs/promises'
import path from 'node:path'
import { GitError, runGit } from './exec.js'

export interface WorktreeService {
  create(input: { projectPath: string; projectName: string; branch: string }): Promise<{ worktreePath: string; branch: string }>
  remove(input: { projectPath: string; worktreePath: string }): Promise<void>
  list(projectPath: string): Promise<Array<{ path: string; branch?: string }>>
}

const SLUG_MAX_LENGTH = 40
const TASK_ID_PREFIX_LENGTH = 8

export function worktreeBaseDir(projectPath: string, projectName: string): string {
  return path.join(projectPath, '..', '.soma-worktrees', projectName)
}

export function taskBranchName(title: string, taskId: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX_LENGTH)
    .replace(/-+$/g, '')
  return `task/${slug || 'task'}-${taskId.slice(0, TASK_ID_PREFIX_LENGTH)}`
}

export async function ensureSomaExcluded(repoOrWorktreePath: string): Promise<void> {
  const out = (await runGit(['rev-parse', '--git-path', 'info/exclude'], repoOrWorktreePath)).trim()
  // --git-path は cwd からの相対パスで返ることがある。worktree でも共有の exclude を指す
  const excludePath = path.resolve(repoOrWorktreePath, out)
  let current = ''
  try {
    current = await fs.readFile(excludePath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  if (current.split('\n').some((line) => line.trim() === '.soma/')) return
  await fs.mkdir(path.dirname(excludePath), { recursive: true })
  await fs.appendFile(excludePath, `${current === '' || current.endsWith('\n') ? '' : '\n'}.soma/\n`)
}

async function assertValidBranch(branch: string): Promise<void> {
  if (branch === '') throw new RangeError('ブランチ名が空です')
  if (branch.startsWith('-')) throw new RangeError(`ブランチ名は "-" で始められません: ${branch}`)
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(branch)) throw new RangeError('ブランチ名に空白・制御文字は使えません')
  if (branch.includes('..')) throw new RangeError(`ブランチ名に ".." は使えません: ${branch}`)
  try {
    await runGit(['check-ref-format', '--branch', branch], process.cwd())
  } catch (error) {
    if (error instanceof GitError) throw new RangeError(`ブランチ名が git の規則に合いません: ${branch}`)
    throw error
  }
}

async function pathExists(p: string): Promise<boolean> {
  try { await fs.lstat(p); return true } catch { return false }
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

async function assertInsideBaseDir(projectPath: string, worktreePath: string): Promise<void> {
  const base = worktreeBaseDir(projectPath, '')
  const baseParent = path.resolve(base)
  const target = path.resolve(worktreePath)
  const realBase = await fs.realpath(baseParent).catch(() => undefined)
  const lexicalOk = isInside(baseParent, target) || (realBase !== undefined && isInside(realBase, target))
  if (!lexicalOk) throw new RangeError(`.soma-worktrees の外のパスは削除できません: ${worktreePath}`)

  const realTarget = await fs.realpath(target).catch(() => undefined)
  if (!realBase || !realTarget || !isInside(realBase, realTarget)) {
    throw new RangeError(`.soma-worktrees の外、または存在しないパスは削除できません: ${worktreePath}`)
  }
}

const DIRTY_PATTERN = /modified or untracked|contains modified|use --force|uncommitted/i

export function createWorktreeService(): WorktreeService {
  return {
    async create({ projectPath, projectName, branch }) {
      await assertValidBranch(branch)
      const worktreePath = path.join(worktreeBaseDir(projectPath, projectName), branch.replace(/\//g, '-'))

      const branchExists = await runGit(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], projectPath)
        .then(() => true, () => false)
      if (branchExists) throw new GitError(`同名のブランチがあります: ${branch}`, '', ['worktree', 'add'])
      if (await pathExists(worktreePath)) {
        throw new GitError(`作成先が既に存在します: ${worktreePath}`, '', ['worktree', 'add'])
      }

      await fs.mkdir(path.dirname(worktreePath), { recursive: true })
      await runGit(['worktree', 'add', '-b', branch, '--', worktreePath], projectPath)
      await ensureSomaExcluded(worktreePath)
      return { worktreePath, branch }
    },

    async remove({ projectPath, worktreePath }) {
      await assertInsideBaseDir(projectPath, worktreePath)
      try {
        await runGit(['worktree', 'remove', '--', worktreePath], projectPath)
      } catch (error) {
        if (error instanceof GitError && DIRTY_PATTERN.test(error.stderr)) {
          throw new GitError(`未コミットの変更があるため削除しません: ${worktreePath}`, error.stderr, error.args)
        }
        throw error
      }
    },

    async list(projectPath) {
      const out = await runGit(['worktree', 'list', '--porcelain'], projectPath)
      return out.split('\n\n').filter((block) => block.trim() !== '').map((block) => {
        const lines = block.split('\n')
        const worktree = lines.find((l) => l.startsWith('worktree '))!.slice('worktree '.length)
        const ref = lines.find((l) => l.startsWith('branch '))?.slice('branch '.length)
        return { path: worktree, branch: ref?.replace(/^refs\/heads\//, '') }
      })
    },
  }
}
