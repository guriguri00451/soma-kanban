import type { ServerMessage } from '@soma-kanban/shared'
import type { AuthContext } from './http/security/auth.js'
import { createWorktreeService, type WorktreeService } from './git/index.js'
import { PlayService } from './play/index.js'
import { SessionManager, seedDefaultPresets } from './sessions/index.js'
import { StatusEngine, createNotifier } from './status/index.js'
import type { Store } from './store/index.js'

export interface EventBus {
  publish(message: ServerMessage): void
  subscribe(listener: (message: ServerMessage) => void): () => void
}

export interface AppServices {
  store: Store
  events: EventBus
  sessions: SessionManager
  status: StatusEngine
  notifier: ReturnType<typeof createNotifier>
  play: PlayService
  worktrees: WorktreeService
  /** sessions → play → status → store の順に止める。何度呼んでも同じ Promise を返す */
  shutdown(): Promise<void>
}

export interface CreateServicesOptions {
  store: Store
  auth: AuthContext
  serverUrl: string
  /** 既定 true。実際に通知が出るのは darwin のときだけ */
  enableMacNotification?: boolean
}

export function createEventBus(): EventBus {
  // 同じ関数を2回 subscribe しても、片方の解除でもう片方が消えないよう、購読ごとに箱を作る
  const subscriptions = new Set<{ listener: (message: ServerMessage) => void }>()
  const queue: ServerMessage[] = []
  let isDelivering = false

  return {
    publish(message) {
      // リスナー内の publish をその場で配信すると、後続のリスナーに届く順序が入れ替わる。
      // キューに積んで、外側の配信が終わってから順番に流す
      queue.push(message)
      if (isDelivering) return
      isDelivering = true
      try {
        for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
          for (const subscription of [...subscriptions]) {
            try {
              subscription.listener(next)
            } catch (error) {
              console.error('[events] listener failed:', error instanceof Error ? error.message : String(error))
            }
          }
        }
      } finally {
        isDelivering = false
      }
    },
    subscribe(listener) {
      const subscription = { listener }
      subscriptions.add(subscription)
      return () => void subscriptions.delete(subscription)
    },
  }
}

export function createServices(options: CreateServicesOptions): AppServices {
  const { store, auth, serverUrl, enableMacNotification = true } = options
  const events = createEventBus()
  // マスタートークンは渡さない（子プロセスの環境に入るのは hook 専用トークンだけ）
  const sessions = new SessionManager({ store, serverUrl, hookTokens: auth.hookTokens })
  const notifier = createNotifier({ enableMac: enableMacNotification })
  const status = new StatusEngine({ store, sessions, notifier })
  const play = new PlayService({ store })
  const worktrees = createWorktreeService()

  seedDefaultPresets(store)
  sessions.recoverOnStartup()

  const unsubscribers = [
    sessions.onStatus((session) => events.publish({ type: 'session:status', session })),
    status.onTaskMoved((moved) => events.publish({ type: 'task:moved', ...moved })),
    play.onState((state) => events.publish({ type: 'play:state', play: state })),
    notifier.onNotice((notice) => events.publish({ type: 'notify', ...notice })),
  ]
  status.start()

  let shuttingDown: Promise<void> | undefined
  async function runShutdown(): Promise<void> {
    const failures: unknown[] = []
    // 途中の失敗で store が閉じないままにならないよう、各段を独立に実行して最後にまとめて報告する
    const steps: Array<() => void | Promise<void>> = [
      () => sessions.shutdown(),
      () => play.shutdown(),
      () => status.stop(),
      () => unsubscribers.forEach((unsubscribe) => unsubscribe()),
      () => store.close(),
    ]
    for (const step of steps) {
      try {
        await step()
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0) throw failures[0]
  }

  return {
    store, events, sessions, status, notifier, play, worktrees,
    shutdown: () => (shuttingDown ??= runShutdown()),
  }
}
