import { aggregateSessionStatus, type AggregateSessionStatus, type ServerMessage, type Session } from '@soma-kanban/shared'
import type { ApiClient, ApiError } from '../api/client'
import { toApiError } from './errors'

export { aggregateSessionStatus, type AggregateSessionStatus }

export class SessionsStore {
  items = $state<Session[]>([])
  lastError = $state<ApiError | null>(null)

  readonly #api: ApiClient

  constructor(api: ApiClient) {
    this.#api = api
  }

  forTask(taskId: string): Session[] {
    return this.items.filter((session) => session.taskId === taskId)
  }

  aggregateStatus(taskId: string): AggregateSessionStatus {
    return aggregateSessionStatus(this.forTask(taskId))
  }

  async load(): Promise<void> {
    try {
      this.items = await this.#api.listSessions()
      this.lastError = null
    } catch (error) {
      this.lastError = toApiError(error)
    }
  }

  async start(taskId: string, presetId: string): Promise<Session | undefined> {
    try {
      const session = await this.#api.startSession({ taskId, presetId })
      this.#upsert(session)
      this.lastError = null
      return session
    } catch (error) {
      this.lastError = toApiError(error)
      return undefined
    }
  }

  async stop(sessionId: string): Promise<void> {
    try {
      this.#upsert(await this.#api.stopSession(sessionId))
      this.lastError = null
    } catch (error) {
      this.lastError = toApiError(error)
    }
  }

  handleMessage(message: ServerMessage): void {
    if (message.type === 'session:status') this.#upsert(message.session)
  }

  #upsert(session: Session): void {
    this.items = this.items.some((s) => s.id === session.id)
      ? this.items.map((s) => (s.id === session.id ? session : s))
      : [...this.items, session]
  }
}
