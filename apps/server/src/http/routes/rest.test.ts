import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_PATHS } from '@soma-kanban/shared'
import { GitError } from '../../git/index.js'
import { CLEANUP_SKIP_REASONS } from './tasks.js'
import { createHarness, git, initRepo, useIsolatedGit, TOKEN, type Harness } from './test-harness.js'

beforeAll(useIsolatedGit)

let h: Harness
beforeEach(() => { h = createHarness() })
afterEach(async () => { await h.close(); vi.restoreAllMocks() })

async function addProject(name = 'proj', options: Parameters<typeof initRepo>[1] = {}) {
  const repo = initRepo(path.join(h.root, name), options)
  const res = await h.call('POST', API_PATHS.projects, { body: { path: repo } })
  expect(res.status).toBe(201)
  return { repo, project: res.body.project as { id: string; name: string; path: string; isActive: boolean; sharedFiles: string[] } }
}

async function addTask(projectId: string, extra: Record<string, unknown> = {}) {
  const res = await h.call('POST', API_PATHS.tasks, { body: { projectId, title: 'task', createWorktree: false, ...extra } })
  expect(res.status).toBe(201)
  return res.body.task as { id: string; title: string; column: string; order: number; manualOverride: boolean; branch?: string; worktreePath?: string }
}

describe('POST /api/worktrees/cleanup', () => {
  async function doneTask(projectId: string, title: string) {
    const task = await addTask(projectId, { title, createWorktree: true })
    await h.call('POST', API_PATHS.taskMove(task.id), { body: { column: 'done', order: 0 } })
    return task
  }

  it('removes only done tasks worktrees, keeps the branch, and clears worktreePath', async () => {
    const { repo, project } = await addProject()
    const done = await doneTask(project.id, 'finished')
    const active = await addTask(project.id, { title: 'active', createWorktree: true })

    const res = await h.call('POST', API_PATHS.worktreesCleanup, { body: {} })

    expect(res.body.removed).toEqual([{ taskId: done.id, worktreePath: done.worktreePath }])
    expect(fs.existsSync(done.worktreePath!)).toBe(false)
    expect(git(repo, 'branch', '--list', done.branch!)).toContain(done.branch)
    expect(h.services.store.tasks.get(done.id)?.worktreePath).toBeUndefined()
    expect(fs.existsSync(active.worktreePath!)).toBe(true)
  })

  it('removes done and orphan worktrees that only hold a shared .env link and keeps the main file', async () => {
    // .gitignore に .env が無いリポジトリでも、リンクが未追跡扱いで拒否されないこと（中身はダミー）
    const { repo, project } = await addProject()
    fs.writeFileSync(path.join(repo, '.env'), 'DUMMY=1\n')
    const done = await doneTask(project.id, 'done')
    const orphan = await addTask(project.id, { title: 'orphan', createWorktree: true })
    expect(fs.lstatSync(path.join(done.worktreePath!, '.env')).isSymbolicLink()).toBe(true)
    h.services.store.tasks.delete(orphan.id)

    const res = await h.call('POST', API_PATHS.worktreesCleanup, { body: {} })

    expect(res.body.removed).toEqual([{ taskId: done.id, worktreePath: done.worktreePath }])
    expect(res.body.orphans.removed).toEqual([orphan.worktreePath])
    expect(fs.lstatSync(path.join(repo, '.env')).isFile()).toBe(true)
  })

  it('skips a worktree with uncommitted changes and reports it', async () => {
    const { project } = await addProject()
    const dirty = await doneTask(project.id, 'dirty')
    fs.writeFileSync(path.join(dirty.worktreePath!, 'new.txt'), 'wip')

    const res = await h.call('POST', API_PATHS.worktreesCleanup, { body: {} })

    expect(res.body.removed).toEqual([])
    expect(res.body.skipped).toHaveLength(1)
    expect(fs.existsSync(dirty.worktreePath!)).toBe(true)
    expect(h.services.store.tasks.get(dirty.id)?.worktreePath).toBe(dirty.worktreePath)
  })

  it('limits the cleanup to the given projectId', async () => {
    const a = await addProject('proj-a')
    const b = await addProject('proj-b')
    const taskA = await doneTask(a.project.id, 'a')
    const taskB = await doneTask(b.project.id, 'b')

    await h.call('POST', API_PATHS.worktreesCleanup, { body: { projectId: a.project.id } })

    expect(fs.existsSync(taskA.worktreePath!)).toBe(false)
    expect(fs.existsSync(taskB.worktreePath!)).toBe(true)
  })
})

