export const DEFAULT_PRESET_STORAGE_KEY = 'soma-kanban:default-preset-id'

// localStorage は private モードや容量超過で例外を投げる。保存できなくても画面は動かす
export function loadDefaultPresetId(): string | undefined {
  try {
    return localStorage.getItem(DEFAULT_PRESET_STORAGE_KEY) || undefined
  } catch {
    return undefined
  }
}

export function saveDefaultPresetId(presetId: string | undefined): void {
  try {
    if (presetId === undefined) localStorage.removeItem(DEFAULT_PRESET_STORAGE_KEY)
    else localStorage.setItem(DEFAULT_PRESET_STORAGE_KEY, presetId)
  } catch {
    // 次回に復元されないだけなので、利用者には知らせない
  }
}
