import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_PATHS, PLAN_END_MARKER, PLAN_START_MARKER, type Task } from '@soma-kanban/shared'
import { assertAllowedIntegrationGit, assertIntegrationBranch } from '../../git/index.js'
import { BLOCKED_CHILDREN_STOP_THRESHOLD, MAX_CONCURRENT_CHILDREN } from '../../sessions/index.js'
import { createHarness, git, initRepo, LONG_RUNNING_SCRIPT, nodePreset, useIsolatedGit, type Harness } from './test-harness.js'

beforeAll(() => {
  useIsolatedGit()
  // merge コミットに必要。グローバル設定は隔離しているのでここで与える
  Object.assign(process.env, {
    GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com',
  })
})

let h: Harness
let repo: string
let projectId: string
let presetId: string
/** 親タスクのセッションに発行した hook トークン（親の AI が持つもの） */
let parentToken: string
let parent: Task

beforeEach(async () => {
  h = createHarness({ orchestrationLaunchTiming: { quietMs: 100, timeoutMs: 8000 } })
  repo = initRepo(path.join(h.root, 'proj'), { files: { 'a.txt': 'base\n' } })
  projectId = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project.id
  for (const preset of h.services.store.presets.list()) h.services.store.presets.delete(preset.id)
  presetId = h.services.store.presets.create({ ...nodePreset(LONG_RUNNING_SCRIPT), name: 'worker' }).id
  ;({ parent, token: parentToken } = newParent('親'))
})
afterEach(async () => { await h.close() })

function newParent(title: string): { parent: Task; token: string } {
  const task = h.services.store.tasks.create({ projectId, title })
  const session = h.services.store.sessions.create({ taskId: task.id, presetId })
  return { parent: task, token: h.auth.hookTokens.issue(session.id) }
}

const createChild = (token: string, parentId: string, body: Record<string, unknown> = {}) =>
  h.call('POST', API_PATHS.taskChildren(parentId), { token, body: { title: 'child', role: 'worker', createWorktree: false, ...body } })

describe('auth', () => {
  it('rejects a hook token on routes outside the orchestration allow-list', async () => {
    expect((await h.call('GET', API_PATHS.tasks, { token: parentToken })).status).toBe(401)
  })

  it('rejects requests without a token', async () => {
    expect((await createChild(null as unknown as string, parent.id)).status).toBe(401)
  })
})

describe('concurrent children limit', () => {
  it(`allows ${MAX_CONCURRENT_CHILDREN} running children and rejects the next one with 409`, async () => {
    for (let i = 0; i < MAX_CONCURRENT_CHILDREN; i++) {
      const res = await createChild(parentToken, parent.id, { title: `child ${i}`, presetId })
      expect(res.status).toBe(201)
      expect(res.body.task.orchestrationState).toBe('running')
    }
    const rejected = await createChild(parentToken, parent.id, { title: 'one too many', presetId })
    expect(rejected.status).toBe(409)
    expect(rejected.body.error.code).toBe('conflict')
    expect(h.services.store.tasks.listChildren(parent.id)).toHaveLength(MAX_CONCURRENT_CHILDREN)
  })

  it('holds the limit under parallel requests', async () => {
    const results = await Promise.all(Array.from({ length: 5 }, (_, i) => createChild(parentToken, parent.id, { title: `p${i}`, presetId })))
    expect(results.filter((r) => r.status === 201)).toHaveLength(MAX_CONCURRENT_CHILDREN)
    expect(results.filter((r) => r.status === 409)).toHaveLength(2)
  })

  it('frees a slot when a child session ends', async () => {
    const first = await createChild(parentToken, parent.id, { presetId })
    for (let i = 1; i < MAX_CONCURRENT_CHILDREN; i++) await createChild(parentToken, parent.id, { presetId })
    const live = h.services.store.sessions.list({ taskId: first.body.task.id }).at(-1)!
    await h.services.sessions.stop(live.id)
    expect((await createChild(parentToken, parent.id, { presetId })).status).toBe(201)
  })
})

