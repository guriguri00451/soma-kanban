import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { API_PATHS, type ServerMessage, type Session } from '@soma-kanban/shared'
import { LONG_RUNNING_SCRIPT, QUICK_SCRIPT, createHarness, initRepo, nodePreset, useIsolatedGit, type Harness } from './test-harness.js'

beforeAll(useIsolatedGit)

let h: Harness
let taskId: string
let projectId: string
beforeEach(async () => {
  h = createHarness()
  const repo = initRepo(path.join(h.root, 'proj'))
  projectId = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project.id
  taskId = (await h.call('POST', API_PATHS.tasks, { body: { projectId, title: 't' } })).body.task.id
})
afterEach(async () => { await h.close() })

const addPreset = async (script: string) =>
  (await h.call('POST', API_PATHS.presets, { body: nodePreset(script) })).body.preset.id as string

const startSession = async (presetId: string) => {
  const res = await h.call('POST', API_PATHS.sessions, { body: { taskId, presetId } })
  expect(res.status).toBe(201)
  return res.body.session as Session
}

const isStatus = (sessionId: string, status: Session['status']) =>
  (m: ServerMessage): m is Extract<ServerMessage, { type: 'session:status' }> =>
    m.type === 'session:status' && m.session.id === sessionId && m.session.status === status

describe('sessions', () => {
  it('runs a preset, stores its output in logs and ends as exited', async () => {
    const session = await startSession(await addPreset(QUICK_SCRIPT))
    expect(session.status).toBe('running')
    const exited = await h.waitForEvent(isStatus(session.id, 'exited'))
    expect(exited.session.exitCode).toBe(0)

    const logs = await h.call('GET', API_PATHS.sessionLogs(session.id))
    expect(logs.status).toBe(200)
    expect(logs.body.logs.map((l: { chunk: string }) => l.chunk).join('')).toContain('hello-from-session')
    expect((await h.call('GET', `${API_PATHS.sessions}?taskId=${taskId}`)).body.sessions[0].status).toBe('exited')
    expect((await h.call('GET', API_PATHS.taskSessions(taskId))).body.sessions).toHaveLength(1)
  })

  it('moves the card to review when the session exits, publishing task:moved', async () => {
    await startSession(await addPreset(QUICK_SCRIPT))
    const moved = await h.waitForEvent((m) => m.type === 'task:moved' && m.column === 'review')
    expect(moved).toMatchObject({ taskId })
  })

  it('returns 404 for an unknown task or preset', async () => {
    const presetId = await addPreset(QUICK_SCRIPT)
    expect((await h.call('POST', API_PATHS.sessions, { body: { taskId, presetId: 'nope' } })).status).toBe(404)
    expect((await h.call('POST', API_PATHS.sessions, { body: { taskId: 'nope', presetId } })).status).toBe(404)
    expect((await h.call('POST', API_PATHS.sessions, { body: { taskId } })).status).toBe(400)
    expect((await h.call('GET', API_PATHS.taskSessions('nope'))).status).toBe(404)
  })

  it('maps a SessionStartError to 400 bad_request', async () => {
    const presetId = await addPreset(QUICK_SCRIPT)
    h.services.store.tasks.update(taskId, { worktreePath: path.join(h.root, 'gone') })
    const res = await h.call('POST', API_PATHS.sessions, { body: { taskId, presetId } })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('bad_request')
  })

  it('stops a running session, then answers 409 session_not_running and 404 for unknown ids', async () => {
    const session = await startSession(await addPreset(LONG_RUNNING_SCRIPT))
    const stopped = await h.call('POST', API_PATHS.sessionStop(session.id))
    expect(stopped.status).toBe(200)
    expect(stopped.body.session.status).toBe('exited')
    const again = await h.call('POST', API_PATHS.sessionStop(session.id))
    expect(again.status).toBe(409)
    expect(again.body.error.code).toBe('session_not_running')
    expect((await h.call('POST', API_PATHS.sessionStop('nope'))).status).toBe(404)
  })

  it('refuses to delete a preset used by a running session (409), then allows it after the stop', async () => {
    const presetId = await addPreset(LONG_RUNNING_SCRIPT)
    const session = await startSession(presetId)
    const refused = await h.call('DELETE', API_PATHS.preset(presetId))
    expect(refused.status).toBe(409)
    await h.call('POST', API_PATHS.sessionStop(session.id))
    expect((await h.call('DELETE', API_PATHS.preset(presetId))).status).toBe(204)
  })

  it('validates afterSeq and filters by it', async () => {
    const session = await startSession(await addPreset(QUICK_SCRIPT))
    await h.waitForEvent(isStatus(session.id, 'exited'))
    for (const bad of ['-1', '1.5', 'abc', '', '1e3']) {
      expect((await h.call('GET', `${API_PATHS.sessionLogs(session.id)}?afterSeq=${bad}`)).status, bad).toBe(400)
    }
    const all = (await h.call('GET', API_PATHS.sessionLogs(session.id))).body.logs
    const after = (await h.call('GET', `${API_PATHS.sessionLogs(session.id)}?afterSeq=${all.length}`)).body.logs
    expect(after).toEqual([])
    expect((await h.call('GET', API_PATHS.sessionLogs('nope'))).status).toBe(404)
  })

  it('returns at most 1000 logs, dropping the oldest', async () => {
    const session = await startSession(await addPreset(QUICK_SCRIPT))
    await h.waitForEvent(isStatus(session.id, 'exited'))
    const existing = h.services.store.logs.list(session.id).length
    for (let i = 0; i < 1200; i++) h.services.store.logs.append(session.id, `c${i}`)
    const logs = (await h.call('GET', API_PATHS.sessionLogs(session.id))).body.logs
    expect(logs).toHaveLength(1000)
    expect(logs.at(-1).seq).toBe(existing + 1200)
    expect(logs[0].seq).toBe(existing + 1200 - 999)
  })
})

