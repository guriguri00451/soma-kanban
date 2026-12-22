import {
  MAX_TASK_DESCRIPTION_LENGTH,
  MAX_TASK_TITLE_LENGTH,
  type AgentPreset,
  type AiProjectContext,
  type AiRole,
  type CreateTaskRequest,
  type ProjectChatEntry,
  type TaskChatMessage,
  type TaskChatResponse,
} from '@soma-kanban/shared'
import { ApiError, type ApiClient } from '../api/client'
import { toApiError } from './errors'

export const MESSAGE_CHAT_SEND_FAILED = 'AI から返事をもらえませんでした。もう一度送ってください。'
export const MESSAGE_CHAT_BUSY = 'このプロジェクトの相談は返事を作成中です。少し待ってからもう一度試してください。'
export const MESSAGE_CHAT_LOAD_FAILED = '相談の履歴を読み込めませんでした。'
export const MESSAGE_CHAT_RESET_FAILED = '会話をリセットできませんでした。もう一度試してください。'
export const MESSAGE_CHAT_CREATE_PARTIAL = '作成できなかったタスク案があります。内容を確認してもう一度作成してください。'

export interface ChatDraft {
  /** サーバが提案したままの件名。編集後も「作成済み」を判定できるように残す */
  proposedTitle: string
  title: string
  description: string
  /** 子の案は件名を見せるだけで、タスクは作らない */
  childTitles: string[]
  isSelected: boolean
  isCreated: boolean
}

/**
 * プロジェクト 1 つ分の相談。画面ではなくストアが持つのは、タブを切り替えて部品が作り直されても
 * 返事待ち（二重送信の防止）と下書きの編集内容を失わないため。
 */
export class ProjectChat {
  entries = $state<ProjectChatEntry[]>([])
  totalTokens = $state(0)
  /** キーは assistant の発言 ID */
  drafts = $state<Record<string, ChatDraft[]>>({})
  input = $state('')
  chosenPresetId = $state('')
  isCreateWorktree = $state(true)
  pendingContent = $state<string | null>(null)
  isLoaded = $state(false)
  isResetting = $state(false)
  creatingEntryId = $state<string | null>(null)
  loadError = $state<string | null>(null)
  errorMessage = $state<string | null>(null)

  readonly #api: ApiClient
  readonly #projectId: string
  // 送信やリセットより先に始めた読み込みの結果で、新しい状態を上書きしないための世代番号
  #version = 0

  constructor(api: ApiClient, projectId: string) {
    this.#api = api
    this.#projectId = projectId
  }

  get isBusy(): boolean {
    return this.pendingContent !== null || this.isResetting || this.creatingEntryId !== null
  }

