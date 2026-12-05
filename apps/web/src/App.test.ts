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
  history.replaceState(null, '', location.pathname)
})

function render({ hash = '', prepare }: { hash?: string; prepare?: (server: ReturnType<typeof createMockServer>) => void } = {}) {
  history.replaceState(null, '', hash === '' ? location.pathname : hash)
  const server = createMockServer(createFixtures())
  prepare?.(server)
  const api = createApiClient({ fetch: server.fetch })
  const ws = createWsClient({ WebSocketImpl: server.WebSocketImpl })
  app = mount(App, { target: document.body, props: { api, ws } })
  flushSync()
  return server
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const tab = (name: 'tasks' | 'chat') => document.querySelector<HTMLButtonElement>(`#project-tab-${name}`)!
const buttonByText = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(text))!
const waitForProjects = () => vi.waitFor(() => expect(byTestId('project-p-game')).not.toBeNull())

async function click(element: HTMLElement): Promise<void> {
  element.click()
  await tick()
}

describe('App', () => {
  it('renders the soma-kanban heading', () => {
    render()
    expect(document.querySelector('h1')?.textContent).toBe('soma-kanban')
  })

  it('lists "すべて" and the loaded projects in the left column', async () => {
    render()
    await waitForProjects()
    const names = [...document.querySelectorAll('nav[aria-label="プロジェクト一覧"] .name')].map((el) => el.textContent)
    expect(names).toEqual(['すべて', 'space-shooter', 'portfolio-site', 'godot-platformer'])
  })

  it('starts at the "all" task list and writes it to the URL', () => {
    render()
    expect(location.hash).toBe('#/p/all/tasks')
    expect(tab('tasks').getAttribute('aria-selected')).toBe('true')
    expect(byTestId('task-pane-guide')).not.toBeNull()
  })

  it('changes the URL when a project and a tab are selected', async () => {
    render()
    await waitForProjects()
    await click(byTestId('project-p-game')!)
    expect(location.hash).toBe('#/p/p-game/tasks')
    await click(tab('chat'))
    expect(location.hash).toBe('#/p/p-game/chat')
    expect(byTestId('chat-slot')).not.toBeNull()
  })

  it('asks for a project on the chat tab while "all" is selected', async () => {
    render()
    await click(tab('chat'))
    expect(byTestId('chat-needs-project')).not.toBeNull()
    expect(byTestId('chat-slot')).toBeNull()
  })

  it('restores the previous tab on browser back', async () => {
    render()
    await waitForProjects()
    await click(byTestId('project-p-game')!)
    await click(tab('chat'))
    history.back()
    await vi.waitFor(() => expect(tab('tasks').getAttribute('aria-selected')).toBe('true'))
    expect(location.hash).toBe('#/p/p-game/tasks')
    expect(byTestId('project-p-game')!.getAttribute('aria-current')).toBe('page')
  })

  it('restores the project, tab and task from the URL on startup', async () => {
    render({ hash: '#/p/p-site/tasks/t/t-7' })
    await vi.waitFor(() => expect(byTestId('task-pane-title')?.textContent).toBe('Contact form validation'))
    expect(byTestId('project-p-site')!.getAttribute('aria-current')).toBe('page')
  })

  it('falls back to "all" when the URL names an unknown project', async () => {
    render({ hash: '#/p/p-gone/tasks' })
    await vi.waitFor(() => expect(location.hash).toBe('#/p/all/tasks'))
  })

  it.each([
    ['warning', 't-5', 'p-site', 'ダークモードの配色を見直す'],
    ['success', 't-8', 'p-godot', 'ステージ2のタイルマップ'],
  ] as const)('opens the project and task of a clicked %s notification', async (level, taskId, projectId, title) => {
    const server = render()
    await waitForProjects()
    server.emit({ type: 'notify', title: '通知', body: '', level, taskId })
    await vi.waitFor(() => expect(byTestId(`project-${projectId}`)!.querySelector('.unread')?.textContent).toBe('1'))
    await click(document.querySelector<HTMLButtonElement>('.bell')!)
    await click(document.querySelector<HTMLButtonElement>('#notification-panel .item')!)
    await vi.waitFor(() => expect(location.hash).toBe(`#/p/${projectId}/tasks/t/${taskId}`))
    expect(byTestId('task-pane-title')?.textContent).toBe(title)
  })

  it('shows a dismissible error banner with the ApiError message', async () => {
    render({ prepare: (server) => server.failNext('GET /api/tasks', 'internal_error', 'DB が壊れています') })
    await vi.waitFor(() => expect(byTestId('error-banner')?.textContent).toContain('DB が壊れています'))
    await click(document.querySelector<HTMLButtonElement>('[data-testid="error-banner"] button')!)
    expect(byTestId('error-banner')).toBeNull()
  })

  it('shows errors from the projects and sessions stores too', async () => {
    render({
      prepare: (server) => {
        server.failNext('GET /api/projects', 'forbidden', 'プロジェクト取得エラー')
        server.failNext('GET /api/sessions', 'conflict', 'セッション取得エラー')
      },
    })
    await vi.waitFor(() => {
      const text = byTestId('error-banner')?.textContent ?? ''
      expect(text).toContain('プロジェクト取得エラー')
      expect(text).toContain('セッション取得エラー')
    })
  })

  it('opens the settings dialog and returns focus on Escape', async () => {
    render()
    const opener = buttonByText('設定')
    opener.focus()
    await click(opener)
    expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-modal')).toBe('true')
    document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await tick()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })
})
