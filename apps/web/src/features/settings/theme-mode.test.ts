import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyThemeMode, loadThemeMode, saveThemeMode, THEME_MODE_STORAGE_KEY } from './theme-mode'

function stubStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  })
  return data
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.documentElement.removeAttribute('data-theme')
})

describe('theme-mode', () => {
  it('loadThemeMode returns system when nothing is stored', () => {
    stubStorage()
    expect(loadThemeMode()).toBe('system')
  })

  it('loadThemeMode returns system when the stored value is unknown', () => {
    stubStorage({ [THEME_MODE_STORAGE_KEY]: 'sepia' })
    expect(loadThemeMode()).toBe('system')
  })

  it('loadThemeMode restores the sfc skin when it was saved', () => {
    stubStorage({ [THEME_MODE_STORAGE_KEY]: 'sfc' })
    expect(loadThemeMode()).toBe('sfc')
  })

  it('loadThemeMode returns system when localStorage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied')
      },
    })
    expect(loadThemeMode()).toBe('system')
  })

  it('saveThemeMode persists the mode and survives a throwing localStorage', () => {
    const data = stubStorage()
    saveThemeMode('dark')
    expect(data.get(THEME_MODE_STORAGE_KEY)).toBe('dark')
    vi.stubGlobal('localStorage', {
      setItem: () => {
        throw new Error('quota')
      },
    })
    expect(() => saveThemeMode('light')).not.toThrow()
  })

  it('applyThemeMode sets data-theme for dark', () => {
    applyThemeMode('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  })

  it('applyThemeMode removes data-theme for system', () => {
    applyThemeMode('dark')
    applyThemeMode('system')
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  })
})
