import type { TaskAttachment } from '@soma-kanban/shared'
import type { ApiClient, ApiError } from '../api/client'
import { toApiError } from './errors'

export type AttachmentResult<T = void> = { ok: true; value: T } | { ok: false; message: string }

/** タスク作成前の添付。赤ペンで置き換えても元画像を持っておき、「元に戻す」と作成後のアップロードに使う */
export interface PendingAttachment {
  original: File
  edited?: File
}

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
  async uploadMany(taskId: string, pendings: readonly PendingAttachment[]): Promise<void> {
    const failures: string[] = []
    for (const { original, edited } of pendings) {
      const uploaded = await this.upload(taskId, original)
      if (!uploaded.ok) {
        failures.push(`「${original.name}」: ${uploaded.message}`)
        continue
      }
      if (!edited) continue
      const replaced = await this.replaceImage(taskId, uploaded.value.id, edited)
      if (!replaced.ok) failures.push(`「${original.name}」の赤ペン編集: ${replaced.message}`)
    }
    if (failures.length > 0) {
      this.lastError = toApiError(new Error(`タスクは作成しましたが、${failures.length} 枚の画像を添付できませんでした（${failures.join(' / ')}）。タスクの編集から追加してください`))
    }
  }

  async replaceImage(taskId: string, attachmentId: string, image: Blob): Promise<AttachmentResult<TaskAttachment>> {
    try {
      return { ok: true, value: this.#put(await this.#api.replaceAttachmentImage(taskId, attachmentId, image)) }
    } catch (error) {
      return { ok: false, message: toApiError(error).message }
    }
  }

  async revertImage(taskId: string, attachmentId: string): Promise<AttachmentResult<TaskAttachment>> {
    try {
      return { ok: true, value: this.#put(await this.#api.revertAttachmentImage(taskId, attachmentId)) }
    } catch (error) {
      return { ok: false, message: toApiError(error).message }
    }
  }

  #put(attachment: TaskAttachment): TaskAttachment {
    const list = this.forTask(attachment.taskId).map((item) => (item.id === attachment.id ? attachment : item))
    this.byTask = { ...this.byTask, [attachment.taskId]: list }
    return attachment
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
