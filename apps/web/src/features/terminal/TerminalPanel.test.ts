import type { Session } from '@soma-kanban/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { createFixtures, type MockFixtures } from '../../dev/fixtures'
import { createTestStores, loadAll } from '../../dev/test-harness'
import { FakeTerminal } from './fake-xterm'
import { DEFAULT_PRESET_STORAGE_KEY } from './default-preset'
import { dismissedSessions } from './dismissed-sessions.svelte'
import { LAYOUT_STORAGE_KEY } from './layout'
import { createFakeWs, FakeResizeObserver, stubElementSize } from './test-support'
import TerminalPanel from './TerminalPanel.svelte'

vi.mock('@xterm/xterm', async () => {
  const { FakeTerminal } = await import('./fake-xterm')
  return { Terminal: FakeTerminal }
})
vi.mock('@xterm/addon-fit', async () => {
  const { FakeFitAddon } = await import('./fake-xterm')
  return { FitAddon: FakeFitAddon }
})

const BASE_TIME = '2026-01-01T09:00:00.000Z'
const TASK_ID = 'task-x'

function session(id: string, partial: Partial<Session> = {}): Session {
  return { id, taskId: TASK_ID, presetId: 'preset-claude', status: 'running', startedAt: BASE_TIME, ...partial } as Session
}

let component: ReturnType<typeof mount> | undefined
let restoreSize: () => void

beforeEach(() => {
  vi.useFakeTimers()
  FakeTerminal.reset()
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  restoreSize = stubElementSize({ width: 800, height: 400 })
  localStorage.clear()
  dismissedSessions.clear()
})

afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  restoreSize()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function render(sessions: Session[], overrides: Partial<MockFixtures> = {}) {
  const fixtures = { ...createFixtures(), sessions, ...overrides }
  const harness = createTestStores(fixtures)
  await loadAll(harness.stores)
  const onClose = vi.fn()
  const ws = createFakeWs()
  component = mount(TerminalPanel, {
    target: document.body,
    props: { taskId: TASK_ID, stores: harness.stores, ws, api: harness.api, onClose },
  })
  flushSync()
  await vi.advanceTimersByTimeAsync(0) // プリセットの取得を待つ
  return { ...harness, ws, onClose }
}

const tabs = () => Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]'))
const visiblePanes = () => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="terminal-pane"]:not([hidden])'))
const buttonByName = (name: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').trim() === name,
  )
const click = async (element: Element | undefined) => {
  if (!element) throw new Error('element not found')
  ;(element as HTMLElement).click()
  await vi.advanceTimersByTimeAsync(0)
}
const altArrow = async (key: 'ArrowLeft' | 'ArrowRight') => {
  document
    .querySelector('section')!
    .dispatchEvent(new KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true }))
  await vi.advanceTimersByTimeAsync(0)
}

const four = [session('a'), session('b', { status: 'waiting' }), session('c'), session('d', { status: 'exited', exitCode: 1 })]

