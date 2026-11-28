import { MAX_TASK_DESCRIPTION_LENGTH, MAX_TASK_TITLE_LENGTH, type CreateTaskRequest, type TaskChatMessage, type TaskChatResponse, type TaskDraft } from '@soma-kanban/shared'
import { ApiError } from '../../../lib/api/client'

export const MESSAGE_CHAT_FAILED = 'AI から返事をもらえませんでした。もう一度送るか、手入力で作成してください。'
export const MESSAGE_DRAFTS_PARTIAL = '作成できなかった下書きを残しました。内容を確認してもう一度作成してください。'
export const MAX_CHAT_INPUT_LENGTH = 4_000

export interface DraftItem extends TaskDraft {
  /** 編集しても変わらない識別子。{#each} のキーと一時的な選択状態に使う */
  key: number
  isSelected: boolean
}

export type ChatSender = (messages: TaskChatMessage[]) => Promise<TaskChatResponse>
/** 1 件作成して成否を返す。失敗の表示はこのクラスが固定文言で行う */
export type DraftCreator = (request: CreateTaskRequest) => Promise<boolean>

/** チャット欄の状態。UI から切り離してテストできるようにクラスにしている */
export class TaskChat {
  messages = $state<TaskChatMessage[]>([])
  drafts = $state<DraftItem[]>([])
  isSending = $state(false)
  isCreating = $state(false)
  errorMessage = $state<string | null>(null)

  #nextKey = 1

  get selectedCount(): number {
    return this.drafts.filter((draft) => draft.isSelected).length
  }

  /** 送れたら true。失敗時は履歴を元に戻すので、呼び出し側は入力欄をそのまま残せる */
  async send(text: string, sender: ChatSender): Promise<boolean> {
    const content = text.trim()
    if (content === '' || this.isSending) return false
    const history: TaskChatMessage[] = [...this.messages, { role: 'user', content }]
    this.messages = history
    this.isSending = true
    this.errorMessage = null
    try {
      const response = await sender(history)
      this.messages = [...history, { role: 'assistant', content: response.reply }]
      for (const draft of response.drafts) {
        this.drafts.push({ title: draft.title, description: draft.description, key: this.#nextKey++, isSelected: true })
      }
      return true
    } catch (error) {
      // サーバ側の固定文言（非対応プリセット等）だけ通す。接続エラーはパスを含むので固定文言に置き換える
      this.errorMessage = error instanceof ApiError && error.code === 'bad_request' ? error.message : MESSAGE_CHAT_FAILED
      this.messages = history.slice(0, -1)
      return false
    } finally {
      this.isSending = false
    }
  }

  /** 選んだものを順に作る。失敗した分だけ残す（成功分まで巻き戻さない） */
  async createSelected(base: Pick<CreateTaskRequest, 'projectId' | 'createWorktree'>, create: DraftCreator): Promise<{ created: number; failed: number }> {
    if (this.isCreating) return { created: 0, failed: 0 }
    const targets = this.drafts.filter((draft) => draft.isSelected)
    this.isCreating = true
    this.errorMessage = null
    let created = 0
    let failed = 0
    try {
      for (const draft of targets) {
        const title = draft.title.trim()
        const description = draft.description.trim()
        let isCreated = false
        if (title !== '' && title.length <= MAX_TASK_TITLE_LENGTH && description.length <= MAX_TASK_DESCRIPTION_LENGTH) {
          try {
            isCreated = await create({ ...base, title, description: description === '' ? undefined : description })
          } catch {
            isCreated = false
          }
        }
        if (isCreated) {
          created += 1
          this.drafts = this.drafts.filter((candidate) => candidate.key !== draft.key)
        } else {
          failed += 1
        }
      }
    } finally {
      this.isCreating = false
    }
    if (failed > 0) this.errorMessage = MESSAGE_DRAFTS_PARTIAL
    return { created, failed }
  }
}
