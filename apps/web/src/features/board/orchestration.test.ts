import type { Task } from '@soma-kanban/shared'
import { describe, expect, it } from 'vitest'
import { childrenByParent, summarizeChildren } from './orchestration'

const child = (partial: Partial<Task>): Task => ({
  id: 'c',
  projectId: 'p',
  title: 'child',
  description: '',
  column: 'in_progress',
  order: 0,
  manualOverride: false,
  parentId: 'parent',
  createdAt: '',
  updatedAt: '',
  ...partial,
})

describe('summarizeChildren', () => {
  it('returns zeros for a parent without children', () => {
    expect(summarizeChildren([])).toEqual({ total: 0, running: 0, needsAttention: 0, blocked: 0 })
  })

  it('counts blocked children even when they sit in the review column', () => {
    const summary = summarizeChildren([child({ orchestrationState: 'blocked', column: 'review' })])
    expect(summary).toMatchObject({ blocked: 1, needsAttention: 0 })
  })

  it('counts review-column children as needing attention', () => {
    expect(summarizeChildren([child({ column: 'review', orchestrationState: 'running' })]).needsAttention).toBe(1)
  })

  it('counts running and rework children as in progress', () => {
    const summary = summarizeChildren([child({ orchestrationState: 'running' }), child({ orchestrationState: 'rework' })])
    expect(summary.running).toBe(2)
  })

  it('does not count merged or pending children in any bucket', () => {
    const summary = summarizeChildren([child({ orchestrationState: 'merged', column: 'done' }), child({ orchestrationState: 'pending' })])
    expect(summary).toEqual({ total: 2, running: 0, needsAttention: 0, blocked: 0 })
  })
})

describe('childrenByParent', () => {
  it('groups children by parentId and ignores tasks without a parent', () => {
    const grouped = childrenByParent([child({ id: 'a' }), child({ id: 'b', parentId: 'other' }), child({ id: 'c', parentId: undefined })])
    expect([...grouped.keys()]).toEqual(['parent', 'other'])
  })
})
