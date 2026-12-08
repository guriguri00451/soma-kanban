import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { openStore, type Store } from '../store/index.js'
import { UncommittedChangesError, WorktreeStatusError } from './worktree.js'
import {
  GitError, createWorktreeService, ensureSomaExcluded, resolveManualProject, scanRoot, syncScanRoot,
  taskBranchName, worktreeBaseDir,
} from './index.js'

// サービス側の git 呼び出しもユーザーのグローバル設定に依存させない
beforeAll(() => {
  process.env.GIT_CONFIG_GLOBAL = '/dev/null'
  process.env.GIT_CONFIG_NOSYSTEM = '1'
})

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  }).trim()

async function initRepo(dir: string): Promise<string> {
  await fs.mkdir(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  await fs.writeFile(path.join(dir, 'a.txt'), 'a\n')
  git(dir, 'add', 'a.txt')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

let tmp: string
beforeEach(async () => { tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'soma-git-'))) })
afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }) })

const exists = (p: string) => fs.stat(p).then(() => true, () => false)

describe('scanRoot', () => {
  it('returns only repositories, including worktree-style .git files', async () => {
    const root = path.join(tmp, 'root')
    const repoA = await initRepo(path.join(root, 'a'))
    await fs.mkdir(path.join(root, 'plain'), { recursive: true })
    await initRepo(path.join(root, '.hidden'))
    await initRepo(path.join(root, 'node_modules'))
    git(repoA, 'worktree', 'add', '-q', '-b', 'wt', path.join(root, 'wt'))

    const found = await scanRoot(root)

    expect(found).toEqual([
      { name: 'a', path: path.join(root, 'a') },
      { name: 'wt', path: path.join(root, 'wt') },
    ])
  })

  it('throws a descriptive error for a missing root', async () => {
    await expect(scanRoot(path.join(tmp, 'nope'))).rejects.toThrow(/存在しません/)
  })

  it('throws a descriptive error when the root is a file', async () => {
    const file = path.join(tmp, 'f')
    await fs.writeFile(file, '')
    await expect(scanRoot(file)).rejects.toThrow(/ディレクトリではありません/)
  })
})

describe('syncScanRoot', () => {
  let store: Store
  beforeEach(() => { store = openStore({ home: path.join(tmp, 'home') }) })
  afterEach(() => { store.close() })

  it('adds discovered repos once and reports vanished ones as missing without deleting', async () => {
    const rootDir = path.join(tmp, 'root')
    await initRepo(path.join(rootDir, 'a'))
    await initRepo(path.join(rootDir, 'b'))
    const root = store.scanRoots.create({ path: rootDir })

    const first = await syncScanRoot(store, root)
    const second = await syncScanRoot(store, root)
    expect(first.added.map((p) => p.name)).toEqual(['a', 'b'])
    expect(first.added.every((p) => p.source === 'scan' && p.rootId === root.id)).toBe(true)
    expect(second.added).toEqual([])
    expect(store.projects.list()).toHaveLength(2)

    await fs.rm(path.join(rootDir, 'b'), { recursive: true })
    const third = await syncScanRoot(store, root)
    expect(third.missing.map((p) => p.name)).toEqual(['b'])
    expect(store.projects.findByPath(path.join(rootDir, 'b'))).toBeDefined()
  })
})

describe('resolveManualProject', () => {
  it('resolves a subdirectory to the repository root', async () => {
    const repo = await initRepo(path.join(tmp, 'repo'))
    await fs.mkdir(path.join(repo, 'sub/deep'), { recursive: true })
    expect(await resolveManualProject(path.join(repo, 'sub/deep'))).toEqual({ name: 'repo', path: repo })
  })

  it('returns the same path through a symlink', async () => {
    const repo = await initRepo(path.join(tmp, 'repo'))
    const link = path.join(tmp, 'link')
    await fs.symlink(repo, link)
    expect((await resolveManualProject(link)).path).toBe(repo)
  })

  it('throws GitError for a non-git directory', async () => {
    const dir = path.join(tmp, 'plain')
    await fs.mkdir(dir)
    await expect(resolveManualProject(dir)).rejects.toBeInstanceOf(GitError)
  })
})

