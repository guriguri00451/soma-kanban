import { describe, expect, it } from 'vitest'
import type { OrchestrationSettings, Session, Task } from '@soma-kanban/shared'
import { TaskAutoRunner } from './auto-run.js'

const task = { id: 't1', title: 'plan', description: '', column: 'in_progress', role: 'coordinator' } as Task
const session = { id: 's1', taskId: 't1', presetId: 'p1', status: 'running' } as Session

function setup(settings: OrchestrationSettings, command: string) {
  const starts: Array<Record<string, unknown>> = []
  const written: string[] = []
  const runner = new TaskAutoRunner({
    store: {
      tasks: { get: () => task },
      sessions: { list: () => [] },
      presets: { get: (id: string) => ({ id, command }), list: () => [{ id: 'p1', command }] },
    } as never,
    sessions: {
      start: (input: Record<string, unknown>) => { starts.push(input); return session },
      stop: async () => session,
      write: (_id: string, data: string) => { written.push(data) },
      subscribe: () => ({ replay: 'ready', unsubscribe: () => {} }),
    } as never,
    publish: () => {},
    launchTiming: { quietMs: 5, timeoutMs: 1000 },
    orchestrationSettings: { get: async () => settings },
  })
  return { runner, starts, written }
}

describe('auto run for a coordinator with a model', () => {
  it('passes the coordinator model to the session start', async () => {
    const { runner, starts } = setup({ presets: { coordinator: 'p1' }, models: { coordinator: 'sonnet' } }, 'claude')
    await runner.maybeStart(task, 'todo')
    expect(starts).toEqual([{ taskId: 't1', presetId: 'p1', model: 'sonnet' }])
  })

  it('starts without model when none is configured', async () => {
    const { runner, starts } = setup({ presets: { coordinator: 'p1' } }, 'claude')
    await runner.maybeStart(task, 'todo')
    expect(starts).toEqual([{ taskId: 't1', presetId: 'p1' }])
  })

  it('mentions the child model in the prompt only for claude presets', async () => {
    const settings = { presets: { coordinator: 'p1', worker: 'p1' }, models: { worker: 'opus' } }
    const claude = setup(settings, 'claude')
    await claude.runner.maybeStart(task, 'todo')
    const codex = setup(settings, 'codex')
    await codex.runner.maybeStart(task, 'todo')
    expect(claude.written[0]).toContain('モデル opus 固定')
    expect(codex.written[0]).not.toContain('モデル opus 固定')
  })
})
