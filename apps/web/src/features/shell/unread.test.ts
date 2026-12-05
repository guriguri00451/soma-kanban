import type { Task } from '@soma-kanban/shared'
import { describe, expect, it } from 'vitest'
import { unreadByProject } from './unread'

describe('unreadByProject', () => {
  const tasks = [{ id: 't-1', projectId: 'p-1' }] as Task[]

  it('未読の通知をタスクのプロジェクトごとに数える', () => {
    const items = [
      { taskId: 't-1', isRead: false },
      { taskId: 't-1', isRead: false },
      { taskId: 't-1', isRead: true },
      { taskId: 't-unknown', isRead: false },
      { isRead: false },
    ]
    expect(unreadByProject(items, tasks)).toEqual(new Map([['p-1', 2]]))
  })
})