describe('POST /api/worktrees/cleanup orphans', () => {
  it('removes a worktree no task refers to, and keeps referenced ones', async () => {
    const { repo, project } = await addProject()
    const kept = await addTask(project.id, { title: 'kept', createWorktree: true })
    const orphan = await addTask(project.id, { title: 'orphan', createWorktree: true })
    h.services.store.tasks.delete(orphan.id)

    const res = await h.call('POST', API_PATHS.worktreesCleanup, { body: {} })

    expect(res.body.orphans.removed).toHaveLength(1)
    expect(fs.existsSync(orphan.worktreePath!)).toBe(false)
    expect(fs.existsSync(kept.worktreePath!)).toBe(true)
    expect(git(repo, 'branch', '--list', orphan.branch!)).toContain(orphan.branch)
  })

  it('skips a dirty orphan worktree and reports it', async () => {
    const { project } = await addProject()
    const orphan = await addTask(project.id, { createWorktree: true })
    h.services.store.tasks.delete(orphan.id)
    fs.writeFileSync(path.join(orphan.worktreePath!, 'new.txt'), 'wip')

    const res = await h.call('POST', API_PATHS.worktreesCleanup, { body: {} })

    expect(res.body.orphans.removed).toEqual([])
    expect(res.body.orphans.skipped).toHaveLength(1)
    expect(fs.existsSync(orphan.worktreePath!)).toBe(true)
  })
})

// git worktree remove は内部の status で未追跡ファイルを見ない設定に従うため、整理でも消してしまっていた
describe('POST /api/worktrees/cleanup with status.showUntrackedFiles=no', () => {
  async function hideUntrackedProject() {
    const added = await addProject()
    git(added.repo, 'config', 'status.showUntrackedFiles', 'no')
    return added
  }

  it('keeps a done task worktree that has only untracked files and reports a fixed reason', async () => {
    const { project } = await hideUntrackedProject()
    const task = await addTask(project.id, { title: 'untracked', createWorktree: true })
    await h.call('POST', API_PATHS.taskMove(task.id), { body: { column: 'done', order: 0 } })
    fs.writeFileSync(path.join(task.worktreePath!, 'new.txt'), 'wip')

    const res = await h.call('POST', API_PATHS.worktreesCleanup, { body: {} })

    expect(fs.existsSync(path.join(task.worktreePath!, 'new.txt'))).toBe(true)
    expect(res.body.removed).toEqual([])
    expect(res.body.skipped).toEqual([{ taskId: task.id, worktreePath: task.worktreePath, reason: CLEANUP_SKIP_REASONS.dirty }])
    expect(h.services.store.tasks.get(task.id)?.worktreePath).toBe(task.worktreePath)
  })

  it('keeps an orphan worktree that has only untracked files and reports a fixed reason', async () => {
    const { project } = await hideUntrackedProject()
    const orphan = await addTask(project.id, { createWorktree: true })
    h.services.store.tasks.delete(orphan.id)
    fs.writeFileSync(path.join(orphan.worktreePath!, 'new.txt'), 'wip')

    const res = await h.call('POST', API_PATHS.worktreesCleanup, { body: {} })

    expect(fs.existsSync(path.join(orphan.worktreePath!, 'new.txt'))).toBe(true)
    expect(res.body.orphans.removed).toEqual([])
    expect(res.body.orphans.skipped).toEqual([{ worktreePath: orphan.worktreePath, reason: CLEANUP_SKIP_REASONS.dirty }])
  })
})

describe('POST /api/worktrees/cleanup when git cannot report the status', () => {
  it('keeps an orphan worktree whose status check fails', async () => {
    const { project } = await addProject()
    const orphan = await addTask(project.id, { createWorktree: true })
    h.services.store.tasks.delete(orphan.id)
    const indexPath = path.resolve(orphan.worktreePath!, git(orphan.worktreePath!, 'rev-parse', '--git-path', 'index'))
    fs.writeFileSync(indexPath, 'not an index')

    const res = await h.call('POST', API_PATHS.worktreesCleanup, { body: {} })

    expect(fs.existsSync(orphan.worktreePath!)).toBe(true)
    expect(res.body.orphans.removed).toEqual([])
    expect(res.body.orphans.skipped).toEqual([{ worktreePath: orphan.worktreePath, reason: CLEANUP_SKIP_REASONS.statusUnknown }])
  })
})

