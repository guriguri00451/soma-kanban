import { describe, expect, it } from 'vitest'
import { aggregateSessionStatus } from './aggregate.js'
import type { Session } from './models.js'

const base = { taskId: 't', presetId: 'p', startedAt: '2026-01-01T00:00:00Z' }
const s = (status: Exclude<Session['status'], 'exited'>): Session => ({ ...base, id: status, status })
const exited = (exitCode: number): Session => ({ ...base, id: `exit${exitCode}`, status: 'exited', exitCode })

describe('aggregateSessionStatus', () => {
  it('returns none for an empty list', () => expect(aggregateSessionStatus([])).toBe('none'))
  it('prefers running over waiting', () => expect(aggregateSessionStatus([s('waiting'), s('running')])).toBe('running'))
  it('treats starting as running', () => expect(aggregateSessionStatus([s('starting')])).toBe('running'))
  it('returns waiting when only waiting remains besides exited', () =>
    expect(aggregateSessionStatus([s('waiting'), exited(1)])).toBe('waiting'))
  it('returns exited when all exited with 0', () => expect(aggregateSessionStatus([exited(0), exited(0)])).toBe('exited'))
  it('returns failed when one exited non-zero', () => expect(aggregateSessionStatus([exited(0), exited(1)])).toBe('failed'))
  it('returns failed for orphaned', () => expect(aggregateSessionStatus([s('orphaned')])).toBe('failed'))
})
