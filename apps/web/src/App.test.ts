import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import App from './App.svelte'
import { createFixtures } from './dev/fixtures'
import { createApiClient } from './lib/api/client'
import { createWsClient } from './lib/api/ws'
import { createMockServer } from './dev/mock-api'
import './dev/test-harness' // jsdom 用の getAnimations 代替を入れる

let app: ReturnType<typeof mount> | undefined

afterEach(() => {
  if (app) unmount(app)
  app = undefined
  document.body.innerHTML = ''
  localStorage.clear()
})

function render(prepare?: (server: ReturnType<typeof createMockServer>) => void) {
  const server = createMockServer(createFixtures())
  prepare?.(server)
  const api = createApiClient({ fetch: server.fetch })
  const ws = createWsClient({ WebSocketImpl: server.WebSocketImpl })
  app = mount(App, { target: document.body, props: { api, ws } })
  flushSync()
  return server
}

const buttonByText = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(text))!
const setValue = (el: HTMLInputElement, value: string) => {
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('App', () => {
  it('renders the soma-kanban heading', () => {
    render()
    expect(document.querySelector('h1')?.textContent).toBe('soma-kanban')
  })

  it('loads projects, tasks and sessions on startup', async () => {
    render()
    await vi.waitFor(() => expect(document.querySelectorAll('article').length).toBe(10))
  })

  it('connects the websocket on startup', async () => {
    const server = render()
    await vi.waitFor(() => expect(server.state).toBeDefined())
    // 接続後のサーバ通知がボードへ反映される
    await vi.waitFor(() => expect(document.querySelectorAll('article').length).toBe(10))
    server.emit({ type: 'task:moved', taskId: 't-1', column: 'done', order: 0 })
    await vi.waitFor(() => expect(document.querySelector('[data-column="done"]')?.textContent).toContain('敵の弾幕パターン'))
  })

  it('filters the board by project from the project tabs', async () => {
    render()
    await vi.waitFor(() => expect(document.querySelectorAll('article').length).toBe(10))
    const [allTab, firstProjectTab] = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    expect(allTab!.getAttribute('aria-selected')).toBe('true')
    firstProjectTab!.click()
    await tick()
    expect(firstProjectTab!.getAttribute('aria-selected')).toBe('true')
    expect(document.querySelectorAll('article').length).toBeLessThan(10)
  })

  it('shows a dismissible error banner with the ApiError message', async () => {
    render((server) => server.failNext('GET /api/tasks', 'internal_error', 'DB が壊れています'))
    await vi.waitFor(() => expect(document.querySelector('[data-testid="error-banner"]')?.textContent).toContain('DB が壊れています'))
    document.querySelector<HTMLButtonElement>('[data-testid="error-banner"] button')!.click()
    await tick()
    expect(document.querySelector('[data-testid="error-banner"]')).toBeNull()
  })

  it('shows errors from the projects and sessions stores too', async () => {
    render((server) => {
      server.failNext('GET /api/projects', 'forbidden', 'プロジェクト取得エラー')
      server.failNext('GET /api/sessions', 'conflict', 'セッション取得エラー')
    })
    await vi.waitFor(() => {
      const text = document.querySelector('[data-testid="error-banner"]')?.textContent ?? ''
      expect(text).toContain('プロジェクト取得エラー')
      expect(text).toContain('セッション取得エラー')
    })
  })

  it('creates a task from the dialog, closes it and returns focus to the button', async () => {
    const server = render()
    await vi.waitFor(() => expect(document.querySelectorAll('article').length).toBe(10))
    const opener = buttonByText('新規タスク')
    opener.focus()
    opener.click()
    await tick()
    setValue(document.querySelector<HTMLInputElement>('[role="dialog"] input[type="text"]')!, '新しいタスク')
    document.querySelector('[role="dialog"] form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
    expect(server.state.tasks.some((t) => t.title === '新しいタスク')).toBe(true)
    expect(document.body.textContent).toContain('新しいタスク')
    expect(document.activeElement).toBe(opener)
  })

  it('keeps the dialog open with the error and input when task creation fails', async () => {
    const server = render()
    await vi.waitFor(() => expect(document.querySelectorAll('article').length).toBe(10))
    buttonByText('新規タスク').click()
    await tick()
    server.failNext('POST /api/tasks', 'git_error', 'worktree を作れませんでした')
    setValue(document.querySelector<HTMLInputElement>('[role="dialog"] input[type="text"]')!, '失敗するタスク')
    document.querySelector('[role="dialog"] form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"] .error')?.textContent).toContain('worktree を作れませんでした'))
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input[type="text"]')!.value).toBe('失敗するタスク')
  })

  it('opens the settings dialog and returns focus on Escape', async () => {
    render()
    const opener = buttonByText('設定')
    opener.focus()
    opener.click()
    await tick()
    expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-modal')).toBe('true')
    document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await tick()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it.each([
    ['button[aria-label^="Play"]', 'Play プレビュー'],
    ['button[aria-label^="ターミナル"]', 'ターミナル'],
    ['button[aria-label^="レビュー"]', 'レビュー'],
  ])('opens the panel from the card action %s and closes it again', async (selector, panelLabel) => {
    render()
    await vi.waitFor(() => expect(document.querySelectorAll('article').length).toBe(10))
    const opener = document.querySelector<HTMLButtonElement>(selector)
    expect(opener, `card action ${selector}`).not.toBeNull()
    opener!.click()
    await vi.waitFor(() => expect(document.querySelector(`aside section[aria-label="${panelLabel}"]`)).not.toBeNull())
    expect(document.querySelectorAll('aside section.panel').length).toBe(1)
  })

  it('moves the open task to the review column from the complete button', async () => {
    render()
    await vi.waitFor(() => expect(document.querySelectorAll('article').length).toBe(10))
    document.querySelector<HTMLButtonElement>('[data-column="todo"] button[aria-label^="レビュー"]')!.click()
    const complete = await vi.waitFor(() => {
      const button = document.querySelector<HTMLButtonElement>('[data-testid="complete-button"]')
      expect(button).not.toBeNull()
      return button!
    })
    complete.click()
    // Review 列は In Progress に統合済み。review のカードは In Progress 列に未読マーク付きで出る
    await vi.waitFor(() => {
      const card = [...document.querySelectorAll('[data-column="in_progress"] article')].find((article) => article.textContent?.includes('敵の弾幕パターン'))
      expect(card).toBeDefined()
      expect(card!.querySelector('[data-testid="unread-mark"]')).not.toBeNull()
    })
    await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>('[data-testid="complete-button"]')!.disabled).toBe(true))
  })

  async function openTerminalPanel() {
    await vi.waitFor(() => expect(document.querySelectorAll('article').length).toBe(10))
    document.querySelector<HTMLButtonElement>('button[aria-label^="ターミナル"]')!.click()
    await vi.waitFor(() => expect(document.querySelector('aside.drawer')).not.toBeNull())
    return document.querySelector<HTMLElement>('aside.drawer')!
  }

  it('widens the work panel with ArrowLeft on the resize handle and remembers the width', async () => {
    localStorage.setItem('soma-kanban:drawer-width', '500')
    render()
    const drawer = await openTerminalPanel()
    drawer.querySelector('[role="separator"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    flushSync()
    expect(localStorage.getItem('soma-kanban:drawer-width')).toBe('524')
  })

  it('does not shrink the work panel below the minimum width', async () => {
    localStorage.setItem('soma-kanban:drawer-width', '330')
    render()
    const drawer = await openTerminalPanel()
    drawer.querySelector('[role="separator"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    flushSync()
    expect(drawer.style.width).toBe('320px')
  })

  it('opens the work panel with the stored width', async () => {
    localStorage.setItem('soma-kanban:drawer-width', '480')
    render()
    const drawer = await openTerminalPanel()
    expect(drawer.style.width).toBe('480px')
  })
})
