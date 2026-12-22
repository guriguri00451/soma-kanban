import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadViewMode, saveViewMode, VIEW_MODE_STORAGE_KEY } from './view-mode'

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('view mode', () => {
  it('defaults to kanban', () => {
    expect(loadViewMode()).toBe('kanban')
  })

  it('restores a saved mode', () => {
    saveViewMode('battle')
    expect(localStorage.getItem(VIEW_MODE_STORAGE_KEY)).toBe('battle')
    expect(loadViewMode()).toBe('battle')
  })

  it('falls back to kanban for an unknown stored value', () => {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, 'rpg')
    expect(loadViewMode()).toBe('kanban')
  })

  it('does not throw when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    expect(loadViewMode()).toBe('kanban')
    expect(() => saveViewMode('battle')).not.toThrow()
  })
})
