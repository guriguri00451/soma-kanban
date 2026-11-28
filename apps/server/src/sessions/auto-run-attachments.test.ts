import { describe, expect, it } from 'vitest'
import type { ServerMessage, Session, Task } from '@soma-kanban/shared'
import type { AttachmentPromptResult } from '../attachments/delivery.js'
import { TaskAutoRunner } from './auto-run.js'

const task = { id: 't1', title: 'fix', description: 'desc', column: 'in_progress' } as Task
const session = { id: 's1', taskId: 't1', presetId: 'p1', status: 'running' } as Session

function setup(result: AttachmentPromptResult | undefined, startedTask: Task = task) {
  const written: string[] = []
  const notices: ServerMessage[] = []
  const buildCalls: unknown[][] = []
  const runner = new TaskAutoRunner({
    store: {
      tasks: { get: () => startedTask },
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
    attachmentPrompts: result ? { build: async (...args: unknown[]) => { buildCalls.push(args); return result } } : undefined,
  })
  return { runner, written, notices, buildCalls }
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

describe('auto run prompt length', () => {
  it('keeps the whole input within MAX_PROMPT_CHARS by trimming the instruction, not the image paths', async () => {
    const imagePrompt = `Reference images: "/w/${'a'.repeat(200)}.png"`
    const { runner, written } = setup({ status: 'ready', prompt: imagePrompt, count: 1 })
    task.description = 'x'.repeat(10_000)
    try {
      await start(runner)
    } finally {
      task.description = 'desc'
    }
    const sent = written[0]!.slice(0, -1)
    expect(Array.from(sent).length).toBeLessThanOrEqual(4000)
    expect(sent.endsWith(imagePrompt)).toBe(true)
  })
})

describe('auto run for a coordinator task with attachments', () => {
  const coordinatorTask = { ...task, id: 't1', role: 'coordinator' } as Task
  const imageResult: AttachmentPromptResult = { status: 'ready', prompt: 'Reference images: "/w/a.png"', count: 1 }

  it('sends the coordinator prompt and does not append image paths', async () => {
    const { runner, written } = setup(imageResult, coordinatorTask)
    await runner.maybeStart(coordinatorTask, 'todo')
    expect(written).toHaveLength(1)
    expect(written[0]).toContain('/api/tasks/t1/children')
    expect(written[0]).not.toContain('Reference images')
  })

  it('does not even build the attachment prompt for a coordinator', async () => {
    const { runner, buildCalls } = setup(imageResult, coordinatorTask)
    await runner.maybeStart(coordinatorTask, 'todo')
    expect(buildCalls).toEqual([])
  })
})
