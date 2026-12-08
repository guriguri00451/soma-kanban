import type { FinishMode, Project } from '@soma-kanban/shared'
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

  /** ヘッダーのフィルタや新規タスクの候補に出すプロジェクト */
  get activeItems(): Project[] {
    return this.items.filter((project) => project.isActive)
  }

  /** 読み込み前（未知の ID）は隠さない。隠すと初回表示でタスクが一瞬消えて見える */
  isInactive(projectId: string): boolean {
    return this.items.some((project) => project.id === projectId && !project.isActive)
  }

  async setActive(projectId: string, isActive: boolean): Promise<void> {
    try {
      const updated = await this.#api.updateProject(projectId, { isActive })
      this.items = this.items.map((project) => (project.id === updated.id ? updated : project))
      this.lastError = null
      // 隠したプロジェクトを選択したままだと、選択肢に無いのにボードだけ絞り込まれた状態になる
      if (!isActive && this.selectedProjectId === projectId) this.selectedProjectId = null
    } catch (error) {
      this.lastError = toApiError(error)
    }
  }

  async setFinishMode(projectId: string, finishMode: FinishMode): Promise<void> {
    try {
      const updated = await this.#api.updateProject(projectId, { finishMode })
      this.items = this.items.map((project) => (project.id === updated.id ? updated : project))
      this.lastError = null
    } catch (error) {
      this.lastError = toApiError(error)
    }
  }

  async setSharedFiles(projectId: string, sharedFiles: string[]): Promise<void> {
    try {
      const updated = await this.#api.updateProject(projectId, { sharedFiles })
      this.items = this.items.map((project) => (project.id === updated.id ? updated : project))
      this.lastError = null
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
