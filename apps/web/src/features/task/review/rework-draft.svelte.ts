import type { Stroke } from '@soma-kanban/shared'
import { ApiError, type ApiClient } from '../../../lib/api/client'
import type { Stores } from '../../../lib/stores'
import { blobToBase64 } from '../../review/export'

export const MESSAGE_REWORK_FAILED = '差し戻しを送れませんでした。未送信の内容は残っています。もう一度送ってください'
export const MESSAGE_REWORK_NO_SESSION =
  'AI のセッションを起動できなかったため、差し戻せませんでした。未送信の内容は残っています。ターミナルを確認してください'

export interface ReworkAttachment {
  key: number
  mediaId: string
  frameMs?: number
  png: Blob
  strokes: Stroke[]
}

let nextKey = 0

export class ReworkDraft {
  isOpen = $state(false)
  comment = $state('')
  attachments = $state.raw<readonly ReworkAttachment[]>([])
  isSending = $state(false)
  error = $state<string | undefined>()
  sentCount = $state(0)

  attach(attachment: Omit<ReworkAttachment, 'key'>): void {
    this.attachments = [...this.attachments, { ...attachment, key: nextKey++ }]
    this.isOpen = true
  }

  remove(key: number): void {
    this.attachments = this.attachments.filter((attachment) => attachment.key !== key)
    if (this.attachments.length === 0) this.error = undefined
  }

  get hasContent(): boolean {
    return this.attachments.length > 0 || this.comment.trim() !== ''
  }

  /** 画像つきの差し戻し API は 1 枚ずつなので順に送る。送れた分は外し、再送で同じ指示が重ならないようにする */
  async send(api: Pick<ApiClient, 'createAnnotation' | 'createTaskFeedback'>, taskId: string): Promise<void> {
    // await の前に立てる。Cmd+Enter の連打で 2 回送らないため
    if (this.isSending || !this.hasContent) return
    this.isSending = true
    this.error = undefined
    const comment = this.comment.trim()
    try {
      if (this.attachments.length === 0) {
        await api.createTaskFeedback(taskId, { comment })
        this.sentCount++
      }
      for (const { key, mediaId, frameMs, png, strokes } of this.attachments) {
        await api.createAnnotation({
          mediaId,
          ...(frameMs !== undefined && { frameMs }),
          renderedPngBase64: await blobToBase64(png),
          strokes,
          comment,
        })
        this.remove(key)
        this.sentCount++
      }
      this.comment = ''
    } catch (error) {
      console.error('[rework] failed to send feedback:', error)
      this.error = error instanceof ApiError && error.code === 'session_not_running' ? MESSAGE_REWORK_NO_SESSION : MESSAGE_REWORK_FAILED
    } finally {
      this.isSending = false
    }
  }
}

// 状態の変化やタスクの切り替えで部品は作り直される。書きかけと送信中の印は部品の外で持つ
const drafts = new WeakMap<Stores, Map<string, ReworkDraft>>()

export function reworkDraftFor(stores: Stores, taskId: string): ReworkDraft {
  const byTask = drafts.get(stores) ?? new Map<string, ReworkDraft>()
  drafts.set(stores, byTask)
  const draft = byTask.get(taskId) ?? new ReworkDraft()
  byTask.set(taskId, draft)
  return draft
}
