export type TerminalLayout = 'single' | 'columns' | 'grid'

export const LAYOUT_STORAGE_KEY = 'soma-kanban:terminal-layout'

export const LAYOUTS: ReadonlyArray<{ id: TerminalLayout; label: string; paneCount: number; columns: number }> = [
  { id: 'single', label: '1つ', paneCount: 1, columns: 1 },
  { id: 'columns', label: '縦に2分割', paneCount: 2, columns: 2 },
  { id: 'grid', label: '2×2 のグリッド', paneCount: 4, columns: 2 },
]

const isLayout = (value: unknown): value is TerminalLayout => LAYOUTS.some((layout) => layout.id === value)

// localStorage は private モードや容量超過で例外を投げる。保存できなくても画面は動かす
export function loadLayout(): TerminalLayout {
  try {
    const saved = localStorage.getItem(LAYOUT_STORAGE_KEY)
    return isLayout(saved) ? saved : 'single'
  } catch {
    return 'single'
  }
}

export function saveLayout(layout: TerminalLayout): void {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, layout)
  } catch {
    // 次回に復元されないだけなので、利用者には知らせない
  }
}

/**
 * 画面に出すセッションの id。先頭から paneCount 個を出し、それ以降のセッションが選ばれたら
 * 最後のペインを入れ替える（選んだものが画面に出ないのを防ぐ）。
 */
export function pickVisibleIds(sessionIds: readonly string[], selectedId: string | undefined, paneCount: number): string[] {
  const visible = sessionIds.slice(0, paneCount)
  if (selectedId !== undefined && sessionIds.includes(selectedId) && !visible.includes(selectedId)) {
    visible[paneCount - 1] = selectedId
  }
  return visible
}
