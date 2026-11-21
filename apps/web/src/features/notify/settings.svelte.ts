export interface NotificationSettings {
  browser: boolean
  sound: boolean
  /** 0〜1 */
  volume: number
}

export const NOTIFY_SETTINGS_STORAGE_KEY = 'soma-kanban:notify-settings'

export const DEFAULT_NOTIFICATION_SETTINGS: Readonly<NotificationSettings> = {
  browser: true,
  sound: true,
  volume: 0.5,
}

/** 保存値は外部入力（手で編集された・古い版の）として扱い、項目ごとに検証して足りない所は既定値で埋める */
export function parseNotificationSettings(raw: string | null): NotificationSettings {
  const defaults = { ...DEFAULT_NOTIFICATION_SETTINGS }
  if (raw === null) return defaults
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return defaults
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return defaults
  const record = parsed as Record<string, unknown>
  return {
    browser: typeof record.browser === 'boolean' ? record.browser : defaults.browser,
    sound: typeof record.sound === 'boolean' ? record.sound : defaults.sound,
    volume:
      typeof record.volume === 'number' && Number.isFinite(record.volume)
        ? Math.min(1, Math.max(0, record.volume))
        : defaults.volume,
  }
}

function getStorage(): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  try {
    return globalThis.localStorage
  } catch {
    // プライベートモード等では localStorage への参照自体が例外になる
    return undefined
  }
}

export class NotifySettingsStore {
  value = $state<NotificationSettings>({ ...DEFAULT_NOTIFICATION_SETTINGS })

  constructor() {
    try {
      this.value = parseNotificationSettings(getStorage()?.getItem(NOTIFY_SETTINGS_STORAGE_KEY) ?? null)
    } catch {
      // 読めなくても既定値で動く
    }
  }

  update(patch: Partial<NotificationSettings>): void {
    this.value = parseNotificationSettings(JSON.stringify({ ...this.value, ...patch }))
    try {
      getStorage()?.setItem(NOTIFY_SETTINGS_STORAGE_KEY, JSON.stringify(this.value))
    } catch {
      // 保存できなくてもこのタブの間は設定が効く
    }
  }
}

let shared: NotifySettingsStore | undefined

/** 設定画面と効果（音・通知）で同じ設定を共有する。import 時ではなく初回利用時に localStorage を読む */
export function getNotifySettings(): NotifySettingsStore {
  shared ??= new NotifySettingsStore()
  return shared
}

/** テスト用 */
export function resetNotifySettingsForTest(): void {
  shared = undefined
}
