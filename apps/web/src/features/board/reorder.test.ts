import { describe, expect, it } from 'vitest'
import { resolveMove } from './reorder'

const item = (id: string, projectId = 'p1') => ({ id, projectId })
const dropped = (id: string) => ({ id, trigger: 'droppedIntoZone' })

describe('resolveMove', () => {
  it('returns the new index when a card is reordered inside the same column', () => {
    expect(resolveMove('todo', [item('b'), item('c'), item('a')], dropped('a'))).toEqual({ taskId: 'a', column: 'todo', order: 2 })
  })

  it('returns the destination column and index when a card moves to another column', () => {
    expect(resolveMove('review', [item('x'), item('a'), item('y')], dropped('a'))).toEqual({ taskId: 'a', column: 'review', order: 1 })
  })

  it('returns order 0 when a card is dropped into an empty column', () => {
    expect(resolveMove('done', [item('a')], dropped('a'))).toEqual({ taskId: 'a', column: 'done', order: 0 })
  })

  it('returns order 0 when a card is dropped at the top', () => {
    expect(resolveMove('todo', [item('a'), item('b'), item('c')], dropped('a'))?.order).toBe(0)
  })

  it('returns the last index when a card is dropped at the bottom', () => {
    expect(resolveMove('todo', [item('b'), item('c'), item('a')], dropped('a'))?.order).toBe(2)
  })

  it('counts only cards of the same project so the all-projects view matches the server order', () => {
    const items = [item('o1', 'other'), item('s1'), item('o2', 'other'), item('moved'), item('s2')]
    expect(resolveMove('todo', items, dropped('moved'))?.order).toBe(1)
  })

  it('returns undefined for triggers that are not a drop into the zone', () => {
    expect(resolveMove('todo', [item('a')], { id: 'a', trigger: 'droppedIntoAnother' })).toBeUndefined()
  })

  it('returns undefined when the dragged card is not in the list', () => {
    expect(resolveMove('todo', [item('b')], dropped('a'))).toBeUndefined()
  })

  it('keeps a review card in review when it is only reordered inside the In Progress zone', () => {
    const items = [
      { id: 'p1', projectId: 'p1', column: 'in_progress' as const },
      { id: 'r1', projectId: 'p1', column: 'review' as const },
      { id: 'r2', projectId: 'p1', column: 'review' as const },
    ]
    expect(resolveMove('in_progress', items, dropped('r2'))).toEqual({ taskId: 'r2', column: 'review', order: 1 })
  })

  it('moves a card from another column into in_progress counting only in_progress cards before it', () => {
    const items = [
      { id: 'r1', projectId: 'p1', column: 'review' as const },
      { id: 'p1', projectId: 'p1', column: 'in_progress' as const },
      { id: 'moved', projectId: 'p1', column: 'todo' as const },
    ]
    expect(resolveMove('in_progress', items, dropped('moved'))).toEqual({ taskId: 'moved', column: 'in_progress', order: 1 })
  })
})
