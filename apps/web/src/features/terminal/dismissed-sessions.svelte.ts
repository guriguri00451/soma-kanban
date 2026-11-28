export const DISMISSED_SESSIONS_STORAGE_KEY = 'soma-kanban:dismissed-session-ids'

// 古い id が際限なく溜まらないよう、新しいものから数えて残す件数
const MAX_REMEMBERED = 500

function load(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DISMISSED_SESSIONS_STORAGE_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    // 壊れた値や private モードでも画面は動かす。復元されないだけ
    return []
  }
}

function save(ids: readonly string[]): void {
  try {
    localStorage.setItem(DISMISSED_SESSIONS_STORAGE_KEY, JSON.stringify(ids))
  } catch {
    // 次回に復元されないだけなので、利用者には知らせない
  }
}

/**
 * 利用者が閉じた終了済みセッションの id。
 * パネルはタスク切り替えのたびに作り直されるので、コンポーネントの外に持たないと
 * 閉じたはずの失敗タブが戻ってくる。
 */
export const dismissedSessions = (() => {
  let ids = $state<string[]>(load())
  return {
    has: (sessionId: string): boolean => ids.includes(sessionId),
    add(sessionId: string): void {
      if (ids.includes(sessionId)) return
      ids = [...ids, sessionId].slice(-MAX_REMEMBERED)
      save(ids)
    },
    // テストが、モジュールに残った前のテストの記録を捨てるためのもの
    clear(): void {
      ids = []
      save(ids)
    },
  }
})()
