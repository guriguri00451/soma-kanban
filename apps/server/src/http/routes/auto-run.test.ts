import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { API_PATHS, type ServerMessage, type Session } from '@soma-kanban/shared'
import { createHarness, initRepo, nodePreset, useIsolatedGit, type Harness } from './test-harness.js'

beforeAll(useIsolatedGit)

// 受け取った入力を GOT: 付きで JSON として出力する。端末のエコーとは区別できる
const ECHO_SCRIPT = "console.log('ready'); process.stdin.on('data', (d) => console.log('GOT:' + JSON.stringify(String(d))))"
const QUIET_PERIOD_MS = 300

let h: Harness
let taskId: string

beforeEach(async () => {
  h = createHarness({ autoRunLaunchTiming: { quietMs: 150, timeoutMs: 8000 } })
  const repo = initRepo(path.join(h.root, 'proj'))
  const projectId = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project.id
  taskId = (await h.call('POST', API_PATHS.tasks, { body: { projectId, title: '画面を直す', description: '色を\n青にする' } })).body.task.id
  // 初期プリセット（実在しないコマンド）が先頭に来ないよう、テスト用だけにする
  for (const preset of h.services.store.presets.list()) h.services.store.presets.delete(preset.id)
})
afterEach(async () => { await h.close() })

const move = (column: string) => h.call('POST', API_PATHS.taskMove(taskId), { body: { column, order: 0 } })
const sessionsOf = (): Session[] => h.services.store.sessions.list({ taskId })
const outputOf = (sessionId: string) => h.services.sessions.subscribe(sessionId, () => {}).replay
const isNotify = (message: ServerMessage): message is Extract<ServerMessage, { type: 'notify' }> => message.type === 'notify'
const settle = () => new Promise((resolve) => setTimeout(resolve, QUIET_PERIOD_MS))

async function addPreset(name = 'echo'): Promise<string> {
  return (await h.call('POST', API_PATHS.presets, { body: { ...nodePreset(ECHO_SCRIPT), name } })).body.preset.id
}

async function waitForPrompt(sessionId: string): Promise<string> {
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    const output = outputOf(sessionId)
    if (output.includes('GOT:')) return output
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('prompt did not reach the session')
}

describe('auto run on move to In Progress', () => {
  it('starts a session with the first preset and sends title and description as one line', async () => {
    const presetId = await addPreset()
    expect((await move('in_progress')).status).toBe(200)

    await h.waitForEvent((m) => m.type === 'session:status')
    const [session] = sessionsOf() as [Session]
    expect(session.presetId).toBe(presetId)
    expect(await waitForPrompt(session.id)).toContain('GOT:"画面を直す 色を 青にする\\n"')  // PTY の行規律が末尾の Enter(\r) を \n に変える
  })

  it('reuses the preset of the previous session even when it is not the first one', async () => {
    await addPreset()
    const secondId = await addPreset('second')
    const previous = h.services.store.sessions.create({ taskId, presetId: secondId })
    h.services.store.sessions.updateStatus(previous.id, 'exited', { exitCode: 0 })

    await move('in_progress')
    await h.waitForEvent((m) => m.type === 'session:status' && m.session.id !== previous.id)

    expect(sessionsOf().at(-1)?.presetId).toBe(secondId)
  })

  it('does not start a second session when one is already live', async () => {
    const presetId = await addPreset()
    const live = h.services.sessions.start({ taskId, presetId })

    await move('in_progress')
    await settle()

    expect(sessionsOf().map((s) => s.id)).toEqual([live.id])
  })

  it('does not start a session when reordering inside In Progress', async () => {
    await addPreset()
    h.services.store.tasks.move(taskId, 'in_progress', 0, { manual: false })

    await move('in_progress')
    await settle()

    expect(sessionsOf()).toEqual([])
  })

  it('does not start a session when moving to other columns', async () => {
    await addPreset()
    await move('review')
    await settle()
    expect(sessionsOf()).toEqual([])
  })

  it('notifies and keeps the card in place when there is no preset', async () => {
    expect((await move('in_progress')).status).toBe(200)

    const notice = await h.waitForEvent(isNotify)
    expect(notice.taskId).toBe(taskId)
    expect(h.services.store.tasks.get(taskId)?.column).toBe('in_progress')
  })
})

describe('coordinator prompt injection', () => {
  // 長い 1 行は cooked モードの行バッファ上限（1024 バイト）で切れるので、raw モードで Enter(\r) まで貯めて出力する
  const RAW_ECHO_SCRIPT = [
    "let buf = ''; console.log('ready'); process.stdin.setRawMode(true)",
    "process.stdin.on('data', (d) => { buf += d; if (buf.endsWith('\\r')) { console.log('GOT:' + JSON.stringify(buf)); buf = '' } })",
  ].join('; ')

  async function addRawPreset(): Promise<string> {
    return (await h.call('POST', API_PATHS.presets, { body: nodePreset(RAW_ECHO_SCRIPT) })).body.preset.id
  }
  const createTask = (role?: 'coordinator') =>
    h.services.store.tasks.create({ projectId: h.services.store.tasks.get(taskId)!.projectId, title: '全体を直す', description: '', ...(role && { role }) }).id

  it('injects the coordinator prompt with the task id when a coordinator task starts', async () => {
    await addRawPreset()
    const coordinatorId = createTask('coordinator')

    await h.call('POST', API_PATHS.taskMove(coordinatorId), { body: { column: 'in_progress', order: 0 } })
    await h.waitForEvent((m) => m.type === 'session:status')

    const output = await waitForPrompt(h.services.store.sessions.list({ taskId: coordinatorId })[0]!.id)
    expect(output).toContain(`/api/tasks/${coordinatorId}/children`)
    expect(output).toContain('【今回の依頼】全体を直す')
  })

  it('starts a coordinator with the preset configured for the coordinator slot', async () => {
    await addRawPreset()
    const coordinatorPresetId = await addRawPreset()
    await h.call('PUT', API_PATHS.orchestrationSettings, { body: { presets: { coordinator: coordinatorPresetId } } })
    const coordinatorId = createTask('coordinator')

    await h.call('POST', API_PATHS.taskMove(coordinatorId), { body: { column: 'in_progress', order: 0 } })
    await h.waitForEvent((m) => m.type === 'session:status')

    expect(h.services.store.sessions.list({ taskId: coordinatorId })[0]?.presetId).toBe(coordinatorPresetId)
  })

  it('keeps sending only title and description for a task without the coordinator role', async () => {
    await addRawPreset()
    const plainId = createTask()

    await h.call('POST', API_PATHS.taskMove(plainId), { body: { column: 'in_progress', order: 0 } })
    await h.waitForEvent((m) => m.type === 'session:status')

    const output = await waitForPrompt(h.services.store.sessions.list({ taskId: plainId })[0]!.id)
    expect(output).toContain('GOT:"全体を直す\\r"')
    expect(output).not.toContain('coordinator')
  })
})
