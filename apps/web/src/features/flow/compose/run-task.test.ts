import type { AgentPreset, Session } from '@soma-kanban/shared'
import { describe, expect, it, vi } from 'vitest'
import { MESSAGE_RUN_FAILED, MESSAGE_RUN_NO_PRESET, pickDefaultPreset, runTask, type RunTaskDeps } from './run-task'

const preset = (id: string): AgentPreset => ({ id, name: id }) as AgentPreset
const session = (status: string): Session => ({ id: 's1', taskId: 't1', presetId: 'p1', status }) as Session

function deps(overrides: Partial<RunTaskDeps> = {}) {
  const start = vi.fn(async () => session('running'))
  const value: RunTaskDeps = {
    sessions: { forTask: () => [], start },
    listPresets: async () => [preset('a'), preset('b')],
    loadDefaultPresetId: () => undefined,
    ...overrides,
  }
  return { value, start }
}

describe('runTask', () => {
  it('starts the saved default preset', async () => {
    const { value, start } = deps({ loadDefaultPresetId: () => 'b' })
    expect(await runTask('t1', value)).toEqual({ ok: true })
    expect(start).toHaveBeenCalledWith('t1', 'b')
  })

  it('falls back to the first preset when the saved default is gone', async () => {
    const { value, start } = deps({ loadDefaultPresetId: () => 'missing' })
    await runTask('t1', value)
    expect(start).toHaveBeenCalledWith('t1', 'a')
  })

  it('does not start when a live session exists', async () => {
    const { value, start } = deps({ sessions: { forTask: () => [session('running')], start: vi.fn() } })
    expect(await runTask('t1', value)).toEqual({ ok: true })
    expect(value.sessions.start).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
  })

  it('starts again when the only session has exited', async () => {
    const { value } = deps({ sessions: { forTask: () => [session('exited')], start: vi.fn(async () => session('running')) } })
    await runTask('t1', value)
    expect(value.sessions.start).toHaveBeenCalledTimes(1)
  })

  it('fails with a fixed message when no preset exists', async () => {
    const { value, start } = deps({ listPresets: async () => [] })
    expect(await runTask('t1', value)).toEqual({ ok: false, message: MESSAGE_RUN_NO_PRESET })
    expect(start).not.toHaveBeenCalled()
  })

  it('fails with a fixed message when start fails', async () => {
    const { value } = deps({ sessions: { forTask: () => [], start: async () => undefined } })
    expect(await runTask('t1', value)).toEqual({ ok: false, message: MESSAGE_RUN_FAILED })
  })

  it('fails with a fixed message when listing presets throws', async () => {
    const { value } = deps({ listPresets: async () => { throw new Error('/abs/path boom') } })
    expect(await runTask('t1', value)).toEqual({ ok: false, message: MESSAGE_RUN_FAILED })
  })
})

describe('pickDefaultPreset', () => {
  it('returns undefined for an empty list', () => {
    expect(pickDefaultPreset([], 'a')).toBeUndefined()
  })
})