describe('ownership', () => {
  it("rejects a hook token of another task's session when creating or listing children", async () => {
    const other = newParent('別の親')
    expect((await createChild(other.token, parent.id)).status).toBe(403)
    expect((await h.call('GET', API_PATHS.taskChildren(parent.id), { token: other.token })).status).toBe(403)
  })

  it('does not let a child session act as a parent (no nesting)', async () => {
    const child = (await createChild(parentToken, parent.id, { presetId })).body.task as Task
    const childSession = h.services.store.sessions.list({ taskId: child.id }).at(-1)!
    const childToken = h.auth.hookTokens.issue(childSession.id)
    expect((await createChild(childToken, child.id)).status).toBe(403)
    expect((await createChild(childToken, parent.id)).status).toBe(403)
  })

  it("rejects feedback to another parent's child", async () => {
    const other = newParent('別の親')
    const foreignChild = (await createChild(other.token, other.parent.id)).body.task as Task
    const res = await h.call('POST', API_PATHS.taskChildFeedback(parent.id, foreignChild.id), { token: parentToken, body: { message: 'やり直して' } })
    expect(res.status).toBe(403)
  })

  it("rejects merging another parent's child and merges nothing", async () => {
    const other = newParent('別の親')
    const foreignChild = (await createChild(other.token, other.parent.id)).body.task as Task
    const res = await h.call('POST', API_PATHS.taskOrchestrationMerge(parent.id), { token: parentToken, body: { workName: 'x', childIds: [foreignChild.id] } })
    expect(res.status).toBe(403)
    expect(git(repo, 'branch', '--list', 'orch/*')).toBe('')
  })

  it('lists only own children with their state', async () => {
    await createChild(parentToken, parent.id, { title: 'mine' })
    const other = newParent('別の親')
    await createChild(other.token, other.parent.id, { title: 'theirs' })
    const res = await h.call('GET', API_PATHS.taskChildren(parent.id), { token: parentToken })
    expect(res.body.children.map((c: { task: Task }) => c.task.title)).toEqual(['mine'])
  })
})

describe('integration branch safety', () => {
  it('refuses any merge target other than orch/<name>', () => {
    for (const branch of ['main', 'master', 'develop', 'orch/', 'orch/../main', 'orch/a/b', 'feature/x']) {
      expect(() => assertIntegrationBranch(branch), branch).toThrow(RangeError)
    }
    expect(() => assertIntegrationBranch('orch/feature-a')).not.toThrow()
  })

  it('refuses git push and other subcommands that could touch main or a remote', () => {
    for (const subcommand of ['push', 'fetch', 'pull', 'checkout', 'reset', 'branch', 'remote']) {
      expect(() => assertAllowedIntegrationGit([subcommand, 'origin', 'main']), subcommand).toThrow(RangeError)
    }
    expect(() => assertAllowedIntegrationGit(['merge', '--abort'])).not.toThrow()
  })

  it('rejects work names that would point at main or escape orch/', async () => {
    const mainBefore = git(repo, 'rev-parse', 'main')
    for (const workName of ['main', 'Main', '../main', 'a/b', '-x', '']) {
      const res = await h.call('POST', API_PATHS.taskOrchestrationMerge(parent.id), { token: parentToken, body: { workName } })
      // `main` は有効な作業名だが、統合先は常に orch/main になり main そのものには触れない
      expect(workName === 'main' ? [200] : [400], workName).toContain(res.status)
    }
    expect(git(repo, 'rev-parse', 'main')).toBe(mainBefore)
  })
})

async function childWithCommit(title: string, file: string, content: string): Promise<Task> {
  const res = await createChild(parentToken, parent.id, { title, createWorktree: true })
  expect(res.status).toBe(201)
  const child = res.body.task as Task
  fs.writeFileSync(path.join(child.worktreePath!, file), content)
  git(child.worktreePath!, 'add', '-A')
  git(child.worktreePath!, 'commit', '-q', '-m', `work: ${title}`)
  return child
}

