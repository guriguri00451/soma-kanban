import type { AgentPreset, AiProjectContext, AiRole, TaskChatMessage, TaskChatResponse } from '@soma-kanban/shared'
import type { ApiClient, ApiError } from '../api/client'
import { toApiError } from './errors'

/** チャット（C-005）と設定の AI セクション（C-006）が共有する AI 関連の呼び出し */
export class AiStore {
  presets = $state<AgentPreset[]>([])
  contexts = $state<Record<string, AiProjectContext>>({})
  roles = $state<AiRole[]>([])
  lastError = $state<ApiError | null>(null)

  readonly #api: ApiClient

  constructor(api: ApiClient) {
    this.#api = api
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
