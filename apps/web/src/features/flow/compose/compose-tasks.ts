import type { Task } from '@soma-kanban/shared'

/** Compose のタスク案は「まだ走らせていない todo」だけ。実行済みの子タスク（orchestration）は出さない */
export function selectProposals(tasks: Task[], projectId: string | null): Task[] {
  return tasks
    .filter((task) => task.column === 'todo' && task.parentId === undefined && (projectId === null || task.projectId === projectId))
    .sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt))
}
