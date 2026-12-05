import type { Session, Task } from '@soma-kanban/shared'

/** 並びは一覧のグループの順（上ほど人の対応が急ぐ） */
export const TASK_STATUSES = ['waiting', 'review', 'running', 'todo', 'done'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  waiting: '許可待ち',
  review: 'レビュー待ち',
  running: '実行中',
  todo: '未着手',
  done: '完了',
}

/**
 * sessions はそのタスクの分だけを渡す。hasPermissionPrompt は progress の `permission === true`。
 *
 * サーバの `waiting` は許可待ちに限らない入力待ち全般で、作業を終えただけでもそうなり列は review へ移る。
 * そのため review の列では、許可ダイアログと確認できたときだけ許可待ちにする。
 */
export function taskStatus(
  task: Pick<Task, 'column'>,
  sessions: readonly Pick<Session, 'status'>[],
  hasPermissionPrompt: boolean,
): TaskStatus {
  if (task.column === 'done') return 'done'
  if (hasPermissionPrompt) return 'waiting'
  if (task.column === 'review') return 'review'
  if (sessions.some((session) => session.status === 'waiting')) return 'waiting'
  return task.column === 'in_progress' ? 'running' : 'todo'
}