describe('POST /api/worktrees/cleanup when git refuses the removal', () => {
  it('reports a fixed reason instead of the git stderr for a locked orphan worktree', async () => {
    const { repo, project } = await addProject()
    const orphan = await addTask(project.id, { createWorktree: true })
    h.services.store.tasks.delete(orphan.id)
    git(repo, 'worktree', 'lock', '--reason', 'secret-lock-reason', orphan.worktreePath!)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const res = await h.call('POST', API_PATHS.worktreesCleanup, { body: {} })

    expect(fs.existsSync(orphan.worktreePath!)).toBe(true)
    expect(res.body.orphans.skipped).toEqual([{ worktreePath: orphan.worktreePath, reason: CLEANUP_SKIP_REASONS.removeFailed }])
  })
})

describe('authentication', () => {
  const ROUTES: Array<[string, string]> = [
    ['GET', API_PATHS.projects], ['POST', API_PATHS.projects], ['POST', API_PATHS.projectsRescan],
    ['DELETE', API_PATHS.project('x')], ['GET', API_PATHS.projectPlayConfig('x')], ['PUT', API_PATHS.projectPlayConfig('x')],
    ['GET', API_PATHS.scanRoots], ['POST', API_PATHS.scanRoots], ['DELETE', API_PATHS.scanRoot('x')],
    ['GET', API_PATHS.tasks], ['POST', API_PATHS.tasks], ['PATCH', API_PATHS.task('x')], ['DELETE', API_PATHS.task('x')],
    ['POST', API_PATHS.worktreesCleanup], ['POST', API_PATHS.taskMove('x')], ['GET', API_PATHS.taskSessions('x')],
    ['GET', API_PATHS.sessions], ['POST', API_PATHS.sessions], ['POST', API_PATHS.sessionStop('x')], ['GET', API_PATHS.sessionLogs('x')],
    ['GET', API_PATHS.presets], ['POST', API_PATHS.presets], ['PATCH', API_PATHS.preset('x')], ['DELETE', API_PATHS.preset('x')],
    ['GET', API_PATHS.taskPlay('x')], ['POST', API_PATHS.taskPlay('x')], ['GET', API_PATHS.taskPlayOutput('x')], ['POST', API_PATHS.taskPlayStop('x')],
    ['POST', API_PATHS.hook('stop')], ['POST', API_PATHS.hook('notification')],
  ]

  it.each(ROUTES)('%s %s returns 401 without credentials', async (method, urlPath) => {
    const res = await h.call(method, urlPath, { token: null, body: {} })
    expect(res.status).toBe(401)
  })

  it('returns 401 for an unknown bearer token', async () => {
    const res = await h.call('GET', API_PATHS.projects, { token: 'wrong' })
    expect(res.status).toBe(401)
  })

  it('rejects a hook token on every route except POST /api/hooks/*', async () => {
    const hookToken = h.auth.hookTokens.issue('session-1')
    for (const [method, urlPath] of ROUTES.filter(([, p]) => !p.startsWith('/api/hooks/'))) {
      const res = await h.call(method, urlPath, { token: hookToken, body: {} })
      expect(res.status, `${method} ${urlPath}`).toBe(401)
    }
    const hook = await h.call('POST', API_PATHS.hook('stop'), { token: hookToken, body: { sessionId: 'session-1' } })
    expect(hook.status).not.toBe(401)
  })
})

