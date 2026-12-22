import type { Session, Task } from '@soma-kanban/shared'
import { describe, expect, it } from 'vitest'
import { taskStatus } from './task-status'

const task = (column: Task['column']): Pick<Task, 'column'> => ({ column })
const sessions = (...statuses: Session['status'][]) => statuses.map((status) => ({ status }))

describe('taskStatus', () => {
  it.each([
    ['todo', 'todo'],
    ['in_progress', 'running'],
    ['review', 'review'],
    ['done', 'done'],
  ] as const)('maps the %s column without sessions to %s', (column, expected) => {
    expect(taskStatus(task(column), [], false)).toBe(expected)
  })

  it('keeps a done task done even with a permission prompt and a waiting session', () => {
    expect(taskStatus(task('done'), sessions('waiting'), true)).toBe('done')
  })

  it.each(['todo', 'in_progress', 'review'] as const)('is waiting in the %s column when there is a permission prompt', (column) => {
    expect(taskStatus(task(column), sessions('waiting'), true)).toBe('waiting')
  })

  it('stays in review when the waiting session is not asking for permission', () => {
    expect(taskStatus(task('review'), sessions('waiting'), false)).toBe('review')
  })

  it.each(['todo', 'in_progress'] as const)('is waiting in the %s column with a waiting session', (column) => {
    expect(taskStatus(task(column), sessions('waiting'), false)).toBe('waiting')
  })

  it('is waiting when any one of several sessions is waiting', () => {
    expect(taskStatus(task('in_progress'), sessions('running', 'exited', 'waiting'), false)).toBe('waiting')
  })

  it('follows the column when the only session is orphaned', () => {
    expect(taskStatus(task('in_progress'), sessions('orphaned'), false)).toBe('running')
  })
})
