import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { API_PATHS, FINISH_HEAD_MISMATCH_MESSAGE, type Project, type Task } from '@soma-kanban/shared'
import { createHarness, git, initRepo, useIsolatedGit, type Harness } from '../http/routes/test-harness.js'
import { MERGE_BLOCKED_REASONS } from './finish-merge.js'
import { FINISH_ERROR_MESSAGES } from './finish.js'

beforeAll(useIsolatedGit)

let h: Harness
let repo: string
let remote: string
let project: Project
let task: Task
let mergeTmp: string
let originalTmpdir: string | undefined

const worktreeOf = (): string => task.worktreePath!
const commitFile = (dir: string, name: string, content = `${name}\n`): void => {
  fs.writeFileSync(path.join(dir, name), content)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', `add ${name}`)
}
const localMain = (): string => git(repo, 'rev-parse', 'refs/heads/main')
const remoteMain = (): string => git(remote, 'rev-parse', 'refs/heads/main')
const taskHead = (): string => git(worktreeOf(), 'rev-parse', 'HEAD')
const preview = () => h.call('GET', API_PATHS.taskFinishPreview(task.id))
const finish = (expectedHead = taskHead()) => h.call('POST', API_PATHS.taskFinish(task.id), { body: { expectedHead } })
const setMode = (finishMode: unknown) => h.call('PATCH', API_PATHS.project(project.id), { body: { finishMode } })
const tempMergeDirs = (): string[] => fs.readdirSync(mergeTmp)

/** 失敗系の共通の期待: base もタスクも動かず、一時 worktree と MERGE_HEAD が残らない */
function snapshot() {
  const state = () => ({
    local: localMain(),
    remote: remoteMain(),
    worktrees: git(repo, 'worktree', 'list', '--porcelain'),
    status: git(repo, 'status', '--porcelain'),
    column: h.services.store.tasks.get(task.id)!.column,
    tempDirs: tempMergeDirs(),
    mergeHeads: fs.readdirSync(path.join(repo, '.git'), { recursive: true }).filter((file) => String(file).endsWith('MERGE_HEAD')),
  })
  return { before: state(), state }
}

beforeEach(async () => {
  h = createHarness()
  remote = path.join(h.root, 'remote.git')
  fs.mkdirSync(remote)
  git(remote, 'init', '-q', '--bare', '-b', 'main')
  repo = initRepo(path.join(h.root, 'proj'))
  git(repo, 'config', 'user.name', 'test')
  git(repo, 'config', 'user.email', 'test@example.com')
  git(repo, 'remote', 'add', 'origin', remote)
  git(repo, 'push', '-q', 'origin', 'main')
  project = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project
  task = (await h.call('POST', API_PATHS.tasks, { body: { projectId: project.id, title: 'Fix', createWorktree: true } })).body.task
  commitFile(worktreeOf(), 'feature.txt')
  // base がどこにも checkout されていない状態を既定にする
  git(repo, 'checkout', '-q', '-b', 'parking')
  await setMode('merge')
  // 他の実行と混ざらない場所に一時 worktree を作らせて、残骸を確かめる
  mergeTmp = path.join(h.root, 'tmp')
  fs.mkdirSync(mergeTmp)
  originalTmpdir = process.env.TMPDIR
  process.env.TMPDIR = mergeTmp
})

afterEach(async () => {
  if (originalTmpdir === undefined) delete process.env.TMPDIR
  else process.env.TMPDIR = originalTmpdir
  await h.close()
})

describe('project finishMode', () => {
  it('defaults to pr, is changed by PATCH, and keeps isActive', async () => {
    expect((await setMode('pr')).body.project).toMatchObject({ finishMode: 'pr', isActive: true })

    expect((await setMode('merge')).body.project).toMatchObject({ finishMode: 'merge', isActive: true })
  })

  it.each(['rebase', '', null, 1])('rejects finishMode %j with 400', async (finishMode) => {
    expect((await setMode(finishMode)).status).toBe(400)
    expect(h.services.store.projects.get(project.id)!.finishMode).toBe('merge')
  })
})

