import type { ApiClient } from '../../lib/api/client'
import type { WsClient } from '../../lib/api/ws'
import type { Stores } from '../../lib/stores'

/** 中と右に差し込む部品へ最初から全部渡し、後続の作業で App.svelte を触らずに済むようにする */
export interface PaneServices {
  stores: Stores
  api: ApiClient
  ws: WsClient
}

export interface TaskListSlotProps extends PaneServices {
  /** null は「すべて」 */
  projectId: string | null
  selectedTaskId: string | null
  onSelectTask: (taskId: string | null) => void
}

export interface ChatSlotProps extends PaneServices {
  projectId: string
  onSelectTask: (taskId: string | null) => void
}

export interface TaskPaneProps extends PaneServices {
  projectId: string | null
  taskId: string | null
  onSelectTask: (taskId: string | null) => void
}
