import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  NOTIFY_SETTINGS_STORAGE_KEY,
  NotifySettingsStore,
  parseNotificationSettings,
} from './settings.svelte'

function stubStorage(initial: string | null) {
  const storage = { getItem: vi.fn(() => initial), setItem: vi.fn() }
  vi.stubGlobal('localStorage', storage)
  return storage
}

afterEach(() => vi.unstubAllGlobals())

describe('parseNotificationSettings', () => {
  it('returns the defaults for null', () => {
    expect(parseNotificationSettings(null)).toEqual({ browser: true, sound: true, volume: 0.5 })
  })

  it.each(['{broken', '"text"', '[1,2]', 'null', '42'])('returns the defaults for invalid JSON shape %s', (raw) => {
    expect(parseNotificationSettings(raw)).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
  })

  it('clamps an out-of-range volume into 0..1', () => {
    expect(parseNotificationSettings('{"volume":5}').volume).toBe(1)
    expect(parseNotificationSettings('{"volume":-2}').volume).toBe(0)
  })

  it('falls back to the default for each field with the wrong type', () => {
    expect(parseNotificationSettings('{"browser":"yes","sound":1,"volume":"loud"}')).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
  })

  it('keeps valid fields while replacing only the broken ones', () => {
    expect(parseNotificationSettings('{"browser":false,"sound":"x","volume":0.2}')).toEqual({
      browser: false,
      sound: true,
      volume: 0.2,
    })
  })
})

describe('NotifySettingsStore', () => {
  beforeEach(() => stubStorage(null))

  it('starts with the defaults when nothing is stored', () => {
    expect(new NotifySettingsStore().value).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
  })

  it('loads the stored value', () => {
    stubStorage('{"browser":false,"sound":false,"volume":0.9}')
    expect(new NotifySettingsStore().value).toEqual({ browser: false, sound: false, volume: 0.9 })
  })

  it('saves under the documented key on update', () => {
    const storage = stubStorage(null)
    const store = new NotifySettingsStore()
    store.update({ sound: false })
    expect(storage.setItem).toHaveBeenCalledWith(NOTIFY_SETTINGS_STORAGE_KEY, '{"browser":true,"sound":false,"volume":0.5}')
  })

  it('validates values passed to update', () => {
    const store = new NotifySettingsStore()
    store.update({ volume: 3 })
    expect(store.value.volume).toBe(1)
  })

  it('uses the defaults when localStorage throws on read, and still updates in memory when it throws on write', () => {
    const boom = () => {
      throw new Error('denied')
    }
    vi.stubGlobal('localStorage', { getItem: boom, setItem: boom })
    const store = new NotifySettingsStore()
    expect(store.value).toEqual(DEFAULT_NOTIFICATION_SETTINGS)
    store.update({ browser: false })
    expect(store.value.browser).toBe(false)
  })
})
