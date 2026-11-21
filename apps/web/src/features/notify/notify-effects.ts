import type { NotifyLevel } from '@soma-kanban/shared'
import type { NotificationItem, Stores } from '../../lib/stores'
import type { NotificationSettings } from './settings.svelte'
import { createSoundPlayer, type SoundPlayer } from './sound'
import { startTitleBadge } from './title-badge.svelte'

/** taskId が無い通知もまとめて 1 件に置き換えるための既定の tag */
export const DEFAULT_NOTIFICATION_TAG = 'soma-kanban'

export interface NotifyEffectsOptions {
  stores: Pick<Stores, 'notifications'>
  settings: { readonly value: NotificationSettings }
  onOpenTask?: (taskId: string) => void
  sound?: SoundPlayer
}

export function startNotifyEffects({ stores, settings, onOpenTask, sound }: NotifyEffectsOptions): () => void {
  const player = sound ?? createSoundPlayer()

  // AudioContext は最初のユーザー操作の後でないと鳴らせない
  const unlock = () => {
    player.unlock()
    removeUnlockListeners()
  }
  const removeUnlockListeners = () => {
    document.removeEventListener('click', unlock, true)
    document.removeEventListener('keydown', unlock, true)
  }
  document.addEventListener('click', unlock, true)
  document.addEventListener('keydown', unlock, true)

  const unsubscribe = stores.notifications.onNotify((item) => {
    const current = settings.value
    if (current.sound) player.play(item.level, current.volume)
    if (current.browser) showBrowserNotification(item, onOpenTask)
  })
  const stopTitleBadge = startTitleBadge(() => stores.notifications.unreadCount)

  return () => {
    unsubscribe()
    stopTitleBadge()
    removeUnlockListeners()
    player.dispose()
  }
}

export function isBrowserNotificationSupported(): boolean {
  return typeof Notification !== 'undefined'
}

/** 画面を見ているときは音と画面内の表示で足りるので、タブが隠れているときだけ出す */
function showBrowserNotification(item: NotificationItem, onOpenTask?: (taskId: string) => void): void {
  if (!isBrowserNotificationSupported() || Notification.permission !== 'granted' || !document.hidden) return
  try {
    const notification = new Notification(item.title, { body: item.body, tag: item.taskId ?? DEFAULT_NOTIFICATION_TAG })
    notification.onclick = () => {
      window.focus()
      if (item.taskId !== undefined) onOpenTask?.(item.taskId)
      notification.close?.()
    }
  } catch (error) {
    // 一部の環境（モバイルなど）は new Notification が例外になる。通知が出ないだけなので続行する
    console.warn('ブラウザ通知を出せませんでした', error)
  }
}

/** 設定画面の「テスト通知」用。画面を見ている前提なので document.hidden は見ない */
export function sendTestNotification(settings: NotificationSettings, sound: SoundPlayer, level: NotifyLevel = 'success'): void {
  if (settings.sound) sound.play(level, settings.volume)
  if (settings.browser && isBrowserNotificationSupported() && Notification.permission === 'granted') {
    try {
      new Notification('テスト通知', { body: 'soma-kanban の通知はこのように表示されます', tag: DEFAULT_NOTIFICATION_TAG })
    } catch (error) {
      console.warn('テスト通知を出せませんでした', error)
    }
  }
}