  async load(): Promise<void> {
    if (this.isBusy) return
    const version = this.#version
    this.loadError = null
    try {
      const response = await this.#api.getProjectChat(this.#projectId)
      if (version !== this.#version) return
      // 古いサーバなどが別の形を 200 で返しても、描画中に落とさない
      if (!Array.isArray(response.entries)) throw new Error('unexpected chat response')
      this.entries = response.entries
      this.totalTokens = response.totalTokens
      for (const entry of response.entries) this.#addDrafts(entry)
      this.isLoaded = true
    } catch {
      if (version === this.#version) this.loadError = MESSAGE_CHAT_LOAD_FAILED
    }
  }

  async send(presetId: string): Promise<void> {
    const original = this.input
    const content = original.trim()
    if (content === '' || presetId === '' || !this.isLoaded || this.isBusy) return
    this.#version += 1
    this.pendingContent = content
    this.input = ''
    this.errorMessage = null
    try {
      const response = await this.#api.postProjectChat(this.#projectId, { presetId, content })
      this.entries = [...this.entries, ...response.entries]
      this.totalTokens = response.totalTokens
      for (const entry of response.entries) this.#addDrafts(entry)
    } catch (error) {
      this.input = original
      this.errorMessage = chatErrorMessage(error, MESSAGE_CHAT_SEND_FAILED)
    } finally {
      this.pendingContent = null
    }
  }

  async reset(): Promise<void> {
    if (this.isBusy) return
    this.#version += 1
    this.isResetting = true
    this.errorMessage = null
    try {
      await this.#api.resetProjectChat(this.#projectId)
      this.entries = []
      this.totalTokens = 0
      this.drafts = {}
      this.isLoaded = true
    } catch (error) {
      this.errorMessage = chatErrorMessage(error, MESSAGE_CHAT_RESET_FAILED)
    } finally {
      this.isResetting = false
    }
  }

  /** 選んだ案を順に作る。失敗した分は選んだまま残す（成功分は巻き戻さない） */
  async createDrafts(entryId: string, targets: ChatDraft[], create: (request: CreateTaskRequest) => Promise<boolean>): Promise<void> {
    if (this.isBusy || targets.length === 0) return
    this.creatingEntryId = entryId
    this.errorMessage = null
    const createWorktree = this.isCreateWorktree
    try {
      for (const draft of targets) {
        const title = draft.title.trim()
        const description = draft.description.trim()
        if (title === '' || title.length > MAX_TASK_TITLE_LENGTH || description.length > MAX_TASK_DESCRIPTION_LENGTH) {
          this.errorMessage = MESSAGE_CHAT_CREATE_PARTIAL
          continue
        }
        const request = { projectId: this.#projectId, createWorktree, title, description: description === '' ? undefined : description }
        // 失敗の詳細はパスを含みうるので出さず、固定文言にする
        const isCreated = await create(request).catch(() => false)
        if (isCreated) draft.isCreated = true
        else this.errorMessage = MESSAGE_CHAT_CREATE_PARTIAL
      }
    } finally {
      this.creatingEntryId = null
    }
  }

  #addDrafts(entry: ProjectChatEntry): void {
    // 読み直しでは編集中の内容を残す
    if (!entry.drafts?.length || this.drafts[entry.id]) return
    this.drafts[entry.id] = entry.drafts.map((draft) => ({
      proposedTitle: draft.title,
      title: draft.title,
      description: draft.description,
      childTitles: draft.children?.map((child) => child.title) ?? [],
      isSelected: true,
      isCreated: false,
    }))
  }
}

// bad_request（件数の上限・非対応プリセット）はサーバの固定文言なので通す。他はパスを含みうるので置き換える
function chatErrorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback
  if (error.code === 'conflict') return MESSAGE_CHAT_BUSY
  return error.code === 'bad_request' ? error.message : fallback
}

/** チャット（C-005）と設定の AI セクション（C-006）が共有する AI 関連の呼び出し */
export class AiStore {
  presets = $state<AgentPreset[]>([])
  contexts = $state<Record<string, AiProjectContext>>({})
  roles = $state<AiRole[]>([])
  lastError = $state<ApiError | null>(null)

  readonly #api: ApiClient
  // リアクティブにしない。描画中に作っても状態の書き換えにならないようにするため
  readonly #chats = new Map<string, ProjectChat>()

  constructor(api: ApiClient) {
    this.#api = api
  }

  chat(projectId: string): ProjectChat {
    let chat = this.#chats.get(projectId)
    if (!chat) {
      chat = new ProjectChat(this.#api, projectId)
      this.#chats.set(projectId, chat)
    }
    return chat
  }

  async loadPresets(): Promise<void> {
    await this.#run(async () => {
      this.presets = await this.#api.listPresets()
    })
  }

  /** 失敗は呼び出し側（チャット UI）が固定文言で出すので、例外のまま返す */
  taskChat(projectId: string, presetId: string, messages: TaskChatMessage[]): Promise<TaskChatResponse> {
    return this.#api.taskChat(projectId, { presetId, messages })
  }

  async loadContext(projectId: string): Promise<void> {
    await this.#run(async () => this.#setContext(projectId, await this.#api.getAiContext(projectId)))
  }

  async saveContext(projectId: string, overview: string): Promise<void> {
    await this.#run(async () => this.#setContext(projectId, await this.#api.updateAiContext(projectId, { overview })))
  }

  async refreshContext(projectId: string): Promise<void> {
    await this.#run(async () => this.#setContext(projectId, await this.#api.refreshAiContext(projectId)))
  }

  async loadRoles(): Promise<void> {
    await this.#run(async () => {
      this.roles = await this.#api.listAiRoles()
    })
  }

  async saveRoles(roles: AiRole[]): Promise<void> {
    await this.#run(async () => {
      this.roles = await this.#api.updateAiRoles({ roles })
    })
  }

  #setContext(projectId: string, context: AiProjectContext): void {
    this.contexts = { ...this.contexts, [projectId]: context }
  }

  async #run(call: () => Promise<void>): Promise<void> {
    try {
      await call()
      this.lastError = null
    } catch (error) {
      this.lastError = toApiError(error)
    }
  }
}