describe('shared files for child worktrees', () => {
  it('links .env from the main checkout into a child worktree', async () => {
    fs.writeFileSync(path.join(repo, '.env'), 'DUMMY=1\n')
    const res = await createChild(parentToken, parent.id, { createWorktree: true })
    expect(res.status).toBe(201)
    const child = res.body.task as Task
    expect(fs.readlinkSync(path.join(child.worktreePath!, '.env'))).toBe(fs.realpathSync(path.join(repo, '.env')))
  })
})

describe('merge into the integration branch', () => {
  it('merges children into orch/<name> and leaves main untouched', async () => {
    const mainBefore = git(repo, 'rev-parse', 'main')
    const first = await childWithCommit('first', 'one.txt', '1\n')
    const second = await childWithCommit('second', 'two.txt', '2\n')

    const res = await h.call('POST', API_PATHS.taskOrchestrationMerge(parent.id), { token: parentToken, body: { workName: 'feature-a' } })

    expect(res.status).toBe(200)
    expect(res.body.branch).toBe('orch/feature-a')
    expect(res.body.outcomes.map((o: { result: string }) => o.result)).toEqual(['merged', 'merged'])
    expect(git(repo, 'rev-parse', 'main')).toBe(mainBefore)
    const files = git(repo, 'ls-tree', '-r', '--name-only', 'orch/feature-a').split('\n')
    expect(files).toEqual(expect.arrayContaining(['one.txt', 'two.txt']))
    expect(h.services.store.tasks.get(first.id)!.orchestrationState).toBe('merged')
    expect(h.services.store.tasks.get(second.id)!.orchestrationState).toBe('merged')
  })

  it('aborts a conflicting merge, marks the child blocked and leaves the integration branch clean', async () => {
    const first = await childWithCommit('first', 'a.txt', 'first\n')
    const second = await childWithCommit('second', 'a.txt', 'second\n')

    const res = await h.call('POST', API_PATHS.taskOrchestrationMerge(parent.id), { token: parentToken, body: { workName: 'feature-b' } })

    expect(res.status).toBe(200)
    expect(res.body.outcomes).toEqual([
      { childId: first.id, result: 'merged' },
      { childId: second.id, result: 'conflict', reason: expect.stringContaining('a.txt') },
    ])
    expect(h.services.store.tasks.get(second.id)!.orchestrationState).toBe('blocked')
    const integrationWorktree = git(repo, 'worktree', 'list', '--porcelain').split('\n').find((l) => l.includes('orch-feature-b'))!.replace('worktree ', '')
    expect(git(integrationWorktree, 'status', '--porcelain')).toBe('')
  })
})

describe('merge failures that are not conflicts', () => {
  it('keeps earlier merged children, skips only the failing one and leaves no MERGE_HEAD', async () => {
    const first = await childWithCommit('first', 'one.txt', '1\n')
    const second = await childWithCommit('second', 'two.txt', '2\n')
    const third = await childWithCommit('third', 'three.txt', '3\n')
    // second（two.txt を足す子）のマージコミットだけ hook で失敗させる（衝突ではない失敗）
    const hookPath = path.join(repo, '.git', 'hooks', 'pre-merge-commit')
    fs.writeFileSync(hookPath, '#!/bin/sh\n[ -f two.txt ] && exit 1\nexit 0\n', { mode: 0o755 })

    const res = await h.call('POST', API_PATHS.taskOrchestrationMerge(parent.id), { token: parentToken, body: { workName: 'feature-c' } })

    expect(res.status).toBe(200)
    expect(res.body.outcomes).toEqual([
      { childId: first.id, result: 'merged' },
      { childId: second.id, result: 'skipped', reason: expect.not.stringContaining('/') },
      { childId: third.id, result: 'merged' },
    ])
    const integrationWorktree = git(repo, 'worktree', 'list', '--porcelain').split('\n').find((l) => l.includes('orch-feature-c'))!.replace('worktree ', '')
    expect(fs.existsSync(path.join(git(integrationWorktree, 'rev-parse', '--git-dir'), 'MERGE_HEAD'))).toBe(false)
    expect(git(integrationWorktree, 'status', '--porcelain')).toBe('')
    expect(h.services.store.tasks.get(second.id)!.orchestrationState).not.toBe('merged')
  })
})

