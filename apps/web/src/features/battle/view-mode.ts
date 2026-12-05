export const VIEW_MODES = ['kanban', 'battle'] as const
export type ViewMode = (typeof VIEW_MODES)[number]

export const VIEW_MODE_STORAGE_KEY = 'soma-kanban:view-mode'

const isViewMode = (value: unknown): value is ViewMode => VIEW_MODES.includes(value as ViewMode)

// localStorage は private モードや容量超過で例外を投げる。保存できなくても画面は動かす
export function loadViewMode(): ViewMode {
  try {
    const stored = localStorage.getItem(VIEW_MODE_STORAGE_KEY)
    return isViewMode(stored) ? stored : 'kanban'
  } catch {
    return 'kanban'
  }
}

export function saveViewMode(mode: ViewMode): void {
  try {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode)
  } catch {
    // 次回に復元されないだけなので、利用者には知らせない
  }
}
