import type { MockServer } from './mock-api'

const DESCRIPTIONS: Record<string, string> = {
  't-5': 'ダークモードの配色を見直す。\nコントラストが足りない文字を直し、テストも書く。',
  't-6': 'スコアをローカルに保存する。localStorage に最高スコアを残す。',
}
const LOG_LINES = ['src/score.ts を読んでいます', 'npm run typecheck を実行しています', 'src/save.ts にスコア保存を書いています']
// ログは開いている間の分しか残らないので、画面が出たあとに少しずつ流す
const FIRST_LOG_DELAY_MS = 900
const LOG_INTERVAL_MS = 1100

/** 右の列を `?mock` で確認するためのデータ。許可待ちは t-5、実行中は t-6 */
export function installTaskMock(server: MockServer): void {
  for (const task of server.state.tasks) task.description = DESCRIPTIONS[task.id] ?? task.description
  LOG_LINES.forEach((line, index) => {
    setTimeout(
      () => server.emit({ type: 'task:progress', taskId: 't-6', line, sessionId: 's-5' }),
      FIRST_LOG_DELAY_MS + index * LOG_INTERVAL_MS,
    )
  })
}