describe('blocked children stop the parent', () => {
  it(`refuses new children and marks the parent blocked once ${BLOCKED_CHILDREN_STOP_THRESHOLD} children are blocked`, async () => {
    for (let i = 0; i < BLOCKED_CHILDREN_STOP_THRESHOLD; i++) {
      const child = (await createChild(parentToken, parent.id, { title: `b${i}` })).body.task as Task
      h.services.store.tasks.update(child.id, { orchestrationState: 'blocked' })
    }

    const rejected = await createChild(parentToken, parent.id, { title: 'more' })
    expect(rejected.status).toBe(409)
    expect(rejected.body.error.message).toContain('報告')

    const listed = await h.call('GET', API_PATHS.taskChildren(parent.id), { token: parentToken })
    expect(listed.body.parent.orchestrationState).toBe('blocked')
  })

  it('does not stop the parent below the threshold', async () => {
    const child = (await createChild(parentToken, parent.id)).body.task as Task
    h.services.store.tasks.update(child.id, { orchestrationState: 'blocked' })
    expect((await createChild(parentToken, parent.id, { title: 'ok' })).status).toBe(201)
  })
})

describe('feedback', () => {
  it('writes the message into a live child session and marks it rework', async () => {
    const child = (await createChild(parentToken, parent.id, { presetId })).body.task as Task
    const res = await h.call('POST', API_PATHS.taskChildFeedback(parent.id, child.id), { token: parentToken, body: { message: 'テストを足して' } })
    expect(res.status).toBe(200)
    expect(res.body.task.orchestrationState).toBe('rework')
    expect(res.body.startedSessionId).toBeUndefined()
  })

  it('rejects feedback while the parent is stopped by blocked children', async () => {
    const children: Task[] = []
    for (let i = 0; i < BLOCKED_CHILDREN_STOP_THRESHOLD; i++) {
      const child = (await createChild(parentToken, parent.id, { title: `b${i}` })).body.task as Task
      h.services.store.tasks.update(child.id, { orchestrationState: 'blocked' })
      children.push(child)
    }
    const res = await h.call('POST', API_PATHS.taskChildFeedback(parent.id, children[0]!.id), { token: parentToken, body: { message: 'x' } })
    expect(res.status).toBe(409)
  })

  it('rejects feedback to a merged child', async () => {
    const child = (await createChild(parentToken, parent.id)).body.task as Task
    h.services.store.tasks.update(child.id, { orchestrationState: 'merged' })
    const res = await h.call('POST', API_PATHS.taskChildFeedback(parent.id, child.id), { token: parentToken, body: { message: 'x' } })
    expect(res.status).toBe(409)
  })
})

describe('orchestration settings', () => {
  it('returns empty presets by default', async () => {
    const res = await h.call('GET', API_PATHS.orchestrationSettings)
    expect(res.body).toEqual({ presets: {} })
  })

  it('saves valid presets and returns them on the next GET', async () => {
    const put = await h.call('PUT', API_PATHS.orchestrationSettings, { body: { presets: { worker: presetId, coordinator: presetId } } })
    expect(put.status).toBe(200)
    expect((await h.call('GET', API_PATHS.orchestrationSettings)).body).toEqual({ presets: { worker: presetId, coordinator: presetId } })
  })

  it.each([
    ['unknown preset id', { worker: 'nope' }],
    ['unknown slot', { boss: 'x' }],
    ['non-string id', { worker: 1 }],
  ])('rejects %s with a fixed 400 and saves nothing', async (_name, presets) => {
    const res = await h.call('PUT', API_PATHS.orchestrationSettings, { body: { presets } })
    expect(res.status).toBe(400)
    expect(res.body.error.message).toBe('presets の枠または preset ID が正しくありません')
    expect((await h.call('GET', API_PATHS.orchestrationSettings)).body).toEqual({ presets: {} })
  })

  it('rejects a missing presets object', async () => {
    expect((await h.call('PUT', API_PATHS.orchestrationSettings, { body: {} })).status).toBe(400)
  })

  it('does not accept hook tokens or missing tokens', async () => {
    expect((await h.call('GET', API_PATHS.orchestrationSettings, { token: parentToken })).status).toBe(401)
    expect((await h.call('PUT', API_PATHS.orchestrationSettings, { token: parentToken, body: { presets: {} } })).status).toBe(401)
    expect((await h.call('GET', API_PATHS.orchestrationSettings, { token: null })).status).toBe(401)
  })
})

