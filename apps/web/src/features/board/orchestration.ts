import type { OrchestrationState, Task, TaskRole } from '@soma-kanban/shared'

export interface StateView {
  /** 色が見えなくても区別できるよう、形（記号）と文字を必ず持たせる */
  glyph: string
  label: string
}

export const ORCHESTRATION_STATE_VIEWS: Record<OrchestrationState, StateView> = {
  pending: { glyph: '○', label: '待機' },
  running: { glyph: '●', label: '作業中' },
  blocked: { glyph: '■', label: 'blocked' },
  rework: { glyph: '↻', label: 'やり直し' },
  merged: { glyph: '✓', label: 'マージ済み' },
  failed: { glyph: '✕', label: '失敗' },
}

export const ROLE_LABELS: Record<TaskRole, string> = {
  coordinator: '親',
  worker: '実装',
  investigator: '調査',
}

export interface ChildrenSummary {
  total: number
  /** 作業中・やり直し中 */
  running: number
  /** 人間の判断待ち（Review 列）。blocked は別枠で数えるので含めない */
  needsAttention: number
  blocked: number
}

/**
 * 親カードの集計。1 件の子は最大 1 つの枠にしか入れない（blocked > Review 待ち > 作業中の優先）。
 * 合計がずれると「何が要対応か」が読み取れなくなるため
 */
export function summarizeChildren(children: readonly Task[]): ChildrenSummary {
  const summary: ChildrenSummary = { total: children.length, running: 0, needsAttention: 0, blocked: 0 }
  for (const child of children) {
    if (child.orchestrationState === 'blocked') summary.blocked++
    else if (child.column === 'review') summary.needsAttention++
    else if (child.orchestrationState === 'running' || child.orchestrationState === 'rework') summary.running++
  }
  return summary
}

export function childrenByParent(tasks: readonly Task[]): Map<string, Task[]> {
  const grouped = new Map<string, Task[]>()
  for (const task of tasks) {
    if (task.parentId === undefined) continue
    const siblings = grouped.get(task.parentId)
    if (siblings) siblings.push(task)
    else grouped.set(task.parentId, [task])
  }
  return grouped
}

export const isParentTask = (task: Task): boolean => task.role === 'coordinator'
