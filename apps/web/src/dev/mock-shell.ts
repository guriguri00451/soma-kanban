import type { ServerMessage } from '@soma-kanban/shared'

type Notify = Extract<ServerMessage, { type: 'notify' }>

/** 左の列の未読数と、通知からタスクを開く動きを `?mock` で確認するための通知 */
const MOCK_NOTIFICATIONS: readonly Notify[] = [
  { type: 'notify', title: '許可待ちです', body: 'ダークモードの配色を見直す', level: 'warning', taskId: 't-5' },
  { type: 'notify', title: '完了しました', body: 'Contact form validation', level: 'success', taskId: 't-7' },
  { type: 'notify', title: '完了しました', body: 'ステージ2のタイルマップ', level: 'success', taskId: 't-8' },
]
// WS の接続完了を待つ猶予
const MOCK_NOTIFY_DELAY_MS = 500

export function installShellMock(server: { emit(message: ServerMessage): void }): void {
  setTimeout(() => MOCK_NOTIFICATIONS.forEach((message) => server.emit(message)), MOCK_NOTIFY_DELAY_MS)
}
