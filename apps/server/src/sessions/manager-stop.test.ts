import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openStore, type Store } from '../store/index.js'
import { SessionManager, SessionStopError } from './manager.js'
import type { PtyExit, PtyFactory } from './pty.js'

const KILL_GRACE_MS = 20

let root: string
let store: Store
let manager: SessionManager
let emitExit: (exit: PtyExit) => void

/** kill を受けても終了通知を出さない PTY */
const stuckPty: PtyFactory = () => ({
  // 実在しない pid。起動時の回収処理などが他のプロセスへシグナルを送らないようにする
  pid: 2 ** 30,
  onData: () => {},
  onExit: (listener) => { emitExit = listener },
  write: () => {},
  resize: () => {},
  kill: () => {},
})

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'soma-stop-'))
  store = openStore({ home: path.join(root, 'home') })
  manager = new SessionManager({
    store, serverUrl: 'http://127.0.0.1:4317', hookTokens: { issue: () => 'token', revoke: () => {} },
    ptyFactory: stuckPty, killGraceMs: KILL_GRACE_MS,
  })
})

afterEach(async () => {
  await manager.shutdown()
  store.close()
  fs.rmSync(root, { recursive: true, force: true })
})

function startSession() {
  const project = store.projects.create({ name: 'p', path: root, source: 'manual' })
  const task = store.tasks.create({ projectId: project.id, title: 't', description: '' })
  const preset = store.presets.create({ name: 'stuck', command: 'stuck', args: [], env: {} })
  return { taskId: task.id, session: manager.start({ taskId: task.id, presetId: preset.id }) }
}

describe('stopTaskSessions', () => {
  it('fails, and keeps failing on retry, while the exit is not confirmed', async () => {
    const { taskId, session } = startSession()

    await expect(manager.stopTaskSessions(taskId)).rejects.toBeInstanceOf(SessionStopError)
    await expect(manager.stopTaskSessions(taskId)).rejects.toBeInstanceOf(SessionStopError)
    expect(store.sessions.get(session.id)?.status).toBe('running')
  })

  it('does not count a timed-out stop() as a confirmed exit', async () => {
    const { taskId, session } = startSession()
    await manager.stop(session.id)

    await expect(manager.stopTaskSessions(taskId)).rejects.toBeInstanceOf(SessionStopError)
  })

  it('succeeds once the exit notification arrives', async () => {
    const { taskId, session } = startSession()
    await manager.stop(session.id)
    emitExit({ exitCode: 0 })

    await expect(manager.stopTaskSessions(taskId)).resolves.toBeUndefined()
  })
})
