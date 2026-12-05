import type { Task } from '@soma-kanban/shared'
import { TASK_STATUSES, type TaskStatus } from './task-status'

export interface TaskRow {
  task: Task
  status: TaskStatus
  /** 0 は親（または単独のタスク） */
  depth: number
}

export interface TaskGroup {
  status: TaskStatus
  rows: TaskRow[]
}

const byOrder = (a: Task, b: Task) => a.order - b.order || a.createdAt.localeCompare(b.createdAt)
const urgency = (status: TaskStatus) => TASK_STATUSES.indexOf(status)

/**
 * 子は親の下にまとめる。グループは家族の中でいちばん急ぐ状態で決める
 * （親の状態で決めると、子の許可待ちが畳んだ「完了」などに隠れるため）。
 * 親が一覧に無い子は単独のタスクとして扱う。空のグループは返さない。
 */
export function groupTasks(tasks: readonly Task[], statusOf: (task: Task) => TaskStatus): TaskGroup[] {
  const ids = new Set(tasks.map((task) => task.id))
  const sorted = [...tasks].sort(byOrder)
  const isRoot = (task: Task) => task.parentId === undefined || !ids.has(task.parentId)
  const familyOf = (task: Task, depth: number): TaskRow[] => [
    { task, status: statusOf(task), depth },
    ...sorted.filter((child) => child.parentId === task.id).flatMap((child) => familyOf(child, depth + 1)),
  ]
  const families = sorted.filter(isRoot).map((root) => familyOf(root, 0))
  const groupOf = (family: TaskRow[]) => TASK_STATUSES[Math.min(...family.map((row) => urgency(row.status)))]!

  return TASK_STATUSES.map((status) => ({
    status,
    rows: families.filter((family) => groupOf(family) === status).flat(),
  })).filter((group) => group.rows.length > 0)
}