describe('projects and scan roots', () => {
  it('registers a manual project, lists it and rejects a duplicate path with 409', async () => {
    const { repo, project } = await addProject()
    expect(project.path).toBe(fs.realpathSync(repo))
    expect((await h.call('GET', API_PATHS.projects)).body.projects).toHaveLength(1)
    const duplicate = await h.call('POST', API_PATHS.projects, { body: { path: repo } })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body.error.code).toBe('conflict')
  })

  it('rejects a path that is not a git repository without echoing the path', async () => {
    const dir = path.join(h.root, 'plain')
    fs.mkdirSync(dir)
    const res = await h.call('POST', API_PATHS.projects, { body: { path: dir } })
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.body)).not.toContain(h.root)
  })

  it.each([[{}], [{ path: 1 }], [{ path: '' }], [{ path: 'x'.repeat(5000) }], [{ path: '/a\0b' }]])(
    'rejects an invalid manual project body %j with 400', async (body) => {
      expect((await h.call('POST', API_PATHS.projects, { body })).status).toBe(400)
    })

  it('rejects a project name that could escape the worktree directory', async () => {
    const repo = initRepo(path.join(h.root, 'r'))
    const res = await h.call('POST', API_PATHS.projects, { body: { path: repo, name: '../evil' } })
    expect(res.status).toBe(400)
  })

  it('deletes a project with 204, removes its tasks and 404s afterwards', async () => {
    const { project } = await addProject()
    const task = await addTask(project.id)
    expect((await h.call('DELETE', API_PATHS.project(project.id))).status).toBe(204)
    expect(h.services.store.tasks.get(task.id)).toBeUndefined()
    expect((await h.call('DELETE', API_PATHS.project(project.id))).status).toBe(404)
  })

  it('adds a scan root, discovers its repositories and keeps them when the root is deleted', async () => {
    const rootDir = path.join(h.root, 'code')
    initRepo(path.join(rootDir, 'one'))
    initRepo(path.join(rootDir, 'two'))
    const created = await h.call('POST', API_PATHS.scanRoots, { body: { path: rootDir } })
    expect(created.status).toBe(201)
    expect((await h.call('GET', API_PATHS.scanRoots)).body.scanRoots).toHaveLength(1)
    expect((await h.call('GET', API_PATHS.projects)).body.projects).toHaveLength(2)

    expect((await h.call('DELETE', API_PATHS.scanRoot(created.body.scanRoot.id))).status).toBe(204)
    expect((await h.call('GET', API_PATHS.projects)).body.projects).toHaveLength(2)
    expect((await h.call('DELETE', API_PATHS.scanRoot(created.body.scanRoot.id))).status).toBe(404)
  })

  it('rejects a scan root that does not exist, is a file, or is already registered', async () => {
    const file = path.join(h.root, 'file.txt')
    fs.writeFileSync(file, 'x')
    expect((await h.call('POST', API_PATHS.scanRoots, { body: { path: path.join(h.root, 'nope') } })).status).toBe(400)
    expect((await h.call('POST', API_PATHS.scanRoots, { body: { path: file } })).status).toBe(400)
    expect((await h.call('POST', API_PATHS.scanRoots, { body: { path: h.root } })).status).toBe(201)
    expect((await h.call('POST', API_PATHS.scanRoots, { body: { path: h.root } })).status).toBe(409)
  })

  it('expands a leading ~ in a scan root path to the home directory', async () => {
    const home = path.join(h.root, 'home')
    fs.mkdirSync(path.join(home, 'orca'), { recursive: true })
    vi.spyOn(os, 'homedir').mockReturnValue(home)
    const response = await h.call('POST', API_PATHS.scanRoots, { body: { path: '~/orca' } })
    expect(response.body.scanRoot.path).toBe(fs.realpathSync(path.join(home, 'orca')))
  })

  it('scan-discovered projects start inactive, manual ones active, and PATCH toggles isActive', async () => {
    const rootDir = path.join(h.root, 'code')
    initRepo(path.join(rootDir, 'one'))
    await h.call('POST', API_PATHS.scanRoots, { body: { path: rootDir } })
    const scanned = (await h.call('GET', API_PATHS.projects)).body.projects[0]
    expect(scanned.isActive).toBe(false)
    expect((await addProject()).project.isActive).toBe(true)

    const res = await h.call('PATCH', API_PATHS.project(scanned.id), { body: { isActive: true } })
    expect(res.status).toBe(200)
    expect(res.body.project.isActive).toBe(true)
  })

  it('PATCH replaces sharedFiles and new projects default to .env', async () => {
    const { project } = await addProject()
    expect(project.sharedFiles).toEqual(['.env'])
    const res = await h.call('PATCH', API_PATHS.project(project.id), { body: { sharedFiles: ['.env', 'apps/web/.env.local'] } })
    expect(res.body.project.sharedFiles).toEqual(['.env', 'apps/web/.env.local'])
  })

  it.each([[{}], [{ isActive: 'yes' }], [{ sharedFiles: ['../x'] }], [{ sharedFiles: ['/etc/hosts'] }], [{ sharedFiles: '.env' }]])(
    'rejects PATCH project body %j with 400', async (body) => {
    const { project } = await addProject()
    expect((await h.call('PATCH', API_PATHS.project(project.id), { body })).status).toBe(400)
  })

  it('PATCH on an unknown project returns 404', async () => {
    expect((await h.call('PATCH', API_PATHS.project('nope'), { body: { isActive: true } })).status).toBe(404)
  })

  it('rescan picks up repositories created after the root was added', async () => {
    const rootDir = path.join(h.root, 'code')
    fs.mkdirSync(rootDir)
    await h.call('POST', API_PATHS.scanRoots, { body: { path: rootDir } })
    initRepo(path.join(rootDir, 'late'))
    const res = await h.call('POST', API_PATHS.projectsRescan)
    expect(res.status).toBe(200)
    expect(res.body.projects.map((p: { name: string }) => p.name)).toEqual(['late'])
  })
})

