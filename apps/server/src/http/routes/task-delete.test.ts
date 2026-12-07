import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_PATHS } from '@soma-kanban/shared'
import { SessionStopError } from '../../sessions/index.js'
import { DELETE_ERROR_MESSAGES } from './tasks.js'
import { LONG_RUNNING_SCRIPT, createHarness, initRepo, nodePreset, useIsolatedGit, type Harness } from './test-harness.js'

/** 停止の合図を受けてから worktree に未追跡ファイルを書く */
const WRITES_ON_STOP_SCRIPT =
  "process.on('SIGHUP', () => { require('fs').writeFileSync('late.txt', 'x'); process.exit(0) }); console.log('ready'); setInterval(() => {}, 1000)"

beforeAll(useIsolatedGit)

let h: Harness
beforeEach(() => { h = createHarness() })
afterEach(async () => { await h.close(); vi.restoreAllMocks() })

async function addRunningTask(script = LONG_RUNNING_SCRIPT) {
  const repo = initRepo(path.join(h.root, 'proj'))
  const project = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project
  const task = (await h.call('POST', API_PATHS.tasks, { body: { projectId: project.id, title: 'task', createWorktree: true } }))
    .body.task as { id: string; worktreePath: string }
  const preset = h.services.store.presets.create(nodePreset(script))
  const session = h.services.sessions.start({ taskId: task.id, presetId: preset.id })
  await waitForOutput(session.id, 'ready')
  return { task, preset, sessionId: session.id }
}

function waitForOutput(sessionId: string, expected: string): Promise<void> {
  return new Promise((resolve) => {
    let output = ''
    const check = (data: string) => {
      output += data
      if (output.includes(expected)) resolve()
    }
    const { replay } = h.services.sessions.subscribe(sessionId, (event) => { if (event.type === 'data') check(event.data) })
    check(replay)
  })
}

const sessionStatus = (sessionId: string) => h.services.store.sessions.get(sessionId)?.status
const deleteTask = (taskId: string) => h.call('DELETE', API_PATHS.task(taskId))

function expectKept(task: { id: string; worktreePath: string }): void {
  expect(h.services.store.tasks.get(task.id)).toBeDefined()
  expect(fs.existsSync(task.worktreePath)).toBe(true)
}

describe('DELETE /api/tasks/:id with a running session', () => {
  it('stops the session before removing the worktree', async () => {
    const { task, sessionId } = await addRunningTask()
    const remove = h.services.worktrees.remove.bind(h.services.worktrees)
    const statusesAtRemove: Array<string | undefined> = []
    vi.spyOn(h.services.worktrees, 'remove').mockImplementation((input) => {
      statusesAtRemove.push(sessionStatus(sessionId))
      return remove(input)
    })

    expect((await deleteTask(task.id)).status).toBe(204)

    expect(statusesAtRemove).toEqual(['exited'])
    expect(fs.existsSync(task.worktreePath)).toBe(false)
  })

  it('refuses without stopping anything when the worktree has uncommitted changes', async () => {
    const { task, sessionId } = await addRunningTask()
    fs.writeFileSync(path.join(task.worktreePath, 'wip.txt'), 'wip')
    const stop = vi.spyOn(h.services.sessions, 'stopTaskSessions')

    const res = await deleteTask(task.id)

    expect([res.status, res.body.error.message]).toEqual([422, DELETE_ERROR_MESSAGES.uncommitted])
    expect(stop).not.toHaveBeenCalled()
    expect(sessionStatus(sessionId)).not.toBe('exited')
    expectKept(task)
  })

  it('treats untracked files as uncommitted even when git is configured to hide them', async () => {
    const { task } = await addRunningTask()
    fs.appendFileSync(path.join(h.root, 'proj', '.git', 'config'), '[status]\n\tshowUntrackedFiles = no\n')
    fs.writeFileSync(path.join(task.worktreePath, 'wip.txt'), 'wip')

    expect((await deleteTask(task.id)).status).toBe(422)
    expectKept(task)
  })

  it('keeps the worktree and task when the agent writes a file while stopping', async () => {
    const { task, sessionId } = await addRunningTask(WRITES_ON_STOP_SCRIPT)

    const res = await deleteTask(task.id)

    expect([res.status, res.body.error.message]).toEqual([422, DELETE_ERROR_MESSAGES.uncommitted_after_stop])
    expect(sessionStatus(sessionId)).toBe('exited')
    expect(fs.existsSync(path.join(task.worktreePath, 'late.txt'))).toBe(true)
    expectKept(task)
  })

  it('keeps the worktree and task when the session cannot be stopped', async () => {
    const { task } = await addRunningTask()
    vi.spyOn(h.services.sessions, 'stopTaskSessions').mockRejectedValue(new SessionStopError('timeout'))
    const remove = vi.spyOn(h.services.worktrees, 'remove')

    const res = await deleteTask(task.id)

    expect([res.status, res.body.error.message]).toEqual([409, DELETE_ERROR_MESSAGES.stop_failed])
    expect(remove).not.toHaveBeenCalled()
    expectKept(task)
  })

  it('rejects new sessions and a second delete while deleting, and allows them after a failure', async () => {
    const { task, preset } = await addRunningTask()
    const during: number[] = []
    vi.spyOn(h.services.sessions, 'stopTaskSessions').mockImplementationOnce(async () => {
      during.push((await h.call('POST', API_PATHS.sessions, { body: { taskId: task.id, presetId: preset.id } })).status)
      during.push((await deleteTask(task.id)).status)
      throw new SessionStopError('timeout')
    })

    await deleteTask(task.id)
    const after = await h.call('POST', API_PATHS.sessions, { body: { taskId: task.id, presetId: preset.id } })

    expect(during).toEqual([400, 409])
    expect(after.status).toBe(201)
  })
})
