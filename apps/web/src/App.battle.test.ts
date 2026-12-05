import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import App from './App.svelte'
import { createFixtures } from './dev/fixtures'
import { createMockServer } from './dev/mock-api'
import { VIEW_MODE_STORAGE_KEY } from './features/battle/view-mode'
import { THEME_MODE_STORAGE_KEY } from './features/settings/theme-mode'
import { createApiClient } from './lib/api/client'
import { createWsClient } from './lib/api/ws'
import './dev/test-harness' // jsdom 用の getAnimations 代替を入れる

let app: ReturnType<typeof mount> | undefined

afterEach(() => {
  if (app) unmount(app)
  app = undefined
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('data-theme')
  localStorage.clear()
})

function render() {
  const server = createMockServer(createFixtures())
  const api = createApiClient({ fetch: server.fetch })
  const ws = createWsClient({ WebSocketImpl: server.WebSocketImpl })
  app = mount(App, { target: document.body, props: { api, ws } })
  flushSync()
}

const toggle = () => document.querySelector<HTMLButtonElement>('[data-testid="view-mode-toggle"]')!
const theme = () => document.documentElement.getAttribute('data-theme')

describe('App battle mode', () => {
  it('starts in kanban mode by default', () => {
    render()
    expect(document.querySelector('[aria-label="バトル画面"]')).toBeNull()
    expect(toggle().textContent).toContain('バトル')
  })

  it('switches to the battle screen with the header button and remembers it', async () => {
    render()
    toggle().click()
    await tick()
    expect(document.querySelector('[aria-label="バトル画面"]')).not.toBeNull()
    expect(localStorage.getItem(VIEW_MODE_STORAGE_KEY)).toBe('battle')
  })

  it('restores the saved mode on startup', () => {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, 'battle')
    render()
    expect(document.querySelector('[aria-label="バトル画面"]')).not.toBeNull()
  })

  it('forces the sfc theme only while in battle mode, without touching the saved theme', async () => {
    localStorage.setItem(THEME_MODE_STORAGE_KEY, 'light')
    render()
    await tick()
    expect(theme()).toBe('light')

    toggle().click()
    await tick()
    expect(theme()).toBe('sfc')
    expect(localStorage.getItem(THEME_MODE_STORAGE_KEY)).toBe('light')

    toggle().click()
    await tick()
    expect(theme()).toBe('light')
  })

  it('returns to the kanban with the flee command', async () => {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, 'battle')
    render()
    const flee = Array.from(document.querySelectorAll('button')).find((entry) => entry.textContent?.includes('にげる'))!
    flee.click()
    await tick()
    expect(document.querySelector('[aria-label="バトル画面"]')).toBeNull()
    expect(localStorage.getItem(VIEW_MODE_STORAGE_KEY)).toBe('kanban')
  })

  it('opens the terminal panel for the selected enemy with the fight command', async () => {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, 'battle')
    render()
    await vi.waitFor(() => expect(document.querySelector('[data-testid^="enemy-"]')).not.toBeNull())
    document.querySelector<HTMLButtonElement>('[data-testid^="enemy-"]')!.click()
    await tick()
    Array.from(document.querySelectorAll('button')).find((entry) => entry.textContent?.includes('たたかう'))!.click()
    await tick()
    expect(document.querySelector('aside.drawer')).not.toBeNull()
  })
})