describe('tasks', () => {
  it('creates a task with 201 and trims the title', async () => {
    const { project } = await addProject()
    const task = await addTask(project.id, { title: '  spaced  ', description: 'd' })
    expect(task).toMatchObject({ title: 'spaced', column: 'todo', manualOverride: false })
  })

  it('accepts a Japanese-only title', async () => {
    const { project } = await addProject()
    expect((await addTask(project.id, { title: 'ログイン画面を作る' })).title).toBe('ログイン画面を作る')
  })

  it('creates a worktree for a Japanese-only title using the fallback branch slug', async () => {
    const { project } = await addProject()
    const task = await addTask(project.id, { title: '日本語だけ', createWorktree: true })
    expect(task.branch).toMatch(/^task\/task-/)
  })

  it.each([
    ['whitespace only', '   '], ['empty', ''], ['201 characters', 'a'.repeat(201)], ['a number', 5],
  ])('rejects a title that is %s', async (_label, title) => {
    const { project } = await addProject()
    const res = await h.call('POST', API_PATHS.tasks, { body: { projectId: project.id, title } })
    expect(res.status).toBe(400)
  })

  it('accepts a 200-character title and rejects a 10001-character description', async () => {
    const { project } = await addProject()
    await addTask(project.id, { title: 'a'.repeat(200) })
    const res = await h.call('POST', API_PATHS.tasks, { body: { projectId: project.id, title: 't', description: 'd'.repeat(10_001) } })
    expect(res.status).toBe(400)
  })

  it('returns 404 for an unknown project and 400 for a non-boolean createWorktree', async () => {
    const { project } = await addProject()
    expect((await h.call('POST', API_PATHS.tasks, { body: { projectId: 'nope', title: 't' } })).status).toBe(404)
    expect((await h.call('POST', API_PATHS.tasks, { body: { projectId: project.id, title: 't', createWorktree: 'yes' } })).status).toBe(400)
  })

  it('creates a real worktree and branch when createWorktree is true', async () => {
    const { repo, project } = await addProject()
    const task = await addTask(project.id, { title: 'Add login', createWorktree: true })
    expect(task.worktreePath && fs.statSync(task.worktreePath).isDirectory()).toBe(true)
    expect(git(repo, 'branch', '--list', task.branch!)).toContain(task.branch)
    expect(h.services.store.tasks.get(task.id)?.branch).toBe(task.branch)
  })

  it('leaves no task behind when git fails to create the worktree', async () => {
    const { project } = await addProject()
    // 作成先の親が通常ファイルだと、git worktree add の前の準備で失敗する
    fs.writeFileSync(path.join(h.root, '.soma-worktrees'), 'blocker')
    const res = await h.call('POST', API_PATHS.tasks, { body: { projectId: project.id, title: 't', createWorktree: true } })
    expect(res.status).toBe(422)
    expect(res.body.error.code).toBe('git_error')
    expect(h.services.store.tasks.list()).toEqual([])
  })

  it('reports a same-name branch failure as git_error without leaking paths', async () => {
    const { project } = await addProject()
    h.services.worktrees.create = async () => {
      throw new GitError('x', `fatal: a branch named 'task/t' already exists at ${h.root}/secret/dir\nsecond line`, ['worktree'])
    }
    const res = await h.call('POST', API_PATHS.tasks, { body: { projectId: project.id, title: 't', createWorktree: true } })
    expect(res.status).toBe(422)
    expect(res.body.error.message).toContain('already exists')
    expect(res.body.error.message).not.toContain(h.root)
    expect(res.body.error.message).not.toContain('second line')
    expect(h.services.store.tasks.list()).toEqual([])
  })

  it('updates only title and description with PATCH', async () => {
    const { project } = await addProject()
    const task = await addTask(project.id)
    const res = await h.call('PATCH', API_PATHS.task(task.id), { body: { title: 'new', description: 'desc', column: 'done' } })
    expect(res.status).toBe(200)
    expect(res.body.task).toMatchObject({ title: 'new', description: 'desc', column: 'todo' })
    expect((await h.call('PATCH', API_PATHS.task(task.id), { body: { title: '  ' } })).status).toBe(400)
    expect((await h.call('PATCH', API_PATHS.task('nope'), { body: { title: 'x' } })).status).toBe(404)
  })

  it('lists tasks filtered by projectId', async () => {
    const a = await addProject('a')
    const b = await addProject('b')
    await addTask(a.project.id)
    await addTask(b.project.id)
    expect((await h.call('GET', API_PATHS.tasks)).body.tasks).toHaveLength(2)
    expect((await h.call('GET', `${API_PATHS.tasks}?projectId=${a.project.id}`)).body.tasks).toHaveLength(1)
  })

  it('moves a task, marks it manualOverride and publishes task:moved', async () => {
    const { project } = await addProject()
    const task = await addTask(project.id)
    const res = await h.call('POST', API_PATHS.taskMove(task.id), { body: { column: 'review', order: 0 } })
    expect(res.status).toBe(200)
    expect(res.body.task).toMatchObject({ column: 'review', order: 0, manualOverride: true })
    expect(h.events).toContainEqual({ type: 'task:moved', taskId: task.id, column: 'review', order: 0 })
  })

  it.each([
    ['unknown column', { column: 'x', order: 0 }], ['negative order', { column: 'todo', order: -1 }],
    ['fractional order', { column: 'todo', order: 1.5 }], ['string order', { column: 'todo', order: '1' }],
    ['missing order', { column: 'todo' }],
  ])('rejects a move with %s', async (_label, body) => {
    const { project } = await addProject()
    const task = await addTask(project.id)
    const res = await h.call('POST', API_PATHS.taskMove(task.id), { body })
    expect(res.status).toBe(400)
    expect(h.events.filter((e) => e.type === 'task:moved')).toEqual([])
  })

  it('returns 404 when moving an unknown task', async () => {
    expect((await h.call('POST', API_PATHS.taskMove('nope'), { body: { column: 'todo', order: 0 } })).status).toBe(404)
  })

  it('deletes a task with 204 and removes its worktree but keeps the branch', async () => {
    const { repo, project } = await addProject()
    const task = await addTask(project.id, { createWorktree: true })
    expect((await h.call('DELETE', API_PATHS.task(task.id))).status).toBe(204)
    expect(h.services.store.tasks.get(task.id)).toBeUndefined()
    expect(fs.existsSync(task.worktreePath!)).toBe(false)
    expect(git(repo, 'branch', '--list', task.branch!)).toContain(task.branch)
    expect((await h.call('DELETE', API_PATHS.task(task.id))).status).toBe(404)
  })

  it('links .env into a new task worktree and deleting the task keeps the main file', async () => {
    const { repo, project } = await addProject()
    fs.writeFileSync(path.join(repo, '.env'), 'DUMMY=1\n')
    const task = await addTask(project.id, { createWorktree: true })
    expect(fs.readlinkSync(path.join(task.worktreePath!, '.env'))).toBe(fs.realpathSync(path.join(repo, '.env')))
    expect((await h.call('DELETE', API_PATHS.task(task.id))).status).toBe(204)
    expect(fs.existsSync(task.worktreePath!)).toBe(false)
    expect(fs.lstatSync(path.join(repo, '.env')).isFile()).toBe(true)
  })

  it('deletes a task whose shared link path was later dropped from the project settings', async () => {
    const { repo, project } = await addProject()
    fs.writeFileSync(path.join(repo, '.env'), 'DUMMY=1\n')
    const task = await addTask(project.id, { createWorktree: true })
    await h.call('PATCH', API_PATHS.project(project.id), { body: { sharedFiles: [] } })
    expect((await h.call('DELETE', API_PATHS.task(task.id))).status).toBe(204)
    expect(fs.existsSync(task.worktreePath!)).toBe(false)
    expect(fs.lstatSync(path.join(repo, '.env')).isFile()).toBe(true)
  })

  it('refuses to delete a task whose shared link was replaced by a regular file', async () => {
    const { repo, project } = await addProject()
    fs.writeFileSync(path.join(repo, '.env'), 'DUMMY=1\n')
    const task = await addTask(project.id, { createWorktree: true })
    fs.unlinkSync(path.join(task.worktreePath!, '.env'))
    fs.writeFileSync(path.join(task.worktreePath!, '.env'), 'DUMMY=2\n')
    expect((await h.call('DELETE', API_PATHS.task(task.id))).status).toBe(422)
    expect(fs.lstatSync(path.join(task.worktreePath!, '.env')).isFile()).toBe(true)
  })

  it('still refuses to delete a task with an untracked file besides the shared link', async () => {
    const { repo, project } = await addProject()
    fs.writeFileSync(path.join(repo, '.env'), 'DUMMY=1\n')
    const task = await addTask(project.id, { createWorktree: true })
    fs.writeFileSync(path.join(task.worktreePath!, 'new.txt'), 'wip')
    expect((await h.call('DELETE', API_PATHS.task(task.id))).status).toBe(422)
  })

  it('refuses to delete a task whose worktree has uncommitted changes', async () => {
    const { project } = await addProject()
    const task = await addTask(project.id, { createWorktree: true })
    fs.writeFileSync(path.join(task.worktreePath!, 'new.txt'), 'wip')
    expect((await h.call('DELETE', API_PATHS.task(task.id))).status).toBe(422)
    expect(h.services.store.tasks.get(task.id)).toBeDefined()
    expect(fs.existsSync(task.worktreePath!)).toBe(true)
  })

  it('deletes a task whose worktree directory was already removed', async () => {
    const { project } = await addProject()
    const task = await addTask(project.id, { createWorktree: true })
    fs.rmSync(task.worktreePath!, { recursive: true })
    expect((await h.call('DELETE', API_PATHS.task(task.id))).status).toBe(204)
  })
})

