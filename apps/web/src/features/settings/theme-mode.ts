export const THEME_MODES = ['system', 'light', 'dark', 'sfc'] as const
export type ThemeMode = (typeof THEME_MODES)[number]

export const THEME_MODE_STORAGE_KEY = 'soma-kanban:theme-mode'

const isThemeMode = (value: unknown): value is ThemeMode => THEME_MODES.includes(value as ThemeMode)

// localStorage は private モードや容量超過で例外を投げる。保存できなくても画面は動かす
export function loadThemeMode(): ThemeMode {
  try {
    const stored = localStorage.getItem(THEME_MODE_STORAGE_KEY)
    return isThemeMode(stored) ? stored : 'system'
  } catch {
    return 'system'
  }
}

export function saveThemeMode(mode: ThemeMode): void {
  try {
    localStorage.setItem(THEME_MODE_STORAGE_KEY, mode)
  } catch {
    // 次回に復元されないだけなので、利用者には知らせない
  }
}

/** system は属性を外し、tokens.css の prefers-color-scheme に任せる */
export function applyThemeMode(mode: ThemeMode, root: HTMLElement = document.documentElement): void {
  if (mode === 'system') root.removeAttribute('data-theme')
  else root.setAttribute('data-theme', mode)
}
