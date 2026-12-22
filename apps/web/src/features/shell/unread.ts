import type { Task } from '@soma-kanban/shared'
import type { NotificationItem } from '../../lib/stores'

export function unreadByProject(
  notifications: readonly Pick<NotificationItem, 'taskId' | 'isRead'>[],
  tasks: readonly Task[],
): Map<string, number> {
  const projectOf = new Map(tasks.map((task) => [task.id, task.projectId]))
  const counts = new Map<string, number>()
  for (const { taskId, isRead } of notifications) {
    const projectId = taskId === undefined ? undefined : projectOf.get(taskId)
    if (isRead || projectId === undefined) continue
    counts.set(projectId, (counts.get(projectId) ?? 0) + 1)
  }
  return counts
}
