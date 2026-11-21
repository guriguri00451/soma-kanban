export interface ViewportOption {
  id: string
  label: string
  /** null は「幅いっぱい」 */
  size: { width: number; height: number } | null
}

export const VIEWPORT_OPTIONS: readonly ViewportOption[] = [
  { id: 'fill', label: '幅いっぱい', size: null },
  { id: '1280x720', label: '1280×720', size: { width: 1280, height: 720 } },
  { id: '1920x1080', label: '1920×1080', size: { width: 1920, height: 1080 } },
  { id: 'phone-portrait', label: 'スマホ縦 375×667', size: { width: 375, height: 667 } },
  { id: 'phone-landscape', label: 'スマホ横 667×375', size: { width: 667, height: 375 } },
]

export const VIEWPORT_STORAGE_KEY = 'soma-kanban:play-viewport'
const DEFAULT_VIEWPORT_ID = 'fill'

export function loadViewportId(): string {
  try {
    const stored = globalThis.localStorage?.getItem(VIEWPORT_STORAGE_KEY)
    if (stored && VIEWPORT_OPTIONS.some((option) => option.id === stored)) return stored
  } catch {
    // localStorage が使えなくても、既定のサイズで動く
  }
  return DEFAULT_VIEWPORT_ID
}

export function saveViewportId(id: string): void {
  try {
    globalThis.localStorage?.setItem(VIEWPORT_STORAGE_KEY, id)
  } catch {
    // 保存できなくてもこのパネルの間は選択が効く
  }
}

/** 枠の幅に収まるよう縮小する。拡大はしない（実寸より大きくするとゲームがぼやける） */
export function fitScale(containerWidth: number, contentWidth: number): number {
  if (containerWidth <= 0 || contentWidth <= 0) return 1
  return Math.min(1, containerWidth / contentWidth)
}