describe('presets', () => {
  const valid = { name: 'mine', command: 'echo', args: ['a'], env: { FOO: 'bar' } }

  it('creates, lists, updates and deletes a preset', async () => {
    const created = await h.call('POST', API_PATHS.presets, { body: valid })
    expect(created.status).toBe(201)
    const id = created.body.preset.id
    expect((await h.call('GET', API_PATHS.presets)).body.presets.map((p: { id: string }) => p.id)).toContain(id)
    const updated = await h.call('PATCH', API_PATHS.preset(id), { body: { args: ['b'] } })
    expect(updated.body.preset).toMatchObject({ command: 'echo', args: ['b'] })
    expect((await h.call('DELETE', API_PATHS.preset(id))).status).toBe(204)
    expect((await h.call('PATCH', API_PATHS.preset(id), { body: {} })).status).toBe(404)
    expect((await h.call('DELETE', API_PATHS.preset(id))).status).toBe(404)
  })

  it('seeds the default presets on startup', async () => {
    const names = (await h.call('GET', API_PATHS.presets)).body.presets.map((p: { name: string }) => p.name)
    expect(names).toEqual(expect.arrayContaining(['Claude Code', 'Codex', 'Gemini']))
  })

  const manyEnv = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`K${i}`, 'v']))
  it.each([
    ['empty command', { command: '' }], ['blank command', { command: '  ' }], ['NUL in command', { command: 'a\0b' }],
    ['1025-char command', { command: 'c'.repeat(1025) }], ['args not an array', { args: 'x' }],
    ['non-string arg', { args: [1] }], ['101 args', { args: Array(101).fill('a') }], ['4097-char arg', { args: ['a'.repeat(4097)] }],
    ['env not an object', { env: [] }], ['non-string env value', { env: { A: 1 } }], ['bad env key', { env: { '1A': 'x' } }],
    ['env key with =', { env: { 'A=B': 'x' } }], ['SOMA_ env key', { env: { SOMA_KANBAN_TOKEN: 'x' } }],
    ['101 env entries', { env: manyEnv }], ['missing name', { name: undefined }],
  ])('rejects a preset with %s', async (_label, override) => {
    const res = await h.call('POST', API_PATHS.presets, { body: { ...valid, ...override } })
    expect(res.status).toBe(400)
  })

  it('accepts boundary sizes (1024-char command, 100 args, 100 env entries)', async () => {
    const env = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`K${i}`, 'v']))
    const res = await h.call('POST', API_PATHS.presets, { body: { ...valid, command: 'c'.repeat(1024), args: Array(100).fill('a'.repeat(4096)), env } })
    expect(res.status).toBe(201)
  })
})

