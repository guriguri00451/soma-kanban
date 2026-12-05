import type { Task } from '@soma-kanban/shared'
import type { PaneServices } from '../shell/pane-props'

/** 状態ごとの中身はすべてこれを受ける。後から状態を足す作業が TaskDetail の渡し方を変えずに済むようにする */
export interface TaskBodyProps extends PaneServices {
  task: Task
}
