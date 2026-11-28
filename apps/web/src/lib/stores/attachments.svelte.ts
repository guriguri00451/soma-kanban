import type { TaskAttachment } from '@soma-kanban/shared'
import type { ApiClient, ApiError } from '../api/client'
import { toApiError } from './errors'

export type AttachmentResult<T = void> = { ok: true; value: T } | { ok: false; message: string }

const MAX_CONCURRENT_LOADS = 4

export class AttachmentsStore {
  /** 読み込み済みのタスクだけがキーを持つ。キーの有無で「未取得」と「0 枚」を区別する */
  byTask = $state<Record<string, TaskAttachment[]>>({})
  lastError = $state<ApiError | null>(null)

  readonly #api: ApiClient
  readonly #requested = new Set<string>()
  readonly #queue: string[] = []
  #runningLoads = 0

  constructor(api: ApiClient) {
    this.#api = api
  }

  forTask(taskId: string): TaskAttachment[] {
    return this.byTask[taskId] ?? []
  }

  count(taskId: string): number {
    return this.forTask(taskId).length
  }

  /**
   * カードのバッジ用。取得済み・待ち中のタスクは再取得しない（失敗しても再試行で連打しない）。
   * タスクが多くても一覧 API を一斉に撃たないよう、同時に走らせる数を絞る
   */
  ensureLoaded(taskId: string): void {
    if (this.#requested.has(taskId)) return
    this.#requested.add(taskId)
    this.#queue.push(taskId)
    this.#drain()
  }

  #drain(): void {
    while (this.#runningLoads < MAX_CONCURRENT_LOADS && this.#queue.length > 0) {
      const taskId = this.#queue.shift()!
      this.#runningLoads++
      void this.load(taskId).finally(() => {
        this.#runningLoads--
        this.#drain()
      })
    }
  }

  async load(taskId: string): Promise<void> {
    this.#requested.add(taskId)
    try {
      // await の結果を先に受ける。`{ ...this.byTask, [id]: await ... }` だと展開が await より前に
      // 評価され、並行する他タスクの取得結果を古いスナップショットで上書きして消してしまう
      const loaded = await this.#api.listAttachments(taskId)
      this.byTask = { ...this.byTask, [taskId]: loaded }
    } catch (error) {
      this.lastError = toApiError(error)
    }
  }

  async upload(taskId: string, file: File): Promise<AttachmentResult<TaskAttachment>> {
    try {
      const attachment = await this.#api.uploadAttachment(taskId, file, file.name)
      this.byTask = { ...this.byTask, [taskId]: [...this.forTask(taskId), attachment] }
      return { ok: true, value: attachment }
    } catch (error) {
      return { ok: false, message: toApiError(error).message }
    }
  }

  /** タスク作成後の一括アップロード。1 枚の失敗で残りを止めず、失敗は lastError にまとめて残す */
  async uploadMany(taskId: string, files: readonly File[]): Promise<void> {
    const failures: string[] = []
    for (const file of files) {
      const result = await this.upload(taskId, file)
      if (!result.ok) failures.push(`「${file.name}」: ${result.message}`)
    }
    if (failures.length > 0) {
      this.lastError = toApiError(new Error(`タスクは作成しましたが、${failures.length} 枚の画像を添付できませんでした（${failures.join(' / ')}）。タスクの編集から追加してください`))
    }
  }

  async remove(taskId: string, attachmentId: string): Promise<AttachmentResult> {
    try {
      await this.#api.deleteAttachment(taskId, attachmentId)
      this.byTask = { ...this.byTask, [taskId]: this.forTask(taskId).filter((item) => item.id !== attachmentId) }
      return { ok: true, value: undefined }
    } catch (error) {
      return { ok: false, message: toApiError(error).message }
    }
  }
}
