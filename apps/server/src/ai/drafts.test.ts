import { describe, expect, it } from 'vitest'
import { parseChatReply } from './drafts.js'

const block = (json: string) => '```json\n' + json + '\n```'

describe('parseChatReply', () => {
  it('extracts drafts from the last json block and removes it from the reply', () => {
    const raw = `分けてみたよ\n${block('{"drafts":[{"title":"A","description":"a"}]}')}`
    expect(parseChatReply(raw)).toEqual({ reply: '分けてみたよ', drafts: [{ title: 'A', description: 'a' }] })
  })

  it('uses the last block when several exist', () => {
    const raw = `${block('{"drafts":[{"title":"old","description":""}]}')}\n${block('{"drafts":[{"title":"new","description":""}]}')}`
    expect(parseChatReply(raw).drafts.map((d) => d.title)).toEqual(['new'])
  })

  it('reads trailing bare JSON', () => {
    const raw = 'どうぞ\n{"drafts":[{"title":"A","description":""}]}'
    expect(parseChatReply(raw)).toEqual({ reply: 'どうぞ', drafts: [{ title: 'A', description: '' }] })
  })

  it('returns the whole text and no drafts when JSON is broken', () => {
    const raw = `本文\n${block('{"drafts":[')}`
    expect(parseChatReply(raw)).toEqual({ reply: raw, drafts: [] })
  })

  it('drops invalid drafts and strips extra keys', () => {
    const raw = block(JSON.stringify({ drafts: [
      { title: '', description: '' },
      { title: 'x'.repeat(201), description: '' },
      { title: 'ok', description: 'd', evil: 1 },
      'str',
    ] }))
    expect(parseChatReply(raw).drafts).toEqual([{ title: 'ok', description: 'd' }])
  })

  it('keeps at most 10 drafts', () => {
    const drafts = Array.from({ length: 15 }, (_, i) => ({ title: `t${i}`, description: '' }))
    expect(parseChatReply(block(JSON.stringify({ drafts }))).drafts).toHaveLength(10)
  })

  it('returns the text as reply when there is no JSON', () => {
    expect(parseChatReply('質問です')).toEqual({ reply: '質問です', drafts: [] })
  })
})
