import type { PlayState, ServerMessage } from '@soma-kanban/shared'
import type { ApiClient, ApiError } from '../api/client'
import { toApiError } from './errors'

export class PlayStore {
  states = $state<Record<string, PlayState>>({})
  lastError = $state<ApiError | null>(null)

  readonly #api: ApiClient

  constructor(api: ApiClient) {
    this.#api = api
  }

  stateFor(taskId: string): PlayState {
    return this.states[taskId] ?? { taskId, status: 'stopped' }
  }

  async load(taskId: string): Promise<void> {
    await this.#run(() => this.#api.getPlayState(taskId))
  }

  async start(taskId: string): Promise<void> {
    await this.#run(() => this.#api.startPlay(taskId))
  }

  async stop(taskId: string): Promise<void> {
    await this.#run(() => this.#api.stopPlay(taskId))
  }

  handleMessage(message: ServerMessage): void {
    if (message.type === 'play:state') this.#set(message.play)
  }

  async #run(call: () => Promise<PlayState>): Promise<void> {
    try {
      this.#set(await call())
      this.lastError = null
    } catch (error) {
      this.lastError = toApiError(error)
    }
  }

  #set(play: PlayState): void {
    this.states = { ...this.states, [play.taskId]: play }
  }
}
