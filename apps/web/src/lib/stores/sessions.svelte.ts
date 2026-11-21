import type { ServerMessage, Session } from '@soma-kanban/shared'
import type { ApiClient, ApiError } from '../api/client'
import { toApiError } from './errors'

/** `failed` は exited のうち異常終了（exitCode≠0）や orphaned を含むときのエラー表示用 */
export type AggregateSessionStatus = 'none' | 'running' | 'waiting' | 'exited' | 'failed'

/**
 * requirements.md「複数セッションの集約」。running > waiting > 終了系の順。
 * starting は起動直後で出力待ちなので running 側に寄せる。
 */
export function aggregateSessionStatus(sessions: readonly Session[]): AggregateSessionStatus {
  if (sessions.length === 0) return 'none'
  if (sessions.some((s) => s.status === 'running' || s.status === 'starting')) return 'running'
  if (sessions.some((s) => s.status === 'waiting')) return 'waiting'
  const hasFailure = sessions.some((s) => s.status === 'orphaned' || (s.status === 'exited' && s.exitCode !== 0))
  return hasFailure ? 'failed' : 'exited'
}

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
