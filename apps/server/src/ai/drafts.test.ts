import { describe, expect, it } from 'vitest'
import { MAX_DRAFT_CHILDREN } from '@soma-kanban/shared'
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

  it('keeps a parent with children and strips extra keys at both levels', () => {
    const raw = block(JSON.stringify({ drafts: [{
      title: '親', description: 'p', evil: 1,
      children: [{ title: '子', description: 'c', role: 'worker', evil: 2 }, { title: '調査', description: '', role: 'investigator' }],
    }] }))
    expect(parseChatReply(raw).drafts).toEqual([{
      title: '親', description: 'p',
      children: [{ title: '子', description: 'c', role: 'worker' }, { title: '調査', description: '', role: 'investigator' }],
    }])
  })

  it('drops a parent whose child has an unknown role', () => {
    const raw = block(JSON.stringify({ drafts: [{ title: '親', description: '', children: [{ title: '子', description: '', role: 'boss' }] }] }))
    expect(parseChatReply(raw).drafts).toEqual([])
  })

  it('drops a parent with nested grandchildren', () => {
    const child = { title: '子', description: '', role: 'worker', children: [{ title: '孫', description: '', role: 'worker' }] }
    const raw = block(JSON.stringify({ drafts: [{ title: '親', description: '', children: [child] }] }))
    expect(parseChatReply(raw).drafts).toEqual([])
  })

  it('drops a parent with an empty children array', () => {
    const raw = block(JSON.stringify({ drafts: [{ title: '親', description: '', children: [] }] }))
    expect(parseChatReply(raw).drafts).toEqual([])
  })

  it('drops a parent with more children than the limit', () => {
    const children = Array.from({ length: MAX_DRAFT_CHILDREN + 1 }, (_, i) => ({ title: `c${i}`, description: '', role: 'worker' }))
    const raw = block(JSON.stringify({ drafts: [{ title: '親', description: '', children }] }))
    expect(parseChatReply(raw).drafts).toEqual([])
  })
})
