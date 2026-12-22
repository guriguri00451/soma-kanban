import type { Task } from '@soma-kanban/shared'
import { describe, expect, it } from 'vitest'
import { selectProposals } from './compose-tasks'

function task(partial: Partial<Task> & Pick<Task, 'id'>): Task {
  return {
    projectId: 'p1',
    title: partial.id,
    description: '',
    column: 'todo',
    order: 0,
    manualOverride: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  }
}

describe('selectProposals', () => {
  it('returns only todo tasks', () => {
    const result = selectProposals([task({ id: 'a' }), task({ id: 'b', column: 'in_progress' })], null)
    expect(result.map((t) => t.id)).toEqual(['a'])
  })

  it('filters by project when a project is given', () => {
    const result = selectProposals([task({ id: 'a' }), task({ id: 'b', projectId: 'p2' })], 'p2')
    expect(result.map((t) => t.id)).toEqual(['b'])
  })

  it('excludes orchestration children', () => {
    expect(selectProposals([task({ id: 'a', parentId: 'x' })], null)).toEqual([])
  })

  it('sorts by order, then by creation time', () => {
    const result = selectProposals(
      [task({ id: 'late', order: 1 }), task({ id: 'new', createdAt: '2026-02-01T00:00:00.000Z' }), task({ id: 'old' })],
      null,
    )
    expect(result.map((t) => t.id)).toEqual(['old', 'new', 'late'])
  })

  it('returns an empty list for no tasks', () => {
    expect(selectProposals([], null)).toEqual([])
  })
})