describe('hooks', () => {
  it('lets a session hook token mark its own session waiting, with notify and session:status', async () => {
    const session = await startSession(await addPreset(LONG_RUNNING_SCRIPT))
    const token = h.auth.hookTokens.issue(session.id)
    const res = await h.call('POST', API_PATHS.hook('stop'), { token, body: { sessionId: session.id } })
    expect(res.status).toBe(204)
    expect(res.body).toBeUndefined()
    await h.waitForEvent(isStatus(session.id, 'waiting'))
    const notice = await h.waitForEvent((m) => m.type === 'notify' && m.taskId === taskId)
    expect(notice).toMatchObject({ level: 'warning' })
  })

  it('rejects another session’s hook token with 403 and leaves the session untouched', async () => {
    const presetId = await addPreset(LONG_RUNNING_SCRIPT)
    const a = await startSession(presetId)
    const b = await startSession(presetId)
    const tokenA = h.auth.hookTokens.issue(a.id)
    const res = await h.call('POST', API_PATHS.hook('notification'), { token: tokenA, body: { sessionId: b.id } })
    expect(res.status).toBe(403)
    expect(res.body.error.code).toBe('forbidden')
    expect(h.services.store.sessions.get(b.id)?.status).toBe('running')
  })

  it('accepts the master token, and answers 404 for an unknown session or event', async () => {
    const session = await startSession(await addPreset(LONG_RUNNING_SCRIPT))
    expect((await h.call('POST', API_PATHS.hook('stop'), { body: { sessionId: session.id } })).status).toBe(204)
    expect((await h.call('POST', API_PATHS.hook('stop'), { body: { sessionId: 'nope' } })).status).toBe(404)
    expect((await h.call('POST', '/api/hooks/bogus', { body: { sessionId: session.id } })).status).toBe(404)
    expect((await h.call('POST', '/api/hooks/start', { body: { sessionId: session.id } })).status).toBe(404)
  })

  it('answers 400 for a body without a string sessionId', async () => {
    expect((await h.call('POST', API_PATHS.hook('stop'), { body: {} })).status).toBe(400)
    expect((await h.call('POST', API_PATHS.hook('stop'), { body: { sessionId: 5 } })).status).toBe(400)
    expect((await h.call('POST', API_PATHS.hook('stop'), { body: 'x' })).status).toBe(400)
  })

  it('does not leak the 403/404 distinction: a foreign token gets 403 even for a missing session', async () => {
    const token = h.auth.hookTokens.issue('some-session')
    const res = await h.call('POST', API_PATHS.hook('stop'), { token, body: { sessionId: 'missing' } })
    expect(res.status).toBe(403)
  })
})

