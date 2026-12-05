import type { Project, Task } from '@soma-kanban/shared'

export const PROJECT_TABS = ['tasks', 'chat'] as const
export type ProjectTab = (typeof PROJECT_TABS)[number]

export const PROJECT_TAB_LABELS: Record<ProjectTab, string> = { tasks: 'タスク一覧', chat: '相談 AI' }

export interface NavState {
  /** null は「すべて」 */
  projectId: string | null
  tab: ProjectTab
  taskId: string | null
}

// プロジェクト ID はサーバが採番するので、この語と衝突しない
const ALL_SEGMENT = 'all'

export const initialNav = (): NavState => ({ projectId: null, tab: 'tasks', taskId: null })

export function formatNavHash({ projectId, tab, taskId }: NavState): string {
  const project = projectId === null ? ALL_SEGMENT : encodeURIComponent(projectId)
  const task = taskId === null ? '' : `/t/${encodeURIComponent(taskId)}`
  return `#/p/${project}/${tab}${task}`
}

/** 解釈できないハッシュは既定の状態にする（手入力や古いリンクで画面が壊れないように） */
export function parseNavHash(hash: string): NavState {
  const match = /^#\/p\/([^/]+)\/(tasks|chat)(?:\/t\/([^/]+))?$/.exec(hash)
  if (!match) return initialNav()
  const [, project, tab, task] = match
  try {
    const projectId = decodeURIComponent(project!)
    return {
      projectId: projectId === ALL_SEGMENT ? null : projectId,
      tab: tab as ProjectTab,
      taskId: task === undefined ? null : decodeURIComponent(task),
    }
  } catch {
    // 壊れたエスケープは decodeURIComponent が例外を投げる
    return initialNav()
  }
}

// 別プロジェクトのタスクを右に残すと、中と右の対応が崩れる
export const selectProject = (state: NavState, projectId: string | null): NavState =>
  state.projectId === projectId ? state : { ...state, projectId, taskId: null }

export const selectTab = (state: NavState, tab: ProjectTab): NavState => ({ ...state, tab })

export const selectTask = (state: NavState, taskId: string | null): NavState => ({ ...state, taskId })

export const openTask = (task: Pick<Task, 'id' | 'projectId'>): NavState => ({
  projectId: task.projectId,
  tab: 'tasks',
  taskId: task.id,
})

/**
 * 削除・非表示になったプロジェクトを選んだままにしない。タスクは残す
 * （非表示のプロジェクトのタスクを通知から開いたときに、右の中身まで消さないため）
 */
export function reconcileNav(state: NavState, projects: readonly Project[]): NavState {
  if (state.projectId === null || projects.length === 0) return state
  const isSelectable = projects.some((project) => project.id === state.projectId && project.isActive)
  return isSelectable ? state : { ...state, projectId: null }
}
