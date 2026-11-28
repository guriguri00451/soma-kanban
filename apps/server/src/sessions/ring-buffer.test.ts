import { describe, expect, it } from 'vitest'
import { RingBuffer, skipPartialLeadingLine } from './ring-buffer.js'

describe('RingBuffer.toReplayString', () => {
  it('returns everything while nothing has been dropped', () => {
    const ring = new RingBuffer(1024)
    ring.append('\u001b[2Kpartial\nnext\n')

    expect(ring.toReplayString()).toBe('\u001b[2Kpartial\nnext\n')
  })

  it('starts at a line boundary once the head has been dropped', () => {
    const ring = new RingBuffer(20)
    ring.append('0123456789\u001b[31mred\u001b[0m\nkept line\n')

    expect(ring.toReplayString()).toBe('kept line\n')
  })

  it('returns an empty string when the retained tail has no line break', () => {
    const ring = new RingBuffer(5)
    ring.append('abcdefghij')

    expect(ring.toReplayString()).toBe('')
  })
})

describe('skipPartialLeadingLine', () => {
  it('keeps text after the first newline only', () => {
    expect(skipPartialLeadingLine('cut\nwhole\n')).toBe('whole\n')
  })
})
