import { describe, expect, it } from 'vitest'
import { appendLogLine, PROGRESS_LOG_LIMIT } from './progress-log'

describe('appendLogLine', () => {
  it('ignores an empty line', () => {
    expect(appendLogLine(['a'], '')).toEqual(['a'])
  })

  it('does not repeat the previous line', () => {
    expect(appendLogLine(['a'], 'a')).toEqual(['a'])
  })

  it('drops the oldest line beyond the limit', () => {
    const full = Array.from({ length: PROGRESS_LOG_LIMIT }, (_, index) => `line ${index}`)
    expect(appendLogLine(full, 'new')).toEqual([...full.slice(1), 'new'])
  })
})
