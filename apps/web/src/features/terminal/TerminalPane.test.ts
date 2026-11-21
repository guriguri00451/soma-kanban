import type { Session } from '@soma-kanban/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { FakeFitAddon, FakeTerminal } from './fake-xterm'
import { createFakeWs, FakeResizeObserver, stubElementSize, type FakeWs } from './test-support'
import { INPUT_CHUNK_SIZE } from './input'
import TerminalPane from './TerminalPane.svelte'

vi.mock('@xterm/xterm', async () => {
  const { FakeTerminal } = await import('./fake-xterm')
  return { Terminal: FakeTerminal }
})
vi.mock('@xterm/addon-fit', async () => {
  const { FakeFitAddon } = await import('./fake-xterm')
  return { FitAddon: FakeFitAddon }
})

let component: ReturnType<typeof mount> | undefined
let ws: FakeWs
let size: { width: number; height: number }
let restoreSize: () => void

beforeEach(() => {
  vi.useFakeTimers()
  FakeTerminal.reset()
  FakeResizeObserver.instances = []
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  size = { width: 800, height: 400 }
  restoreSize = stubElementSize(size)
  ws = createFakeWs()
})

afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  document.documentElement.removeAttribute('data-theme')
  document.documentElement.removeAttribute('style')
  restoreSize()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function render(props: Record<string, unknown> = {}) {
  component = mount(TerminalPane, { target: document.body, props: { sessionId: 's1', ws, ...props } })
  flushSync()
  return { term: FakeTerminal.instances[0]!, fit: FakeFitAddon.instances[0]! }
}

const resizesSent = () => ws.sent.filter((m) => m.type === 'pty:resize')
const inputsSent = () => ws.sent.filter((m) => m.type === 'pty:input')

const exitedSession: Session = { id: 's1', taskId: 't1', presetId: 'p', status: 'exited', exitCode: 2, startedAt: '' }

describe('TerminalPane: lifecycle', () => {
  it('subscribes on mount and unsubscribes and disposes on unmount', () => {
    const { term } = render()
    expect(ws.subscribed).toEqual(['s1'])
    unmount(component!)
    component = undefined
    expect(ws.unsubscribed).toEqual(['s1'])
    expect(term.isDisposed).toBe(true)
  })

  it('writes only pty:data of its own session', () => {
    const { term } = render()
    ws.emit({ type: 'pty:data', sessionId: 's1', data: 'mine' })
    ws.emit({ type: 'pty:data', sessionId: 's2', data: 'other' })
    expect(term.written).toEqual(['mine'])
  })

  it('stops writing after unmount', () => {
    const { term } = render()
    unmount(component!)
    component = undefined
    ws.emit({ type: 'pty:data', sessionId: 's1', data: 'late' })
    expect(term.written).toEqual([])
  })
})

describe('TerminalPane: input', () => {
  it('sends typed data as pty:input', () => {
    const { term } = render()
    term.typeData('ls\r')
    expect(inputsSent()).toEqual([{ type: 'pty:input', sessionId: 's1', data: 'ls\r' }])
  })

  it('splits a paste larger than 64KB into 64KB chunks that join back to the original', () => {
    const { term } = render()
    const pasted = 'a'.repeat(INPUT_CHUNK_SIZE * 2 + 10)
    term.typeData(pasted)
    const chunks = inputsSent().map((m) => (m.type === 'pty:input' ? m.data : ''))
    expect(chunks.map((c) => c.length)).toEqual([INPUT_CHUNK_SIZE, INPUT_CHUNK_SIZE, 10])
    expect(chunks.join('')).toBe(pasted)
  })

  it('does not split a surrogate pair across chunks', () => {
    const { term } = render()
    // 境界（65536 文字目）にちょうど絵文字の前半が来る並び
    const pasted = 'a'.repeat(INPUT_CHUNK_SIZE - 1) + '😀' + 'b'
    term.typeData(pasted)
    const chunks = inputsSent().map((m) => (m.type === 'pty:input' ? m.data : ''))
    expect(chunks.join('')).toBe(pasted)
    expect(chunks[1]!.startsWith('😀')).toBe(true)
  })

  it('does not send input once the session has exited', () => {
    const { term } = render({ session: exitedSession })
    term.typeData('x')
    expect(inputsSent()).toEqual([])
  })
})

describe('TerminalPane: resize', () => {
  it('coalesces ResizeObserver bursts into one fit after 100ms', () => {
    const { fit } = render()
    fit.fit.mockClear()
    const observer = FakeResizeObserver.instances[0]!
    observer.trigger()
    vi.advanceTimersByTime(50)
    observer.trigger()
    vi.advanceTimersByTime(99)
    expect(fit.fit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fit.fit).toHaveBeenCalledTimes(1)
  })

  it('clamps the size to the allowed range', () => {
    const { term } = render()
    term.resizeTo(5000, 0)
    expect(resizesSent().at(-1)).toEqual({ type: 'pty:resize', sessionId: 's1', cols: 1000, rows: 1 })
  })

  it('does not resend the same size', () => {
    const { term } = render()
    term.resizeTo(120, 40)
    const countAfterFirst = resizesSent().length
    term.resizeTo(120, 40)
    expect(resizesSent()).toHaveLength(countAfterFirst)
  })

  it('sends the size again when it changes', () => {
    const { term } = render()
    term.resizeTo(120, 40)
    term.resizeTo(100, 40)
    expect(resizesSent().at(-1)).toMatchObject({ cols: 100, rows: 40 })
  })

  it('does not fit while inactive', () => {
    const { fit } = render({ active: false })
    FakeResizeObserver.instances[0]!.trigger()
    vi.advanceTimersByTime(200)
    expect(fit.fit).not.toHaveBeenCalled()
  })

  it('does not fit while the container has zero width', () => {
    size.width = 0
    const { fit } = render()
    FakeResizeObserver.instances[0]!.trigger()
    vi.advanceTimersByTime(200)
    expect(fit.fit).not.toHaveBeenCalled()
  })

  it('stops observing on unmount', () => {
    render()
    const observer = FakeResizeObserver.instances[0]!
    unmount(component!)
    component = undefined
    expect(observer.disconnect).toHaveBeenCalled()
  })
})