describe('worktree service', () => {
  const service = createWorktreeService()
  let repo: string
  beforeEach(async () => { repo = await initRepo(path.join(tmp, 'proj')) })
  const create = (branch: string) => service.create({ projectPath: repo, projectName: 'proj', branch })

  it('creates a worktree on the given branch at the expected path', async () => {
    const result = await create('feat-x')
    expect(result.worktreePath).toBe(path.join(worktreeBaseDir(repo, 'proj'), 'feat-x'))
    expect(git(result.worktreePath, 'branch', '--show-current')).toBe('feat-x')
  })

  it('excludes .soma/ in the shared exclude file', async () => {
    const { worktreePath } = await create('feat-x')
    await fs.mkdir(path.join(worktreePath, '.soma'))
    await fs.writeFile(path.join(worktreePath, '.soma/x.png'), '')
    expect(git(worktreePath, 'status', '--porcelain')).toBe('')
  })

  it('maps slashes in the branch name to hyphens in the directory name', async () => {
    const { worktreePath } = await create('task/foo')
    expect(worktreePath).toBe(path.join(worktreeBaseDir(repo, 'proj'), 'task-foo'))
    expect(git(worktreePath, 'branch', '--show-current')).toBe('task/foo')
  })

  it('fails when the branch already exists', async () => {
    git(repo, 'branch', 'dup')
    await expect(create('dup')).rejects.toThrow('同名のブランチがあります')
  })

  it('fails when the target path already exists', async () => {
    await fs.mkdir(path.join(worktreeBaseDir(repo, 'proj'), 'taken'), { recursive: true })
    await expect(create('taken')).rejects.toThrow(/既に存在/)
  })

  it.each(['-x', 'a b', 'a..b', '../x', ''])('rejects invalid branch name %j with RangeError', async (branch) => {
    await expect(create(branch)).rejects.toBeInstanceOf(RangeError)
  })

  it('never interprets shell syntax in branch names', async () => {
    const marker = path.join(tmp, 'pwned')
    const branch = `a;touch${marker}$(touch${marker})`
    await create(branch).catch(() => undefined)
    expect(await exists(marker)).toBe(false)
    await expect(create(`x; rm -rf ${tmp}`)).rejects.toBeInstanceOf(RangeError)
    expect(await exists(repo)).toBe(true)
  })

  it('removes a clean worktree but keeps the branch', async () => {
    const { worktreePath } = await create('feat-x')
    await service.remove({ projectPath: repo, worktreePath })
    expect(await exists(worktreePath)).toBe(false)
    expect(git(repo, 'branch', '--list', 'feat-x')).toContain('feat-x')
  })

  it('refuses to remove a worktree with modified files and keeps the directory', async () => {
    const { worktreePath } = await create('feat-x')
    await fs.writeFile(path.join(worktreePath, 'a.txt'), 'changed\n')
    await expect(service.remove({ projectPath: repo, worktreePath })).rejects.toThrow('未コミットの変更があるため削除しません')
    expect(await exists(worktreePath)).toBe(true)
  })

  it('refuses to remove a worktree with only untracked files even when status.showUntrackedFiles=no', async () => {
    git(repo, 'config', 'status.showUntrackedFiles', 'no')
    const { worktreePath } = await create('feat-x')
    await fs.writeFile(path.join(worktreePath, 'new.txt'), 'wip\n')
    await expect(service.remove({ projectPath: repo, worktreePath })).rejects.toBeInstanceOf(UncommittedChangesError)
    expect(await exists(path.join(worktreePath, 'new.txt'))).toBe(true)
  })

  it('keeps untracked files created after the clean check even when status.showUntrackedFiles=no', async () => {
    git(repo, 'config', 'status.showUntrackedFiles', 'no')
    const { worktreePath } = await create('feat-x')
    const lateFile = path.join(worktreePath, 'late.txt')
    const racingService = createWorktreeService({ afterCleanCheck: () => fs.writeFile(lateFile, 'wip\n') })
    await expect(racingService.remove({ projectPath: repo, worktreePath })).rejects.toBeInstanceOf(UncommittedChangesError)
    expect(await exists(lateFile)).toBe(true)
  })

  it('refuses to remove a worktree whose status cannot be read', async () => {
    const { worktreePath } = await create('feat-x')
    const indexPath = path.resolve(worktreePath, git(worktreePath, 'rev-parse', '--git-path', 'index'))
    await fs.writeFile(indexPath, 'not an index')
    await expect(service.remove({ projectPath: repo, worktreePath })).rejects.toBeInstanceOf(WorktreeStatusError)
    expect(await exists(worktreePath)).toBe(true)
  })

  it('rejects paths outside .soma-worktrees', async () => {
    const { worktreePath } = await create('feat-x')
    const outside = path.join(tmp, 'other')
    await fs.mkdir(outside)
    for (const target of [path.join(worktreePath, '..', '..', '..', 'other'), outside, repo]) {
      await expect(service.remove({ projectPath: repo, worktreePath: target })).rejects.toBeInstanceOf(RangeError)
    }
    expect(await exists(outside)).toBe(true)
    expect(await exists(worktreePath)).toBe(true)
  })

  describe('shared files', () => {
    // 中身は使い捨てのダミー。テストは中身を読まず、リンク先と存在だけを見る
    const writeMain = (relativePath: string) => fs.writeFile(path.join(repo, relativePath), 'DUMMY=1\n')
    const createShared = (sharedFiles: string[]) => service.create({ projectPath: repo, projectName: 'proj', branch: 'feat-x', sharedFiles })
    const isLink = (p: string) => fs.lstat(p).then((stat) => stat.isSymbolicLink(), () => false)

    it('links .env in the new worktree to the main checkout file', async () => {
      await writeMain('.env')
      const { worktreePath } = await createShared(['.env'])
      expect(await fs.readlink(path.join(worktreePath, '.env'))).toBe(await fs.realpath(path.join(repo, '.env')))
    })

    it('links a file in a nested tracked directory', async () => {
      await fs.mkdir(path.join(repo, 'web'))
      await fs.writeFile(path.join(repo, 'web/keep.txt'), '')
      git(repo, 'add', 'web/keep.txt')
      git(repo, 'commit', '-q', '-m', 'web')
      await writeMain('web/.env.local')
      const { worktreePath } = await createShared(['web/.env.local'])
      expect(await isLink(path.join(worktreePath, 'web/.env.local'))).toBe(true)
    })

    it('skips files that do not exist in the main checkout', async () => {
      const { worktreePath } = await createShared(['.env'])
      expect(await exists(path.join(worktreePath, '.env'))).toBe(false)
    })

    it('skips a main checkout symlink that resolves outside the checkout', async () => {
      const outside = path.join(tmp, 'outside.env')
      await fs.writeFile(outside, 'DUMMY=1\n')
      await fs.symlink(outside, path.join(repo, '.env'))
      const { worktreePath } = await createShared(['.env'])
      expect(await exists(path.join(worktreePath, '.env'))).toBe(false)
    })

    it('skips a main checkout symlink that resolves into .git', async () => {
      await fs.symlink(path.join(repo, '.git', 'config'), path.join(repo, '.env'))
      const { worktreePath } = await createShared(['.env'])
      expect(await exists(path.join(worktreePath, '.env'))).toBe(false)
    })

    it('skips directories', async () => {
      await fs.mkdir(path.join(repo, 'secrets'))
      const { worktreePath } = await createShared(['secrets'])
      expect(await exists(path.join(worktreePath, 'secrets'))).toBe(false)
    })

    it('does not replace a tracked file of the same name in the worktree', async () => {
      const { worktreePath } = await createShared(['a.txt'])
      expect(await isLink(path.join(worktreePath, 'a.txt'))).toBe(false)
      expect(git(worktreePath, 'status', '--porcelain')).toBe('')
    })

    it('ignores an invalid list without failing the worktree creation', async () => {
      await writeMain('.env')
      const { worktreePath } = await createShared(['../proj/.env'])
      expect(git(worktreePath, 'branch', '--show-current')).toBe('feat-x')
    })

    const excludeOf = (dir: string) => fs.readFile(path.join(dir, '.git', 'info', 'exclude'), 'utf8').catch(() => '')

    it('removes a worktree that only holds a shared link without a .gitignore entry and keeps the main file', async () => {
      await writeMain('.env')
      const { worktreePath } = await createShared(['.env'])
      await service.assertClean({ projectPath: repo, worktreePath })
      await service.remove({ projectPath: repo, worktreePath })
      expect(await exists(worktreePath)).toBe(false)
      expect((await fs.lstat(path.join(repo, '.env'))).isFile()).toBe(true)
    })

    it('does not change the main checkout .git/info/exclude', async () => {
      await writeMain('.env')
      await service.create({ projectPath: repo, projectName: 'proj', branch: 'warmup' }) // .soma/ の追記を先に済ませる
      const before = await excludeOf(repo)
      const { worktreePath } = await createShared(['.env'])
      await service.remove({ projectPath: repo, worktreePath })
      expect(await excludeOf(repo)).toBe(before)
    })

    it('refuses removal when the shared link was replaced by a regular file and keeps it', async () => {
      await writeMain('.env')
      const { worktreePath } = await createShared(['.env'])
      await fs.unlink(path.join(worktreePath, '.env'))
      await fs.writeFile(path.join(worktreePath, '.env'), 'DUMMY=2\n')
      await expect(service.assertClean({ projectPath: repo, worktreePath })).rejects.toBeInstanceOf(UncommittedChangesError)
      await expect(service.remove({ projectPath: repo, worktreePath })).rejects.toBeInstanceOf(UncommittedChangesError)
      expect((await fs.lstat(path.join(worktreePath, '.env'))).isFile()).toBe(true)
    })

    it('refuses removal and keeps a same-name link that points elsewhere', async () => {
      await writeMain('.env')
      const elsewhere = path.join(tmp, 'elsewhere.env')
      await fs.writeFile(elsewhere, 'DUMMY=3\n')
      const { worktreePath } = await createShared([])
      await fs.symlink(elsewhere, path.join(worktreePath, '.env'))
      await expect(service.remove({ projectPath: repo, worktreePath })).rejects.toBeInstanceOf(UncommittedChangesError)
      expect(await fs.readlink(path.join(worktreePath, '.env'))).toBe(elsewhere)
      expect(await exists(elsewhere)).toBe(true)
    })

    it('restores the shared link when git refuses after the clean check', async () => {
      await writeMain('.env')
      const { worktreePath } = await createShared(['.env'])
      const racingService = createWorktreeService({ afterCleanCheck: (wt) => fs.writeFile(path.join(wt, 'late.txt'), 'wip\n') })
      await expect(racingService.remove({ projectPath: repo, worktreePath })).rejects.toBeInstanceOf(UncommittedChangesError)
      expect(await isLink(path.join(worktreePath, '.env'))).toBe(true)
    })

    it('still refuses removal when another untracked file exists', async () => {
      await writeMain('.env')
      const { worktreePath } = await createShared(['.env'])
      await fs.writeFile(path.join(worktreePath, 'new.txt'), 'wip\n')
      await expect(service.remove({ projectPath: repo, worktreePath })).rejects.toBeInstanceOf(UncommittedChangesError)
      expect(await isLink(path.join(worktreePath, '.env'))).toBe(true)
    })
  })

  it('lists created worktrees', async () => {
    const { worktreePath } = await create('feat-x')
    const list = await service.list(repo)
    expect(list).toContainEqual({ path: worktreePath, branch: 'feat-x' })
    expect(list).toContainEqual({ path: repo, branch: 'main' })
  })
})