describe('play output', () => {
  it('returns the output of the start command for a task, and 404 for an unknown task', async () => {
    const { project } = await addProject()
    const task = await addTask(project.id)
    vi.spyOn(h.services.play, 'getOutput').mockReturnValue('npm ERR! missing script: dev\n')
    expect((await h.call('GET', API_PATHS.taskPlayOutput(task.id))).body).toEqual({ output: 'npm ERR! missing script: dev\n' })
    expect((await h.call('GET', API_PATHS.taskPlayOutput('nope'))).status).toBe(404)
  })
})

describe('play config', () => {
  it('returns an empty config, then stores and returns the one that was put', async () => {
    const { project } = await addProject()
    expect((await h.call('GET', API_PATHS.projectPlayConfig(project.id))).body.config).toEqual({ projectId: project.id })
    const put = await h.call('PUT', API_PATHS.projectPlayConfig(project.id), { body: { command: 'npm run dev', readyPattern: 'ready on' } })
    expect(put.status).toBe(200)
    expect((await h.call('GET', API_PATHS.projectPlayConfig(project.id))).body.config).toEqual({
      projectId: project.id, command: 'npm run dev', readyPattern: 'ready on',
    })
  })

  it.each([
    ['an invalid regular expression', { readyPattern: '(' }], ['a 257-char pattern', { readyPattern: 'a'.repeat(257) }],
    ['a 1025-char command', { command: 'c'.repeat(1025) }], ['NUL in command', { command: 'a\0' }], ['a non-string command', { command: 1 }],
  ])('rejects %s with 400', async (_label, body) => {
    const { project } = await addProject()
    expect((await h.call('PUT', API_PATHS.projectPlayConfig(project.id), { body })).status).toBe(400)
  })

  it('returns 404 for an unknown project', async () => {
    expect((await h.call('GET', API_PATHS.projectPlayConfig('nope'))).status).toBe(404)
    expect((await h.call('PUT', API_PATHS.projectPlayConfig('nope'), { body: {} })).status).toBe(404)
  })
})

