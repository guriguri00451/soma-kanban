import { describe, expect, it } from 'vitest'
import type { ServerMessage, Session, Task } from '@soma-kanban/shared'
import type { AttachmentPromptResult } from '../attachments/delivery.js'
import { TaskAutoRunner } from './auto-run.js'

const task = { id: 't1', title: 'fix', description: 'desc', column: 'in_progress' } as Task
const session = { id: 's1', taskId: 't1', presetId: 'p1', status: 'running' } as Session

function setup(result: AttachmentPromptResult | undefined) {
  const written: string[] = []
  const notices: ServerMessage[] = []
  const runner = new TaskAutoRunner({
    store: {
      tasks: { get: () => task },
      sessions: { list: () => [] },
      presets: { get: () => ({ id: 'p1' }), list: () => [{ id: 'p1' }] },
    } as never,
    sessions: {
      start: () => session,
      stop: async () => session,
      write: (_id: string, data: string) => { written.push(data) },
      subscribe: () => ({ replay: 'ready', unsubscribe: () => {} }),
    } as never,
    publish: (message) => notices.push(message),
    launchTiming: { quietMs: 5, timeoutMs: 1000 },
    attachmentPrompts: result ? { build: async () => result } : undefined,
  })
  return { runner, written, notices }
}

const start = (runner: TaskAutoRunner) => runner.maybeStart(task, 'todo')

describe('auto run with attachments', () => {
  it('sends the instruction and the image paths as one input with a single Enter', async () => {
    const { runner, written } = setup({ status: 'ready', prompt: 'Reference images: "/w/a.png"', count: 1 })
    await start(runner)
    expect(written).toEqual(['fix desc Reference images: "/w/a.png"\r'])
  })

  it('sends only the instruction when the preset does not support images, without a notice', async () => {
    const { runner, written, notices } = setup({ status: 'skipped', reason: 'unsupported_preset', message: 'x' })
    await start(runner)
    expect(written).toEqual(['fix desc\r'])
    expect(notices).toEqual([])
  })

  it('sends only the instruction and notifies when the copy failed', async () => {
    const { runner, written, notices } = setup({ status: 'skipped', reason: 'copy_failed', message: 'コピーできなかった' })
    await start(runner)
    expect(written).toEqual(['fix desc\r'])
    expect(notices).toMatchObject([{ type: 'notify', body: 'コピーできなかった', level: 'warning' }])
  })

  it('behaves as before when no builder is configured', async () => {
    const { runner, written } = setup(undefined)
    await start(runner)
    expect(written).toEqual(['fix desc\r'])
  })
})
