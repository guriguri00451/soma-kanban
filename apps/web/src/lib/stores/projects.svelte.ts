import type { Project } from '@soma-kanban/shared'
import type { ApiClient } from '../api/client'
import type { ApiError } from '../api/client'
import { toApiError } from './errors'

export class ProjectsStore {
  items = $state<Project[]>([])
  /** `null` は全プロジェクトを表示 */
  selectedProjectId = $state<string | null>(null)
  lastError = $state<ApiError | null>(null)

  readonly #api: ApiClient

  constructor(api: ApiClient) {
    this.#api = api
  }

  async load(): Promise<void> {
    try {
      this.items = await this.#api.listProjects()
      this.lastError = null
      this.#dropStaleSelection()
    } catch (error) {
      this.lastError = toApiError(error)
    }
  }

  async rescan(): Promise<void> {
    try {
      this.items = await this.#api.rescanProjects()
      this.lastError = null
      this.#dropStaleSelection()
    } catch (error) {
      this.lastError = toApiError(error)
    }
  }

  select(projectId: string | null): void {
    this.selectedProjectId = projectId
  }

  // 再スキャンで消えたプロジェクトを選択したままだと、ボードが空に見えて原因が分からない
  #dropStaleSelection(): void {
    if (this.selectedProjectId !== null && !this.items.some((p) => p.id === this.selectedProjectId)) {
      this.selectedProjectId = null
    }
  }
}