describe('input handling', () => {
  it.each([
    ['not JSON', 'not json', 'application/json'], ['empty', '', 'application/json'], ['an array', '[]', 'application/json'],
    ['a JSON null', 'null', 'application/json'], ['sent as text/plain', '{}', 'text/plain'], ['sent without Content-Type', '{}', null],
  ])('rejects a body that is %s with 400', async (_label, body, contentType) => {
    const res = await h.call('POST', API_PATHS.tasks, { body, contentType })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('bad_request')
  })

  it('explains that the body is not JSON', async () => {
    const res = await h.call('POST', API_PATHS.tasks, { body: '{broken' })
    expect(res.body.error.message).toContain('JSON')
  })

  it.each([
    ['a huge id', 'x'.repeat(10_000)], ['a ../ id', '..%2F..%2Fetc%2Fpasswd'], ['a NUL id', 'a%00b'],
    ['a malformed escape', '%zz'], ['an emoji id', '%F0%9F%98%80'],
  ])('answers %s with 404, never 500', async (_label, id) => {
    for (const [method, urlPath] of [
      ['GET', `/api/tasks/${id}/sessions`], ['DELETE', `/api/tasks/${id}`], ['DELETE', `/api/projects/${id}`],
      ['POST', `/api/sessions/${id}/stop`], ['GET', `/api/sessions/${id}/logs`], ['DELETE', `/api/presets/${id}`],
      ['GET', `/api/tasks/${id}/play`], ['DELETE', `/api/scan-roots/${id}`],
    ] as const) {
      const res = await h.call(method, urlPath)
      expect(res.status, `${method} ${urlPath.slice(0, 40)}`).toBe(404)
    }
  })

  it('rejects an oversized id in a body with 400', async () => {
    const res = await h.call('POST', API_PATHS.tasks, { body: { projectId: 'x'.repeat(201), title: 't' } })
    expect(res.status).toBe(400)
  })

  it('turns an unknown exception into a fixed 500 internal_error without stack or paths', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.services.store.tasks.list = () => { throw new Error(`boom at ${h.root}/secret.ts`) }
    const res = await h.call('GET', API_PATHS.tasks)
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: { code: 'internal_error', message: 'Internal server error' } })
    expect(error).toHaveBeenCalled()
  })

  it('still sends the security headers on route errors', async () => {
    const res = await h.call('GET', API_PATHS.task('nope') + '/sessions')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('keeps TOKEN out of every error body', async () => {
    const res = await h.call('POST', API_PATHS.tasks, { body: 'oops' })
    expect(JSON.stringify(res.body)).not.toContain(TOKEN)
  })
})