describe('TerminalPane: reconnect', () => {
  it('resets the screen and subscribes again when the socket comes back', () => {
    const { term } = render()
    ws.emit({ type: 'pty:data', sessionId: 's1', data: 'old screen' })
    ws.setStatus('closed')
    ws.setStatus('open')
    expect(term.resetCount).toBe(1)
    expect(ws.subscribed).toEqual(['s1', 's1'])
  })

  it('does not reset on an open status that follows no disconnect', () => {
    const { term } = render()
    ws.setStatus('open')
    expect(term.resetCount).toBe(0)
  })
})

describe('TerminalPane: exited session', () => {
  it('shows the exit code and a restart button that calls onRestart', () => {
    const onRestart = vi.fn()
    render({ session: exitedSession, onRestart })
    expect(document.body.textContent).toContain('終了コード 2')
    document.querySelector<HTMLButtonElement>('button')!.click()
    expect(onRestart).toHaveBeenCalledTimes(1)
  })

  it('gives the hint a title so the full text stays readable when it is truncated', () => {
    render({ session: exitedSession, onRestart: vi.fn() })
    const hint = document.querySelector('.hint')!
    expect(hint.getAttribute('title')).toBe(hint.textContent)
  })

  it('shows a restart button for an orphaned session', () => {
    render({ session: { ...exitedSession, status: 'orphaned', exitCode: undefined }, onRestart: vi.fn() })
    expect(document.querySelector('button')?.textContent).toContain('再起動')
  })

  it('shows no restart button while the session is running', () => {
    render({ session: { ...exitedSession, status: 'running', exitCode: undefined }, onRestart: vi.fn() })
    expect(document.querySelector('button')).toBeNull()
  })
})

describe('TerminalPane: theme', () => {
  it('reads the initial theme and font from CSS variables', () => {
    document.documentElement.style.setProperty('--terminal-background', '#112233')
    document.documentElement.style.setProperty('--terminal-font-size', '15px')
    const { term } = render()
    expect((term.options.theme as { background?: string }).background).toBe('#112233')
    expect(term.options.fontSize).toBe(15)
  })

  it('updates options.theme when data-theme changes', async () => {
    document.documentElement.style.setProperty('--terminal-background', '#112233')
    const { term } = render()
    document.documentElement.style.setProperty('--terminal-background', '#445566')
    document.documentElement.setAttribute('data-theme', 'dark')
    await vi.advanceTimersByTimeAsync(0)
    expect((term.options.theme as { background?: string }).background).toBe('#445566')
  })
})

describe('TerminalPane: keyboard and accessibility', () => {
  const key = (name: string, init: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key: name, ...init })

  it('lets Tab leave the terminal only right after Esc', () => {
    const { term } = render()
    const handler = term.keyHandler!
    expect(handler(key('Tab'))).toBe(true)
    handler(key('Escape'))
    expect(handler(key('Tab'))).toBe(false)
    expect(handler(key('Tab'))).toBe(true)
  })

  it('forgets a pending Esc when another key is pressed', () => {
    const { term } = render()
    const handler = term.keyHandler!
    handler(key('Escape'))
    handler(key('a'))
    expect(handler(key('Tab'))).toBe(true)
  })

  it('keeps a pending Esc across a Shift press so Esc then Shift+Tab leaves', () => {
    const { term } = render()
    const handler = term.keyHandler!
    handler(key('Escape'))
    handler(key('Shift'))
    expect(handler(key('Tab', { shiftKey: true }))).toBe(false)
  })

  it('does not hand Alt+Arrow to the terminal so the panel can switch tabs', () => {
    const { term } = render()
    expect(term.keyHandler!(key('ArrowRight', { altKey: true }))).toBe(false)
    expect(term.keyHandler!(key('ArrowRight'))).toBe(true)
  })

  it('labels the region with the session name and explains how to leave with Esc then Tab', () => {
    render({ label: 'Claude Code' })
    const region = document.querySelector('[role="region"]')!
    expect(region.getAttribute('aria-label')).toBe('ターミナル: Claude Code')
    const hint = document.getElementById(region.getAttribute('aria-describedby')!)
    expect(hint?.textContent).toContain('Esc')
    expect(hint?.textContent).toContain('Tab')
  })

  it('falls back to the session id for the region label', () => {
    render()
    expect(document.querySelector('[role="region"]')?.getAttribute('aria-label')).toBe('ターミナル: s1')
  })

  it('gives the restart button an accessible name', () => {
    render({ session: exitedSession, onRestart: vi.fn() })
    for (const button of document.querySelectorAll('button')) {
      expect(button.getAttribute('aria-label') || button.textContent?.trim()).toBeTruthy()
    }
  })
})
