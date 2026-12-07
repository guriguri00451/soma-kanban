import { createAuthSession, type AuthSession, type AuthSessionOptions } from '../api/auth.svelte'
import { createApiClient, type ApiClient } from '../api/client'
import { createWsClient, type WsClient } from '../api/ws'
import { AiStore } from './ai.svelte'
import { AttachmentsStore } from './attachments.svelte'
import { MediaStore } from './media.svelte'
import { NotificationsStore } from './notifications.svelte'
import { PlayStore } from './play.svelte'
import { ProgressStore } from './progress.svelte'
import { ProjectsStore } from './projects.svelte'
import { SessionsStore } from './sessions.svelte'
import { TasksStore } from './tasks.svelte'

export type { AggregateSessionStatus } from './sessions.svelte'
export type { NotificationItem } from './notifications.svelte'

export interface Stores {
  projects: ProjectsStore
  tasks: TasksStore
  sessions: SessionsStore
  media: MediaStore
  play: PlayStore
  progress: ProgressStore
  notifications: NotificationsStore
  ai: AiStore
  attachments: AttachmentsStore
  /** WS の購読を外す（テストや HMR 用） */
  dispose(): void
}

/** アプリ起動時に 1 回だけ呼ぶ。WS メッセージを各ストアへ配る */
export function createStores({ api, ws }: { api: ApiClient; ws: WsClient }): Stores {
  const projects = new ProjectsStore(api)
  const tasks = new TasksStore(api, projects)
  const sessions = new SessionsStore(api)
  const media = new MediaStore(api)
  const play = new PlayStore(api)
  const progress = new ProgressStore()
  const notifications = new NotificationsStore()
  const ai = new AiStore(api)
  const attachments = new AttachmentsStore(api)

  const unsubscribe = ws.on((message) => {
    // ストア 1 つの例外で他のストアへの配信を止めない
    for (const store of [tasks, sessions, media, play, progress, notifications]) {
      try {
        store.handleMessage(message)
      } catch (error) {
        console.error('store failed to handle ws message', error)
      }
    }
  })

  return { projects, tasks, sessions, media, play, progress, notifications, ai, attachments, dispose: unsubscribe }
}

export interface App {
  auth: AuthSession
  api: ApiClient
  ws: WsClient
  stores: Stores
  /** auth.init() が ready になった場合だけ ws.connect() する。起動時に 1 回呼ぶ */
  start(): Promise<void>
}

/** 認証つきで api / ws / stores を組み立てる。ws は start() が認証完了後に繋ぐ */
export function createApp(options: AuthSessionOptions = {}): App {
  const auth = createAuthSession(options)
  const onUnauthorized = (rejectedToken: string | undefined) => {
    auth.handleUnauthorized(rejectedToken)
    // 認証が切れたら再接続を続けても無駄なので WS も止める。古いトークンの 401 なら今の接続は生かす
    if (auth.status !== 'ready') ws.close()
  }
  const api = createApiClient({ fetch: options.fetch, getToken: auth.getToken, onUnauthorized })
  const ws = createWsClient({ issueTicket: () => api.issueWsTicket() })
  const stores = createStores({ api, ws })

  return {
    auth,
    api,
    ws,
    stores,
    async start() {
      await auth.init()
      if (auth.status === 'ready') ws.connect()
    },
  }
}
