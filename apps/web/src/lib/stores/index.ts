import type { ApiClient } from '../api/client'
import type { WsClient } from '../api/ws'
import { MediaStore } from './media.svelte'
import { NotificationsStore } from './notifications.svelte'
import { PlayStore } from './play.svelte'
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
  notifications: NotificationsStore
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
  const notifications = new NotificationsStore()

  const unsubscribe = ws.on((message) => {
    // ストア 1 つの例外で他のストアへの配信を止めない
    for (const store of [tasks, sessions, media, play, notifications]) {
      try {
        store.handleMessage(message)
      } catch (error) {
        console.error('store failed to handle ws message', error)
      }
    }
  })

  return { projects, tasks, sessions, media, play, notifications, dispose: unsubscribe }
}