describe('taskBranchName', () => {
  const id = '12345678-aaaa-bbbb'
  it('slugifies an alphanumeric title', () => {
    expect(taskBranchName('Fix Login Bug', id)).toBe('task/fix-login-bug-12345678')
  })
  it('collapses symbol-only runs', () => {
    expect(taskBranchName('!!a@@b!!', id)).toBe('task/a-b-12345678')
  })
  it('falls back to "task" when no ASCII remains', () => {
    expect(taskBranchName('ログインを直す', id)).toBe('task/task-12345678')
  })
  it('truncates the slug to 40 characters', () => {
    const branch = taskBranchName('a'.repeat(100), id)
    expect(branch).toBe(`task/${'a'.repeat(40)}-12345678`)
  })
})

describe('ensureSomaExcluded', () => {
  it('is idempotent', async () => {
    const repo = await initRepo(path.join(tmp, 'r'))
    await ensureSomaExcluded(repo)
    await ensureSomaExcluded(repo)
    const content = await fs.readFile(path.join(repo, '.git/info/exclude'), 'utf8')
    expect(content.split('\n').filter((l) => l === '.soma/')).toHaveLength(1)
  })

  it('writes to the main repository exclude when called from a worktree', async () => {
    const repo = await initRepo(path.join(tmp, 'r'))
    const wt = path.join(tmp, 'wt')
    git(repo, 'worktree', 'add', '-q', '-b', 'b', wt)
    await ensureSomaExcluded(wt)
    expect(await fs.readFile(path.join(repo, '.git/info/exclude'), 'utf8')).toContain('.soma/')
  })

  it('refuses a forged worktree .git when called with the worktree path only', async () => {
    const repo = await initRepo(path.join(tmp, 'r'))
    const wt = path.join(tmp, 'wt')
    git(repo, 'worktree', 'add', '-q', '-b', 'b', wt)
    const outside = path.join(tmp, 'outside')
    await fs.mkdir(path.join(outside, 'worktrees', 'x'), { recursive: true })
    await fs.writeFile(path.join(outside, 'worktrees/x/gitdir'), '/nonexistent/.git\n')
    await fs.writeFile(path.join(wt, '.git'), `gitdir: ${path.join(outside, 'worktrees/x')}\n`)
    await expect(ensureSomaExcluded(wt)).rejects.toThrow(RangeError)
    await expect(fs.stat(path.join(outside, 'info'))).rejects.toThrow()
  })

  it('does not touch files outside when the worktree gitdir is forged to another directory', async () => {
    const repo = await initRepo(path.join(tmp, 'r'))
    const wt = path.join(tmp, 'wt')
    git(repo, 'worktree', 'add', '-q', '-b', 'b', wt)
    const outside = path.join(tmp, 'outside')
    await fs.mkdir(path.join(outside, 'info'), { recursive: true })
    await fs.writeFile(path.join(outside, 'info/exclude'), 'keep\n')
    await fs.writeFile(path.join(wt, '.git'), `gitdir: ${outside}\n`)
    await ensureSomaExcluded(wt, repo)
    expect(await fs.readFile(path.join(outside, 'info/exclude'), 'utf8')).toBe('keep\n')
    expect(await fs.readFile(path.join(repo, '.git/info/exclude'), 'utf8')).toContain('.soma/')
  })

  it('refuses when info is a symlink to outside and leaves the target untouched', async () => {
    const repo = await initRepo(path.join(tmp, 'r'))
    const outside = path.join(tmp, 'outside')
    await fs.mkdir(outside)
    await fs.writeFile(path.join(outside, 'exclude'), 'keep\n')
    await fs.rm(path.join(repo, '.git/info'), { recursive: true, force: true })
    await fs.symlink(outside, path.join(repo, '.git/info'))
    await expect(ensureSomaExcluded(repo)).rejects.toThrow(RangeError)
    expect(await fs.readFile(path.join(outside, 'exclude'), 'utf8')).toBe('keep\n')
  })

  it('refuses when info/exclude is a symlink to an outside file and leaves it untouched', async () => {
    const repo = await initRepo(path.join(tmp, 'r'))
    const target = path.join(tmp, 'victim.txt')
    await fs.writeFile(target, 'keep\n')
    await fs.mkdir(path.join(repo, '.git/info'), { recursive: true })
    await fs.rm(path.join(repo, '.git/info/exclude'), { force: true })
    await fs.symlink(target, path.join(repo, '.git/info/exclude'))
    await expect(ensureSomaExcluded(repo)).rejects.toThrow(RangeError)
    expect(await fs.readFile(target, 'utf8')).toBe('keep\n')
  })

  it('error message does not contain absolute paths', async () => {
    const repo = await initRepo(path.join(tmp, 'r'))
    await fs.rm(path.join(repo, '.git/info'), { recursive: true, force: true })
    await fs.symlink(tmp, path.join(repo, '.git/info'))
    await expect(ensureSomaExcluded(repo)).rejects.toThrow(expect.objectContaining({ message: expect.not.stringContaining(tmp) }))
  })
})
