import { describe, expect, it } from 'vitest'
import { formatTokens, usageTotal } from './usage'

describe('usage', () => {
  it.each([
    [0, '0'],
    [999, '999'],
    [1000, '1.0k'],
    [18_400, '18.4k'],
    [999_999, '1.0M'],
  ])('formats %i tokens as %s', (count, expected) => {
    expect(formatTokens(count)).toBe(expected)
  })

  it('sums input, output and both cache counts', () => {
    expect(usageTotal({ inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheCreationTokens: 4 })).toBe(10)
  })
})
