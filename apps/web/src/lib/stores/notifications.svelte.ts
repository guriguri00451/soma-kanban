import type { NotifyLevel, ServerMessage } from '@soma-kanban/shared'

export const NOTIFICATION_LIMIT = 50

export interface NotificationItem {
  id: number
  title: string
  body: string
  level: NotifyLevel
  taskId?: string
  isRead: boolean
}

export class NotificationsStore {
  /** 新しい順 */
  items = $state<NotificationItem[]>([])

  readonly #listeners = new Set<(item: NotificationItem) => void>()
  #nextId = 1

  get unreadCount(): number {
    return this.items.filter((item) => !item.isRead).length
  }

  markAllRead(): void {
    this.items = this.items.map((item) => (item.isRead ? item : { ...item, isRead: true }))
  }

  /** ブラウザ通知・音は T-014 がここに登録する。解除関数を返す */
  onNotify(listener: (item: NotificationItem) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  handleMessage(message: ServerMessage): void {
    if (message.type !== 'notify') return
    const item: NotificationItem = {
      id: this.#nextId++,
      title: message.title,
      body: message.body,
      level: message.level,
      taskId: message.taskId,
      isRead: false,
    }
    this.items = [item, ...this.items].slice(0, NOTIFICATION_LIMIT)
    for (const listener of [...this.#listeners]) {
      try {
        listener(item)
      } catch (error) {
        // 1 つのリスナーの失敗で他の通知手段（音など）を止めない
        console.error('notify listener threw', error)
      }
    }
  }
}
