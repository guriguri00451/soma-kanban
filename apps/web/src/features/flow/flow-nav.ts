import type { NotifyLevel } from '@soma-kanban/shared'

export const FLOW_STAGES = ['compose', 'run', 'review', 'done'] as const
export type FlowStage = (typeof FLOW_STAGES)[number]

export const FLOW_STAGE_LABELS: Record<FlowStage, string> = {
  compose: 'Compose',
  run: 'Run',
  review: 'Review',
  done: 'Done',
}

export interface FlowNavState {
  stage: FlowStage
  /** Compose は特定のタスクを持たないので null があり得る */
  taskId: string | null
  /** ボードは降格した俯瞰ビュー。段階とは独立に覚え、戻ったときに元の段階へ復帰できるようにする */
  isBoard: boolean
}

// 既存の挙動（起動直後はボード）を保つため、ハッシュが無いときはボードから始める。
// Compose 画面（F-004）が入ったらここを false にして主導線を切り替える
export const DEFAULT_IS_BOARD = true

export const initialFlowNav = (): FlowNavState => ({ stage: 'compose', taskId: null, isBoard: DEFAULT_IS_BOARD })

const BOARD_HASH = '#/board'

export function formatFlowHash(state: FlowNavState): string {
  if (state.isBoard) return BOARD_HASH
  if (state.taskId === null) return `#/${state.stage}`
  return `#/${state.stage}/${encodeURIComponent(state.taskId)}`
}

/** 解釈できないハッシュは無視して既定の状態を返す（手入力や古いリンクで画面が壊れないように） */
export function parseFlowHash(hash: string): FlowNavState {
  const fallback = initialFlowNav()
  const [, route, rawTaskId] = /^#\/([^/]*)(?:\/(.*))?$/.exec(hash) ?? []
  if (route === 'board') return { ...fallback, isBoard: true }
  if (!FLOW_STAGES.includes(route as FlowStage)) return fallback
  let taskId: string | null = null
  if (rawTaskId) {
    try {
      taskId = decodeURIComponent(rawTaskId)
    } catch {
      // 壊れたエスケープは taskId なしとして扱う
      taskId = null
    }
  }
  return { stage: route as FlowStage, taskId, isBoard: false }
}

/** 段階を切り替える。タスクは引き継ぐが、Compose はタスクを持たない段階なので外す */
export function goToStage(state: FlowNavState, stage: FlowStage): FlowNavState {
  return { stage, taskId: stage === 'compose' ? null : state.taskId, isBoard: false }
}

export function openTaskInStage(stage: FlowStage, taskId: string): FlowNavState {
  return { stage, taskId, isBoard: false }
}

export const toggleBoard = (state: FlowNavState): FlowNavState => ({ ...state, isBoard: !state.isBoard })

/** 完了通知はレビューへ、許可待ち・失敗・情報は状況を確かめて動かすので Run へ送る */
export function stageForNotification(level: NotifyLevel | undefined): FlowStage {
  return level === 'success' ? 'review' : 'run'
}

export function navigateFromNotification(taskId: string, level: NotifyLevel | undefined): FlowNavState {
  return openTaskInStage(stageForNotification(level), taskId)
}