describe('orchestration settings: models', () => {
  const put = (body: Record<string, unknown>) => h.call('PUT', API_PATHS.orchestrationSettings, { body })

  it('saves models and returns them on the next GET', async () => {
    expect((await put({ presets: { worker: presetId }, models: { worker: 'sonnet', final_review: 'claude-opus-5-5' } })).status).toBe(200)
    expect((await h.call('GET', API_PATHS.orchestrationSettings)).body).toEqual({
      presets: { worker: presetId }, models: { worker: 'sonnet', final_review: 'claude-opus-5-5' },
    })
  })

  it('keeps saved models when a client sends presets only', async () => {
    await put({ presets: {}, models: { worker: 'opus' } })
    await put({ presets: { worker: presetId } })
    expect((await h.call('GET', API_PATHS.orchestrationSettings)).body.models).toEqual({ worker: 'opus' })
  })

  it('clears a model when models omits the slot', async () => {
    await put({ presets: {}, models: { worker: 'opus' } })
    await put({ presets: {}, models: {} })
    expect((await h.call('GET', API_PATHS.orchestrationSettings)).body).toEqual({ presets: {} })
  })

  it.each([
    ['shell metacharacters', { worker: 'opus; ls' }],
    ['leading space', { worker: ' opus' }],
    ['too long', { worker: 'a'.repeat(65) }],
    ['empty', { worker: '' }],
    ['non-string', { worker: 1 }],
    ['unknown slot', { boss: 'opus' }],
  ])('rejects %s with a fixed 400 and saves nothing', async (_name, models) => {
    const res = await put({ presets: {}, models })
    expect(res.status).toBe(400)
    expect(res.body.error.message).toBe('models の枠またはモデル名が正しくありません')
    expect((await h.call('GET', API_PATHS.orchestrationSettings)).body).toEqual({ presets: {} })
  })

  it('rejects models that is not an object', async () => {
    expect((await put({ presets: {}, models: ['opus'] })).status).toBe(400)
  })

  it('reads a legacy settings file without models', async () => {
    fs.writeFileSync(path.join(h.services.store.home, 'orchestration-settings.json'), JSON.stringify({ presets: { worker: presetId } }))
    expect((await h.call('GET', API_PATHS.orchestrationSettings)).body).toEqual({ presets: { worker: presetId } })
  })

  it('passes the role model to the session start when launching a child', async () => {
    await put({ presets: { investigator: presetId }, models: { worker: 'sonnet', investigator: 'opus' } })
    const spy = vi.spyOn(h.services.sessions, 'start')
    await createChild(parentToken, parent.id, { presetId, role: 'investigator' })
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ presetId, model: 'opus' }))
  })

  it('starts a child without model when none is configured for the role', async () => {
    await put({ presets: {}, models: { worker: 'sonnet' } })
    const spy = vi.spyOn(h.services.sessions, 'start')
    await createChild(parentToken, parent.id, { presetId, role: 'investigator' })
    expect(spy.mock.calls[0]![0]).not.toHaveProperty('model')
  })

  it('does not apply the role model when the parent picks a different preset than the one set for the slot', async () => {
    const otherPresetId = h.services.store.presets.create({ ...nodePreset(LONG_RUNNING_SCRIPT), name: 'other' }).id
    await put({ presets: { worker: presetId }, models: { worker: 'sonnet' } })
    const spy = vi.spyOn(h.services.sessions, 'start')
    await createChild(parentToken, parent.id, { presetId: otherPresetId, role: 'worker' })
    expect(spy.mock.calls[0]![0]).not.toHaveProperty('model')
  })

  it('applies the role model when the parent picks the preset set for the slot', async () => {
    await put({ presets: { worker: presetId }, models: { worker: 'sonnet' } })
    const spy = vi.spyOn(h.services.sessions, 'start')
    await createChild(parentToken, parent.id, { presetId, role: 'worker' })
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ presetId, model: 'sonnet' }))
  })
})