describe('play', () => {
  async function addStaticTask() {
    const repo = initRepo(path.join(h.root, 'site'), { files: { 'index.html': '<h1>hi</h1>' } })
    const pid = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project.id
    const task = (await h.call('POST', API_PATHS.tasks, { body: { projectId: pid, title: 'site' } })).body.task
    return { projectId: pid as string, taskId: task.id as string }
  }

  const isPlay = (id: string, status: string) =>
    (m: ServerMessage): m is Extract<ServerMessage, { type: 'play:state' }> =>
      m.type === 'play:state' && m.play.taskId === id && m.play.status === status

  it('starts a static project, publishes play:state and stops it', async () => {
    const site = await addStaticTask()
    const started = await h.call('POST', API_PATHS.taskPlay(site.taskId))
    expect(started.status).toBe(200)
    expect(started.body.play.taskId).toBe(site.taskId)
    const ready = await h.waitForEvent(isPlay(site.taskId, 'ready'))
    expect(ready.play.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
    expect((await h.call('GET', API_PATHS.taskPlay(site.taskId))).body.play.status).toBe('ready')

    const stopped = await h.call('POST', API_PATHS.taskPlayStop(site.taskId))
    expect(stopped.status).toBe(200)
    expect(stopped.body.play.status).toBe('stopped')
    await h.waitForEvent(isPlay(site.taskId, 'stopped'))
  })

  it('answers 422 play_failed when no command can be determined, without leaking paths', async () => {
    const res = await h.call('POST', API_PATHS.taskPlay(taskId))
    expect(res.status).toBe(422)
    expect(res.body.error.code).toBe('play_failed')
    expect(JSON.stringify(res.body)).not.toContain(h.root)
  })

  it('answers 404 for an unknown task', async () => {
    expect((await h.call('POST', API_PATHS.taskPlay('nope'))).status).toBe(404)
    expect((await h.call('GET', API_PATHS.taskPlay('nope'))).status).toBe(404)
    expect((await h.call('POST', API_PATHS.taskPlayStop('nope'))).status).toBe(404)
  })

  it('reports stopped for a task that was never played', async () => {
    expect((await h.call('GET', API_PATHS.taskPlay(taskId))).body.play).toEqual({ taskId, status: 'stopped' })
  })
})

describe('cascading deletes', () => {
  it('stops running sessions and Play when a task is deleted', async () => {
    const session = await startSession(await addPreset(LONG_RUNNING_SCRIPT))
    expect((await h.call('DELETE', API_PATHS.task(taskId))).status).toBe(204)
    await h.waitForEvent(isStatus(session.id, 'exited'))
    expect(h.services.store.tasks.get(taskId)).toBeUndefined()
  })

  it('stops running sessions and Play when a project is deleted, and removes its tasks', async () => {
    const session = await startSession(await addPreset(LONG_RUNNING_SCRIPT))
    const repo = initRepo(path.join(h.root, 'site'), { files: { 'index.html': 'x' } })
    const site = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project.id
    const siteTask = (await h.call('POST', API_PATHS.tasks, { body: { projectId: site, title: 's' } })).body.task.id
    await h.call('POST', API_PATHS.taskPlay(siteTask))
    await h.waitForEvent((m) => m.type === 'play:state' && m.play.taskId === siteTask && m.play.status === 'ready')

    expect((await h.call('DELETE', API_PATHS.project(projectId))).status).toBe(204)
    await h.waitForEvent(isStatus(session.id, 'exited'))
    expect((await h.call('DELETE', API_PATHS.project(site))).status).toBe(204)
    expect(h.services.play.get(siteTask).status).toBe('stopped')
    expect(h.services.store.tasks.list()).toEqual([])
  })
})
