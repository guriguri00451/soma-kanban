import { describe, expect, it } from 'vitest'
import { splitByLength } from './chunk.js'
import { isWellFormed } from './test-harness.js'

describe('splitByLength', () => {
  it('returns short text as a single chunk', () => {
    expect(splitByLength('abc', 10)).toEqual(['abc'])
  })

  it('returns one empty chunk for an empty string', () => {
    expect(splitByLength('', 10)).toEqual([''])
  })

  it('never cuts between the halves of a surrogate pair', () => {
    const text = '🎉'.repeat(10)

    const chunks = splitByLength(text, 5)

    expect(chunks.every((chunk) => isWellFormed(chunk))).toBe(true)
    expect(chunks.join('')).toBe(text)
  })

  it('splits exactly at the limit for plain text', () => {
    expect(splitByLength('abcdefg', 3)).toEqual(['abc', 'def', 'g'])
  })
})
