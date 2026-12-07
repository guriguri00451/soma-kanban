import { constants as fsConstants } from 'node:fs'
import fs, { type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import { validateSharedFiles } from '@soma-kanban/shared'
import { NO_FOLLOW_FLAGS } from '../review/safe-open.js'
import { GitError, runGit } from './exec.js'

export interface WorktreeService {
  /** sharedFiles はメインのチェックアウトから symlink で用意する相対パス。用意できなくても作成は失敗させない */
  create(input: { projectPath: string; projectName: string; branch: string; sharedFiles?: readonly string[] }): Promise<{ worktreePath: string; branch: string }>
  /** assertClean と同じ確認を通ってから、共有リンクを外して消す。dirty・確認できない worktree は消さない */
  remove(input: { projectPath: string; worktreePath: string }): Promise<void>
  /** 何も変えずに調べ、未コミットの変更か未追跡ファイル（create が作った共有リンクは除く）があれば UncommittedChangesError、status を得られなければ WorktreeStatusError を投げる */
  assertClean(input: { projectPath: string; worktreePath: string }): Promise<void>
  list(projectPath: string): Promise<Array<{ path: string; branch?: string }>>
}

const SLUG_MAX_LENGTH = 40
const TASK_ID_PREFIX_LENGTH = 8

export class UncommittedChangesError extends GitError {
  constructor(worktreePath: string, stderr: string, args: string[]) {
    super(`未コミットの変更があるため削除しません: ${worktreePath}`, stderr, args)
  }
}

export class WorktreeStatusError extends GitError {
  constructor(worktreePath: string, cause: unknown, args: string[]) {
    super(`worktree の状態を確認できないため削除しません: ${worktreePath}`, cause instanceof GitError ? cause.stderr : String(cause), args)
  }
}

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

const UNSAFE_EXCLUDE_MESSAGE = 'git の exclude ファイルの場所が安全でないため .soma/ を追記しません'
const SOMA_EXCLUDE_LINE = '.soma/'

/**
 * worktree の `.git` ファイル（`gitdir: ...`）から共通 git ディレクトリを求める。
 * `.git` はエージェントが書き換えられるので、git が worktree 登録時に書く逆向きの参照
 * （`<gitdir>/gitdir` がこの worktree の `.git` を指す）が一致するものだけを信用する。
 * 細工した gitdir はこの逆参照を持たないため、外のディレクトリを指せない。
 */
async function commonDirFromWorktree(realWorktree: string, dotGitFile: string): Promise<string> {
  const match = /^gitdir:\s*(.+?)\s*$/m.exec(await fs.readFile(dotGitFile, 'utf8'))
  if (!match) throw new RangeError(UNSAFE_EXCLUDE_MESSAGE)
  const gitDir = await fs.realpath(path.resolve(realWorktree, match[1]!))
  const worktreesDir = path.dirname(gitDir)
  if (path.basename(worktreesDir) !== 'worktrees') throw new RangeError(UNSAFE_EXCLUDE_MESSAGE)
  const backLink = (await fs.readFile(path.join(gitDir, 'gitdir'), 'utf8')).trim()
  if (await fs.realpath(backLink).catch(() => undefined) !== path.join(realWorktree, '.git')) {
    throw new RangeError(UNSAFE_EXCLUDE_MESSAGE)
  }
  return path.dirname(worktreesDir)
}

/**
 * `.soma/` を共有の info/exclude に追記する。
 * `projectPath`（プロジェクト本体、信頼できる側）を渡すと、そこから共通 git ディレクトリを求める。
 * 省略時は第1引数が worktree でも動くが、`.git` ファイルは逆参照で検証したものだけ使う。
 * どちらの場合も、追記先の実パスが共通 git ディレクトリ配下であることを確かめてから開く。
 */
export async function ensureSomaExcluded(repoOrWorktreePath: string, projectPath?: string): Promise<void> {
  await appendExcludeLine(await resolveCommonDir(repoOrWorktreePath, projectPath), SOMA_EXCLUDE_LINE)
}

async function resolveCommonDir(repoOrWorktreePath: string, projectPath?: string): Promise<string> {
  const anchor = await fs.realpath(projectPath ?? repoOrWorktreePath)
  const dotGitPath = path.join(anchor, '.git')
  const dotGit = await fs.lstat(dotGitPath).catch(() => undefined)
  if (dotGit?.isDirectory()) {
    const out = (await runGit(['rev-parse', '--git-common-dir'], anchor)).trim()
    return fs.realpath(path.resolve(anchor, out))
  }
  if (dotGit?.isFile() && projectPath === undefined) return commonDirFromWorktree(anchor, dotGitPath)
  throw new RangeError(UNSAFE_EXCLUDE_MESSAGE)
}

/** 共有の info/exclude に1行足す（既にあれば何もしない）。追記先の実パスが共通 git ディレクトリ配下であることを確かめてから開く */
async function appendExcludeLine(commonDir: string, line: string): Promise<void> {
  // info が symlink なら realpath が外を指す。mkdir / open の前に必ず確かめる
  const infoDir = path.join(commonDir, 'info')
  const realInfo = await fs.realpath(infoDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (realInfo !== undefined && !isInside(commonDir, realInfo)) throw new RangeError(UNSAFE_EXCLUDE_MESSAGE)
  if (realInfo === undefined) await fs.mkdir(infoDir)

  const excludePath = path.join(commonDir, 'info', 'exclude')
  let handle: FileHandle
  try {
    handle = await fs.open(excludePath, fsConstants.O_RDWR | fsConstants.O_APPEND | fsConstants.O_CREAT | NO_FOLLOW_FLAGS, 0o644)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') throw new RangeError(UNSAFE_EXCLUDE_MESSAGE)
    throw error
  }
  try {
    const current = await handle.readFile('utf8')
    if (current.split('\n').some((existing) => existing === line || existing.trim() === line)) return
    await handle.appendFile(`${current === '' || current.endsWith('\n') ? '' : '\n'}${line}\n`)
  } finally {
    await handle.close()
  }
}

const SHARED_FILE_SKIPPED_MESSAGE = '[worktree] 共有ファイルのリンクを作りませんでした'

/**
 * メインのチェックアウトにある通常ファイルへの symlink を worktree の同じ場所に作る。
 * 中身は読まない。外を指すもの・worktree に既にあるもの・親ディレクトリが無いものは作らない。
 * 失敗しても worktree は使えるので、固定文言とパスだけログに残して続ける。
 */
async function linkSharedFiles(projectPath: string, worktreePath: string, sharedFiles: readonly string[]): Promise<void> {
  const validation = validateSharedFiles(sharedFiles)
  if (!validation.ok) {
    console.warn(`${SHARED_FILE_SKIPPED_MESSAGE}: 設定が不正です`)
    return
  }
  const realProject = await fs.realpath(projectPath)
  const realWorktree = await fs.realpath(worktreePath)
  for (const relativePath of validation.value) {
    try {
      const reason = await linkSharedFile(realProject, realWorktree, relativePath)
      if (reason !== undefined) console.warn(`${SHARED_FILE_SKIPPED_MESSAGE}（${reason}）: ${relativePath}`)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? 'unknown'
      console.warn(`${SHARED_FILE_SKIPPED_MESSAGE}（${code}）: ${relativePath}`)
    }
  }
}

/** 作らなかった理由を返す。作れたら undefined */
async function linkSharedFile(realProject: string, realWorktree: string, relativePath: string): Promise<string | undefined> {
  const source = await resolveMainFile(realProject, relativePath)
  if (source === 'missing') return undefined // メインに無いファイルは静かに飛ばす
  if (source === 'outside') return 'メインのチェックアウトの外を指しています'
  if (source === 'not-file') return '通常ファイルではありません'
  const realSource = source.realPath

  const destination = path.join(realWorktree, relativePath)
  const realParent = await fs.realpath(path.dirname(destination)).catch(() => undefined)
  if (realParent === undefined) return 'worktree に親ディレクトリがありません'
  if (realParent !== realWorktree && !isInside(realWorktree, realParent)) return 'worktree の外を指しています'
  const realDestination = path.join(realParent, path.basename(destination))
  if (await pathExists(realDestination)) return 'worktree に同名のものがあります'

  // 未追跡のリンクは exclude に書かず、削除の確認で isSharedLink により見分ける（共有の info/exclude を汚さないため）
  await fs.symlink(realSource, realDestination)
  return undefined
}

type MainFile = { realPath: string } | 'missing' | 'outside' | 'not-file'

/** メインのチェックアウトの相対パスを、中にある通常ファイルの実パスに解決する。中身は読まない */
async function resolveMainFile(realProject: string, relativePath: string): Promise<MainFile> {
  const realSource = await fs.realpath(path.join(realProject, relativePath)).catch(() => undefined)
  if (realSource === undefined) return 'missing'
  if (!isInside(realProject, realSource) || isInside(path.join(realProject, '.git'), realSource)) return 'outside'
  if (!(await fs.lstat(realSource)).isFile()) return 'not-file'
  return { realPath: realSource }
}

/**
 * create が作った共有リンクかを判定する。今の sharedFiles には依存せず、
 * 「symlink で、リンク先がメインの同じ相対パスの通常ファイルの実パスと一致する」ことだけで見る。
 * そのため設定から外したパスの古いリンクも消せ、通常ファイルへの置き換えや別の場所を指すリンクは対象外になる。
 */
async function isSharedLink(realProject: string, realWorktree: string, relativePath: string): Promise<boolean> {
  const linkPath = path.join(realWorktree, relativePath)
  const stat = await fs.lstat(linkPath).catch(() => undefined)
  if (!stat?.isSymbolicLink()) return false
  const source = await resolveMainFile(realProject, relativePath)
  if (typeof source === 'string') return false
  return (await fs.readlink(linkPath).catch(() => undefined)) === source.realPath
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

const CLEAN_CHECK_ARGS = ['status', '--porcelain', '-z', '--ignore-submodules=none', '--untracked-files=normal']

interface StatusEntry { code: string; path: string }

/** `status --porcelain -z` を分解する。名前変更・コピーは元のパスが次の要素に続くので読み飛ばす */
function parseStatus(out: string): StatusEntry[] {
  const tokens = out.split('\0').filter((token) => token !== '')
  const entries: StatusEntry[] = []
  for (let i = 0; i < tokens.length; i++) {
    const code = tokens[i]!.slice(0, 2)
    entries.push({ code, path: tokens[i]!.slice(3) })
    if (code.includes('R') || code.includes('C')) i++
  }
  return entries
}

/** 未コミット・未追跡を調べ、共有リンクだけなら、そのリンクの相対パスを返す。それ以外があれば投げる */
async function checkWorktreeClean(projectPath: string, worktreePath: string): Promise<string[]> {
  await assertInsideBaseDir(projectPath, worktreePath)
  let out: string
  try {
    out = await runGit(CLEAN_CHECK_ARGS, worktreePath)
  } catch (error) {
    throw new WorktreeStatusError(worktreePath, error, CLEAN_CHECK_ARGS)
  }
  const entries = parseStatus(out)
  if (entries.length === 0) return []
  const realProject = await fs.realpath(projectPath)
  const realWorktree = await fs.realpath(worktreePath)
  const sharedLinks: string[] = []
  for (const entry of entries) {
    // 未追跡のディレクトリ（末尾 /）は中身を見ずに未追跡として扱う
    const isLink = entry.code === '??' && !entry.path.endsWith('/') && await isSharedLink(realProject, realWorktree, entry.path)
    if (!isLink) throw new UncommittedChangesError(worktreePath, 'contains modified or untracked files', CLEAN_CHECK_ARGS)
    sharedLinks.push(entry.path)
  }
  return sharedLinks
}

async function assertWorktreeClean(projectPath: string, worktreePath: string): Promise<void> {
  await checkWorktreeClean(projectPath, worktreePath)
}

/** git worktree remove が失敗したときに、外した共有リンクを戻す（worktree は残るので使えるままにする） */
async function restoreSharedLinks(worktreePath: string, links: Array<{ path: string; target: string }>): Promise<void> {
  for (const link of links) {
    await fs.symlink(link.target, path.join(worktreePath, link.path)).catch((error: NodeJS.ErrnoException) => {
      console.warn(`[worktree] 共有ファイルのリンクを戻せませんでした（${error.code ?? 'unknown'}）: ${link.path}`)
    })
  }
}

const DIRTY_PATTERN = /modified or untracked|contains modified|use --force|uncommitted/i

export interface WorktreeServiceOptions {
  /** テスト専用: 確認を通った後、git worktree remove の前に呼ぶ（その間に書かれる競合を再現するため） */
  afterCleanCheck?: (worktreePath: string) => Promise<void>
}

export function createWorktreeService(options: WorktreeServiceOptions = {}): WorktreeService {
  return {
    async create({ projectPath, projectName, branch, sharedFiles = [] }) {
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
      await ensureSomaExcluded(worktreePath, projectPath)
      await linkSharedFiles(projectPath, worktreePath, sharedFiles)
      return { worktreePath, branch }
    },

    async remove({ projectPath, worktreePath }) {
      // git worktree remove 内部の status は --untracked-files を付けず showUntrackedFiles=no に従うので、
      // 未追跡ファイルを見落として消さないよう、どの経路から呼ばれても先に自前で確かめる
      const sharedLinkPaths = await checkWorktreeClean(projectPath, worktreePath)
      // 共有リンクは未追跡なので、git worktree remove の前に外す。確認を通った後に外すので、拒否する worktree のリンクは残る
      const realWorktree = await fs.realpath(worktreePath)
      const realProject = await fs.realpath(projectPath)
      const removedLinks: Array<{ path: string; target: string }> = []
      for (const linkPath of sharedLinkPaths) {
        // 確認から時間が空くので、消す直前にもう一度同じ条件で確かめる（置き換えられた通常ファイルを消さないため）
        if (!await isSharedLink(realProject, realWorktree, linkPath)) {
          await restoreSharedLinks(realWorktree, removedLinks)
          throw new UncommittedChangesError(worktreePath, 'contains modified or untracked files', CLEAN_CHECK_ARGS)
        }
        const target = await fs.readlink(path.join(realWorktree, linkPath))
        await fs.unlink(path.join(realWorktree, linkPath))
        removedLinks.push({ path: linkPath, target })
      }
      await options.afterCleanCheck?.(worktreePath)
      try {
        // 確認の後に書かれた未追跡ファイルも、git 内部の再確認で拒否させる（-c は内部で呼ぶ status にも伝わる）
        await runGit(['-c', 'status.showUntrackedFiles=normal', 'worktree', 'remove', '--', worktreePath], projectPath)
      } catch (error) {
        await restoreSharedLinks(realWorktree, removedLinks)
        if (error instanceof GitError && DIRTY_PATTERN.test(error.stderr)) {
          throw new UncommittedChangesError(worktreePath, error.stderr, error.args)
        }
        throw error
      }
    },

    assertClean({ projectPath, worktreePath }) {
      return assertWorktreeClean(projectPath, worktreePath)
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