describe('plan section in the parent description', () => {
  // token は null で「付けない」。省略するとハーネスがマスタートークンを付ける
  const putPlan = (token: string | null, taskId: string, plan: unknown) => h.call('PUT', API_PATHS.taskPlan(taskId), { token, body: { plan } })
  const getPlan = (token: string | null, taskId: string) => h.call('GET', API_PATHS.taskPlan(taskId), { token })

  it('returns null before the parent writes a plan', async () => {
    expect((await getPlan(parentToken, parent.id)).body).toEqual({ plan: null })
  })

  it('writes the plan below the request and keeps the request text', async () => {
    h.services.store.tasks.update(parent.id, { description: '子の並べ替えを作りたい' })
    const res = await putPlan(parentToken, parent.id, '## 計画\n### T-001')
    expect(res.status).toBe(200)
    expect(h.services.store.tasks.get(parent.id)!.description).toBe(`子の並べ替えを作りたい\n\n${PLAN_START_MARKER}\n## 計画\n### T-001\n${PLAN_END_MARKER}`)
  })

  it('reads back a plan the human edited in the description', async () => {
    await putPlan(parentToken, parent.id, '親の計画')
    const edited = h.services.store.tasks.get(parent.id)!.description.replace('親の計画', '人が直した計画')
    // 編集ダイアログと同じく、タイトルと概要をセットで送る
    await h.call('PATCH', API_PATHS.task(parent.id), { body: { title: parent.title, description: edited } })
    expect((await getPlan(parentToken, parent.id)).body).toEqual({ plan: '人が直した計画' })
  })

  it("rejects a hook token of another task's session", async () => {
    const other = newParent('別の親')
    expect((await putPlan(other.token, parent.id, '乗っ取り')).status).toBe(403)
    expect((await getPlan(other.token, parent.id)).status).toBe(403)
    expect(h.services.store.tasks.get(parent.id)!.description).toBe('')
  })

  it('does not let a child task hold a plan', async () => {
    const child = (await createChild(parentToken, parent.id, { presetId })).body.task as Task
    const childToken = h.auth.hookTokens.issue(h.services.store.sessions.list({ taskId: child.id }).at(-1)!.id)
    expect((await putPlan(childToken, child.id, '子の計画')).status).toBe(403)
  })

  it('rejects requests without a token', async () => {
    expect((await putPlan(null, parent.id, '計画')).status).toBe(401)
  })

  it('keeps the hook token away from the general task update route', async () => {
    expect((await h.call('PATCH', API_PATHS.task(parent.id), { token: parentToken, body: { title: 't', description: 'x' } })).status).toBe(401)
  })

  it('refuses to guess when the human broke the markers and leaves the description as is', async () => {
    const broken = `依頼\n${PLAN_START_MARKER}\n計画`
    h.services.store.tasks.update(parent.id, { description: broken })
    expect((await putPlan(parentToken, parent.id, '新しい計画')).status).toBe(409)
    expect((await getPlan(parentToken, parent.id)).status).toBe(409)
    expect(h.services.store.tasks.get(parent.id)!.description).toBe(broken)
  })

  it.each([
    ['a plan that contains a marker', `計画 ${PLAN_END_MARKER}`],
    ['a non-string plan', 1],
  ])('rejects %s with 400', async (_label, plan) => {
    expect((await putPlan(parentToken, parent.id, plan)).status).toBe(400)
  })

  it('rejects a plan that would push the description over its limit', async () => {
    expect((await putPlan(parentToken, parent.id, 'a'.repeat(10_000))).status).toBe(400)
    expect(h.services.store.tasks.get(parent.id)!.description).toBe('')
  })
})
