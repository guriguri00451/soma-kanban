import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TASK_PROGRESS_MAX_LENGTH } from '@soma-kanban/shared'
import { ProgressThrottle, sanitizeProgressLine, waitingProgressLine } from './progress.js'

describe('sanitizeProgressLine', () => {
  it('removes ANSI sequences and control characters', () => {
    expect(sanitizeProgressLine('\x1b[1;32mBuilding\x1b[0m\x07 \x00module')).toBe('Building module')
  })

  it('cuts to the max length without breaking surrogate pairs', () => {
    const line = sanitizeProgressLine('😀'.repeat(TASK_PROGRESS_MAX_LENGTH + 10))
    expect(line.length).toBeLessThanOrEqual(TASK_PROGRESS_MAX_LENGTH)
    expect(line.endsWith('…')).toBe(true)
    expect(line).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/)
  })

  it('keeps a line that is exactly the max length', () => {
    const exact = 'a'.repeat(TASK_PROGRESS_MAX_LENGTH)
    expect(sanitizeProgressLine(exact)).toBe(exact)
  })

  it('returns an empty string for control characters only', () => {
    expect(sanitizeProgressLine('\x1b[2K\x1b[1G \x07')).toBe('')
  })
})

describe('waitingProgressLine', () => {
  it('picks the dialog question instead of the trailing hint', () => {
    const tail = [
      '╭──────────────────╮',
      '│ Do you want to run `npm test`? │',
      '│ ❯ 1. Yes │',
      '│   2. No │',
      '╰──────────────────╯',
      'Esc to cancel',
    ].join('\n')
    expect(waitingProgressLine(tail)).toBe('Do you want to run `npm test`?')
  })

  it('falls back to the last line when there is no question', () => {
    expect(waitingProgressLine('done\nPress enter to continue')).toBe('Press enter to continue')
  })
})

describe('ProgressThrottle', () => {
  let emitted: Array<[string, string]>
  let throttle: ProgressThrottle

  beforeEach(() => {
    vi.useFakeTimers()
    emitted = []
    throttle = new ProgressThrottle((taskId, line) => emitted.push([taskId, line]), 1000)
  })
  afterEach(() => {
    throttle.dispose()
    vi.useRealTimers()
  })

  it('emits the first line immediately', () => {
    throttle.push('t1', 'a')
    expect(emitted).toEqual([['t1', 'a']])
  })

  it('does not emit an unchanged line', () => {
    throttle.push('t1', 'a')
    vi.advanceTimersByTime(5000)
    throttle.push('t1', 'a')
    expect(emitted).toHaveLength(1)
  })

  it('sends only the latest line within one second, after the interval', () => {
    throttle.push('t1', 'a')
    throttle.push('t1', 'b')
    throttle.push('t1', 'c')
    expect(emitted).toHaveLength(1)
    vi.advanceTimersByTime(1000)
    expect(emitted).toEqual([['t1', 'a'], ['t1', 'c']])
  })

  it('does not send a pending line that reverted to the last sent one', () => {
    throttle.push('t1', 'a')
    throttle.push('t1', 'b')
    throttle.push('t1', 'a')
    vi.advanceTimersByTime(1000)
    expect(emitted).toEqual([['t1', 'a']])
  })

  it('throttles each task independently', () => {
    throttle.push('t1', 'a')
    throttle.push('t2', 'x')
    expect(emitted).toEqual([['t1', 'a'], ['t2', 'x']])
  })

  it('clear emits an empty line immediately and drops the pending line', () => {
    throttle.push('t1', 'a')
    throttle.push('t1', 'b')
    throttle.clear('t1')
    vi.advanceTimersByTime(2000)
    expect(emitted).toEqual([['t1', 'a'], ['t1', '']])
  })

  it('clear emits nothing when nothing was sent', () => {
    throttle.clear('t1')
    expect(emitted).toEqual([])
  })
})
