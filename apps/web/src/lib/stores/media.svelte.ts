import type { Media, ServerMessage } from '@soma-kanban/shared'
import type { ApiClient, ApiError } from '../api/client'
import { toApiError } from './errors'

export class MediaStore {
  items = $state<Media[]>([])
  lastError = $state<ApiError | null>(null)

  readonly #api: ApiClient

  constructor(api: ApiClient) {
    this.#api = api
  }

  forTask(taskId: string): Media[] {
    return this.items.filter((media) => media.taskId === taskId)
  }

  /** そのタスクの分だけ入れ替える。他タスクの読み込み済みデータは残す */
  async load(taskId: string): Promise<void> {
    try {
      const loaded = await this.#api.listMedia(taskId)
      this.items = [...this.items.filter((media) => media.taskId !== taskId), ...loaded]
      this.lastError = null
    } catch (error) {
      this.lastError = toApiError(error)
    }
  }

  handleMessage(message: ServerMessage): void {
    if (message.type !== 'media:added') return
    // load と WS 通知が競合しても二重に並ばないようにする
    if (this.items.some((media) => media.id === message.media.id)) return
    this.items = [...this.items, message.media]
  }
}
