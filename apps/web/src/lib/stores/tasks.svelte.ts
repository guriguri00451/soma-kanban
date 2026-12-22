import type { CleanupWorktreesResponse, CreateTaskRequest, ServerMessage, Task, TaskColumn, UpdateTaskRequest } from '@soma-kanban/shared'
import type { ApiClient, ApiError } from '../api/client'
import { toApiError } from './errors'
import type { ProjectsStore } from './projects.svelte'

export class TasksStore {
  items = $state<Task[]>([])
  lastError = $state<ApiError | null>(null)

  readonly #api: ApiClient
  readonly #projects: ProjectsStore

  constructor(api: ApiClient, projects: ProjectsStore) {
    this.#api = api
    this.#projects = projects
  }

  /** 選択中プロジェクトで絞り込み済みの、`order` 昇順のタスク */
  byColumn(column: TaskColumn): Task[] {
    const projectId = this.#projects.selectedProjectId
    return this.items
      .filter((task) => {
        if (task.column !== column) return false
        // 「すべて」では非アクティブのプロジェクトを混ぜない
        return projectId === null ? !this.#projects.isInactive(task.projectId) : task.projectId === projectId
      })
      .sort((a, b) => a.order - b.order)
  }

  async load(): Promise<void> {
    try {
      this.items = await this.#api.listTasks()
      this.lastError = null
    } catch (error) {
      this.lastError = toApiError(error)
    }
  }

  async create(request: CreateTaskRequest): Promise<Task | undefined> {
    try {
      const task = await this.#api.createTask(request)
      this.#upsert(task)
      this.lastError = null
      return task
    } catch (error) {
      this.lastError = toApiError(error)
      return undefined
    }
  }

  async update(taskId: string, request: UpdateTaskRequest): Promise<Task | undefined> {
    try {
      const task = await this.#api.updateTask(taskId, request)
      this.#upsert(task)
      this.lastError = null
      return task
    } catch (error) {
      this.lastError = toApiError(error)
      return undefined
    }
  }

  /** 先に画面を動かし、API が失敗したらそのタスクだけ元の位置に戻す */
  async move(taskId: string, column: TaskColumn, order: number): Promise<void> {
    const before = this.items.find((task) => task.id === taskId)
    if (!before) return
    const previous = { column: before.column, order: before.order, manualOverride: before.manualOverride }
    this.#patch(taskId, { column, order, manualOverride: true })
    try {
      this.#upsert(await this.#api.moveTask(taskId, { column, order }))
      this.lastError = null
    } catch (error) {
      // 失敗している間に WS で別の位置へ動かされていたら、その新しい状態を巻き戻さない
      const current = this.items.find((task) => task.id === taskId)
      if (current && current.column === column && current.order === order) this.#patch(taskId, previous)
      this.lastError = toApiError(error)
    }
  }

  async remove(taskId: string): Promise<boolean> {
    try {
      await this.#api.deleteTask(taskId)
      this.items = this.items.filter((task) => task.id !== taskId)
      this.lastError = null
      return true
    } catch (error) {
      this.lastError = toApiError(error)
      return false
    }
  }

  /** サーバー側で worktreePath が外れるので、結果を受けたらタスクを読み直す */
  async cleanupWorktrees(projectId: string | null): Promise<CleanupWorktreesResponse | undefined> {
    try {
      const result = await this.#api.cleanupWorktrees(projectId === null ? {} : { projectId })
      await this.load()
      return result
    } catch (error) {
      this.lastError = toApiError(error)
      return undefined
    }
  }

  /** GitHub 操作の失敗をやり直す。結果も失敗なら、新しいエラー付きのタスクが返る */
  async retryGithub(taskId: string): Promise<Task | undefined> {
    try {
      const task = await this.#api.retryTaskGithub(taskId)
      this.#upsert(task)
      this.lastError = null
      return task
    } catch (error) {
      this.lastError = toApiError(error)
      return undefined
    }
  }

  handleMessage(message: ServerMessage): void {
    if (message.type === 'task:moved') {
      this.#patch(message.taskId, { column: message.column, order: message.order })
    } else if (message.type === 'task:updated') {
      // 並び順・列はサーバの最新値が入っているので丸ごと置き換える（PR 作成の結果など、非同期の更新を反映する）
      this.#upsert(message.task)
    }
  }

  #patch(taskId: string, changes: Partial<Task>): void {
    this.items = this.items.map((task) => (task.id === taskId ? { ...task, ...changes } : task))
  }

  #upsert(task: Task): void {
    this.items = this.items.some((t) => t.id === task.id)
      ? this.items.map((t) => (t.id === task.id ? task : t))
      : [...this.items, task]
  }
}