describe('TerminalPanel: tabs', () => {
  it('shows a tab per session with preset name and a text status', async () => {
    await render([session('a'), session('b', { presetId: 'preset-codex', status: 'waiting' })])
    expect(tabs()).toHaveLength(2)
    expect(tabs()[0]!.textContent).toContain('Claude Code')
    expect(tabs()[0]!.textContent).toContain('実行中')
    expect(tabs()[1]!.textContent).toContain('Codex')
    expect(tabs()[1]!.textContent).toContain('入力待ち')
  })

  it('shows 終了 for a clean exit and エラー for a failed one', async () => {
    await render([session('a', { status: 'exited', exitCode: 0 }), session('b', { status: 'exited', exitCode: 1 })])
    expect(tabs()[0]!.textContent).toContain('終了')
    expect(tabs()[1]!.textContent).toContain('エラー')
  })

  it('only lists sessions of its own task', async () => {
    await render([session('a'), session('b', { taskId: 'other' })])
    expect(tabs()).toHaveLength(1)
  })

  it('selects the first tab by default and switches on click', async () => {
    await render([session('a'), session('b')])
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false'])
    expect(visiblePanes().map((p) => p.dataset.sessionId)).toEqual(['a'])
    await click(tabs()[1])
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true'])
    expect(visiblePanes().map((p) => p.dataset.sessionId)).toEqual(['b'])
  })

  it('moves the selection with Alt+Arrow and wraps around', async () => {
    await render([session('a'), session('b')])
    await altArrow('ArrowRight')
    expect(tabs()[1]!.getAttribute('aria-selected')).toBe('true')
    await altArrow('ArrowRight')
    expect(tabs()[0]!.getAttribute('aria-selected')).toBe('true')
    await altArrow('ArrowLeft')
    expect(tabs()[1]!.getAttribute('aria-selected')).toBe('true')
  })

  it('does not close the panel on Escape (only the close button does)', async () => {
    const { onClose } = await render([session('a')])
    document.querySelector('section')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).not.toHaveBeenCalled()
    await click(buttonByName('ターミナルを閉じる'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('TerminalPanel: stop', () => {
  it('names the close button 停止します for a running session and stops it', async () => {
    const { server } = await render([session('a')])
    await click(buttonByName('停止します: Claude Code'))
    expect(server.requests).toContain('POST /api/sessions/a/stop')
    expect(tabs()[0]!.textContent).toContain('終了')
  })

  it('closes an exited tab locally without calling the API', async () => {
    const { server } = await render([session('a', { status: 'exited', exitCode: 0 }), session('b')])
    await click(buttonByName('タブを閉じる: Claude Code'))
    expect(tabs()).toHaveLength(1)
    expect(server.requests.filter((r) => r.includes('stop'))).toEqual([])
  })
})

describe('TerminalPanel: dismissed tabs', () => {
  it('keeps a closed exited tab hidden after the panel is remounted', async () => {
    const { stores, api } = await render([session('a', { status: 'exited', exitCode: 1 }), session('b')])
    await click(buttonByName('タブを閉じる: Claude Code'))
    unmount(component!)
    component = mount(TerminalPanel, {
      target: document.body,
      props: { taskId: TASK_ID, stores, ws: createFakeWs(), api, onClose: vi.fn() },
    })
    flushSync()
    await vi.advanceTimersByTimeAsync(0)
    expect(tabs()).toHaveLength(1)
  })
})

describe('TerminalPanel: new session', () => {
  it('starts a session with the chosen preset and selects it', async () => {
    const { server } = await render([session('a')])
    await click(buttonByName('＋ 新しいセッション'))
    const select = document.querySelector<HTMLSelectElement>('select')!
    select.value = 'preset-codex'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await click(buttonByName('起動'))
    expect(server.requests).toContain('POST /api/sessions')
    expect(server.state.sessions.at(-1)).toMatchObject({ taskId: TASK_ID, presetId: 'preset-codex' })
    expect(tabs()).toHaveLength(2)
    expect(tabs()[1]!.getAttribute('aria-selected')).toBe('true')
  })

  it('starts only one session when the start button is pressed twice quickly', async () => {
    const { server } = await render([])
    await click(buttonByName('＋ 新しいセッション'))
    const start = buttonByName('起動')!
    start.click()
    start.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(server.requests.filter((r) => r === 'POST /api/sessions')).toHaveLength(1)
  })

  it('shows the error from a failed start and keeps the picker open', async () => {
    const { server } = await render([])
    server.failNext('POST /api/sessions', 'internal_error', '起動に失敗しました: claude が見つかりません')
    await click(buttonByName('＋ 新しいセッション'))
    await click(buttonByName('起動'))
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('claude が見つかりません')
    expect(buttonByName('起動')).toBeDefined()
  })

  it('guides the user to add an agent when there is no preset', async () => {
    await render([], { presets: [] })
    await click(buttonByName('＋ 新しいセッション'))
    expect(document.body.textContent).toContain('設定からエージェントを追加してください')
    expect(buttonByName('起動')).toBeUndefined()
  })

  it('restarts an exited session with the same preset', async () => {
    const { server } = await render([session('a', { presetId: 'preset-codex', status: 'exited', exitCode: 1 })])
    await click(buttonByName('再起動'))
    expect(server.state.sessions.at(-1)).toMatchObject({ taskId: TASK_ID, presetId: 'preset-codex' })
  })

  it('shows an empty state when there is no session', async () => {
    await render([])
    expect(document.body.textContent).toContain('セッションがありません')
    expect(visiblePanes()).toHaveLength(0)
  })
})

describe('TerminalPanel: auto start with a default preset', () => {
  const startRequests = (requests: string[]) => requests.filter((r) => r === 'POST /api/sessions')

  it('starts the default preset when the task has no live session', async () => {
    localStorage.setItem(DEFAULT_PRESET_STORAGE_KEY, 'preset-codex')
    const { server } = await render([])
    expect(startRequests(server.requests)).toHaveLength(1)
    expect(tabs()[0]!.textContent).toContain('Codex')
  })

  it('does not start anything when no default preset is set', async () => {
    const { server } = await render([])
    expect(startRequests(server.requests)).toHaveLength(0)
  })

  it('does not add a session when one is already running', async () => {
    localStorage.setItem(DEFAULT_PRESET_STORAGE_KEY, 'preset-codex')
    const { server } = await render([session('a')])
    expect(startRequests(server.requests)).toHaveLength(0)
  })

  it('ignores a default preset that no longer exists', async () => {
    localStorage.setItem(DEFAULT_PRESET_STORAGE_KEY, 'preset-deleted')
    const { server } = await render([])
    expect(startRequests(server.requests)).toHaveLength(0)
  })
})

describe('TerminalPanel: layout', () => {
  it.each([
    ['1つ', 1],
    ['縦に2分割', 2],
    ['2×2 のグリッド', 4],
  ])('shows %s as %i pane(s) for four sessions', async (name, count) => {
    await render(four)
    await click(buttonByName(name))
    expect(visiblePanes()).toHaveLength(count)
  })

  it('shows only as many panes as there are sessions', async () => {
    await render([session('a'), session('b')])
    await click(buttonByName('2×2 のグリッド'))
    expect(visiblePanes()).toHaveLength(2)
  })

  it('swaps the last pane when a tab beyond the visible count is selected', async () => {
    await render([...four, session('e')])
    await click(buttonByName('2×2 のグリッド'))
    expect(visiblePanes().map((p) => p.dataset.sessionId)).toEqual(['a', 'b', 'c', 'd'])
    await click(tabs()[4])
    expect(visiblePanes().map((p) => p.dataset.sessionId)).toEqual(['a', 'b', 'c', 'e'])
  })

  it('marks the pressed layout with aria-pressed', async () => {
    await render(four)
    await click(buttonByName('縦に2分割'))
    expect(buttonByName('縦に2分割')!.getAttribute('aria-pressed')).toBe('true')
    expect(buttonByName('1つ')!.getAttribute('aria-pressed')).toBe('false')
  })

  it('saves the layout to localStorage and restores it on the next mount', async () => {
    await render(four)
    await click(buttonByName('2×2 のグリッド'))
    expect(localStorage.getItem(LAYOUT_STORAGE_KEY)).toBe('grid')
    unmount(component!)
    component = undefined
    document.body.innerHTML = ''
    await render(four)
    expect(visiblePanes()).toHaveLength(4)
  })

  it('ignores an unknown saved layout', async () => {
    localStorage.setItem(LAYOUT_STORAGE_KEY, 'nonsense')
    await render(four)
    expect(visiblePanes()).toHaveLength(1)
  })

  it('still works when localStorage throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied')
    })
    await render(four)
    expect(visiblePanes()).toHaveLength(1)
    await click(buttonByName('縦に2分割'))
    expect(visiblePanes()).toHaveLength(2)
  })
})

describe('TerminalPanel: accessibility', () => {
  it('uses tablist / tab / aria-selected', async () => {
    await render([session('a'), session('b')])
    expect(document.querySelector('[role="tablist"]')).not.toBeNull()
    for (const tab of tabs()) expect(['true', 'false']).toContain(tab.getAttribute('aria-selected'))
    expect(tabs().filter((t) => t.getAttribute('aria-selected') === 'true')).toHaveLength(1)
  })

  it('gives every button an accessible name', async () => {
    await render(four)
    await click(buttonByName('＋ 新しいセッション'))
    for (const button of document.querySelectorAll('button')) {
      expect(button.getAttribute('aria-label') || button.textContent?.trim()).toBeTruthy()
    }
  })

  it('labels each terminal region', async () => {
    await render([session('a'), session('b', { presetId: 'preset-codex' })])
    await click(buttonByName('縦に2分割'))
    const labels = Array.from(document.querySelectorAll('[role="region"]')).map((r) => r.getAttribute('aria-label'))
    expect(labels).toEqual(['ターミナル: Claude Code', 'ターミナル: Codex'])
  })

  it('links each tab to its tabpanel', async () => {
    await render([session('a')])
    const panel = document.querySelector('[role="tabpanel"]')!
    expect(tabs()[0]!.getAttribute('aria-controls')).toBe(panel.id)
    expect(panel.getAttribute('aria-labelledby')).toBe(tabs()[0]!.id)
  })
})