describe('merge finish', () => {
  it('creates a --no-ff merge, pushes base, advances the local base and moves the task to done', async () => {
    const base = localMain()
    const head = taskHead()
    expect((await preview()).body).toMatchObject({ mode: 'merge', baseBranch: 'main', commitCount: 1, canCreatePr: true })

    const res = await finish(head)

    expect(res.body).toEqual({ mode: 'merge', mergedSha: remoteMain(), baseBranch: 'main' })
    expect(localMain()).toBe(remoteMain())
    expect(git(repo, 'rev-list', '--parents', '-n', '1', 'main').split(' ').slice(1)).toEqual([base, head])
    expect(h.services.store.tasks.get(task.id)!.column).toBe('done')
    expect(git(repo, 'worktree', 'list')).not.toContain('soma-finish-merge-')
    expect(tempMergeDirs()).toEqual([])
  })

  it('changes nothing and returns a fixed message when the merge conflicts', async () => {
    commitFile(worktreeOf(), 'a.txt', 'from task\n')
    git(repo, 'checkout', '-q', 'main')
    commitFile(repo, 'a.txt', 'from base\n')
    git(repo, 'push', '-q', 'origin', 'main')
    git(repo, 'checkout', '-q', 'parking')
    await preview()
    const { before, state } = snapshot()

    const res = await finish()

    expect(res.status).toBe(422)
    expect(res.body.error.message).toBe(FINISH_ERROR_MESSAGES.merge_conflict)
    expect(state()).toEqual(before)
  })

  it('refuses while another worktree has base checked out, leaving its uncommitted changes alone', async () => {
    const other = path.join(h.root, 'other')
    git(repo, 'worktree', 'add', '-q', other, 'main')
    fs.writeFileSync(path.join(other, 'a.txt'), 'uncommitted\n')
    const { before, state } = snapshot()

    expect((await preview()).body).toMatchObject({ canCreatePr: false, blockedReason: MERGE_BLOCKED_REASONS.baseInUse })
    const res = await finish()

    expect(res.status).toBe(422)
    expect(res.body.error.message).toBe(MERGE_BLOCKED_REASONS.baseInUse)
    expect(state()).toEqual(before)
    expect(fs.readFileSync(path.join(other, 'a.txt'), 'utf8')).toBe('uncommitted\n')
  })

  it('treats a base that is being rebased as in use', async () => {
    const rebaseDir = path.join(repo, '.git', 'rebase-merge')
    fs.mkdirSync(rebaseDir)
    fs.writeFileSync(path.join(rebaseDir, 'head-name'), 'refs/heads/main\n')

    expect((await preview()).body.blockedReason).toBe(MERGE_BLOCKED_REASONS.baseInUse)
  })

  it('keeps the local base and returns a fixed message when the push is rejected', async () => {
    fs.writeFileSync(path.join(remote, 'hooks', 'pre-receive'), '#!/bin/sh\necho "token=secret" >&2\nexit 1\n', { mode: 0o755 })
    await preview()
    const { before, state } = snapshot()

    const res = await finish()

    expect(res.status).toBe(422)
    expect(res.body.error.message).toBe(FINISH_ERROR_MESSAGES.push_failed)
    expect(JSON.stringify(res.body)).not.toMatch(/secret/)
    expect(JSON.stringify(res.body)).not.toContain(h.root)
    expect(state()).toEqual(before)
  })

  it('respects repository hooks: a failing pre-merge-commit hook stops the merge', async () => {
    fs.writeFileSync(path.join(repo, '.git', 'hooks', 'pre-merge-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    await preview()
    const { before, state } = snapshot()

    const res = await finish()

    expect(res.body.error.message).toBe(FINISH_ERROR_MESSAGES.merge_failed)
    expect(state()).toEqual(before)
  })

  it.each([
    ['ahead of', () => git(repo, 'update-ref', 'refs/heads/main', git(repo, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'local'))],
    ['behind', () => git(remote, 'update-ref', 'refs/heads/main', git(remote, '-c', 'user.name=t', 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'remote'))],
  ])('refuses when the local base is %s the remote', async (_label, diverge) => {
    diverge()
    await preview()
    const { before, state } = snapshot()

    const res = await finish()

    expect(res.body.error.message).toBe(MERGE_BLOCKED_REASONS.outOfSync)
    expect(state()).toEqual(before)
  })

  it('refuses when there is no commit to merge', async () => {
    git(worktreeOf(), 'reset', '-q', '--hard', 'main')

    expect((await preview()).body).toMatchObject({ canCreatePr: false, blockedReason: MERGE_BLOCKED_REASONS.noCommits })
  })

  it('refuses when HEAD moved after the preview', async () => {
    const confirmed = taskHead()
    await preview()
    commitFile(worktreeOf(), 'late.txt')
    const { before, state } = snapshot()

    const res = await finish(confirmed)

    expect(res.body.error.message).toBe(FINISH_HEAD_MISMATCH_MESSAGE)
    expect(state()).toEqual(before)
  })

  it('does not merge when the mode changed after a PR preview', async () => {
    await setMode('pr')
    await preview()
    await setMode('merge')
    const { before, state } = snapshot()

    const res = await finish()

    expect(res.status).toBe(409)
    expect(res.body.error.message).toBe(FINISH_HEAD_MISMATCH_MESSAGE)
    expect(state()).toEqual(before)
  })

  it('does not merge without a preview', async () => {
    const { before, state } = snapshot()

    const res = await finish()

    expect(res.status).toBe(409)
    expect(state()).toEqual(before)
  })
})
