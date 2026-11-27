import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import type { PlayState } from '@soma-kanban/shared'
import type { ApiClient } from '../../lib/api/client'
import { PlayStore } from '../../lib/stores/play.svelte'
import PlayPanel from './PlayPanel.svelte'
import { VIEWPORT_STORAGE_KEY } from './viewports'

const TASK_ID = 't-1'
const READY_URL = 'http://127.0.0.1:5173/'

let component: ReturnType<typeof mount> | undefined

function setup(initial?: PlayState, over: Partial<Record<'startPlay' | 'stopPlay' | 'getPlayState' | 'getPlayOutput', unknown>> = {}) {
  const api = {
    getPlayState: vi.fn(async () => initial ?? { taskId: TASK_ID, status: 'stopped' }),
    startPlay: vi.fn(async () => ({ taskId: TASK_ID, status: 'starting' })),
    stopPlay: vi.fn(async () => ({ taskId: TASK_ID, status: 'stopped' })),
    getPlayOutput: vi.fn(async () => ''),
    ...over,
  } as unknown as ApiClient
  const play = new PlayStore(api)
  if (initial) play.handleMessage({ type: 'play:state', play: initial })
  const onClose = vi.fn()
  return { api: api as unknown as Record<'startPlay' | 'stopPlay' | 'getPlayState', ReturnType<typeof vi.fn>>, play, onClose }
}

function render(play: PlayStore, props: { allowedUrlPrefixes?: string[]; onClose?: () => void } = {}) {
  component = mount(PlayPanel, {
    target: document.body,
    props: { taskId: TASK_ID, stores: { play }, onClose: props.onClose ?? (() => {}), allowedUrlPrefixes: props.allowedUrlPrefixes },
  })
  flushSync()
}

const setState = (play: PlayStore, state: Omit<PlayState, 'taskId'>) => {
  play.handleMessage({ type: 'play:state', play: { taskId: TASK_ID, ...state } })
  flushSync()
}
const button = (text: string) =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined
const iframe = () => document.querySelector('iframe')

/** jsdom には ResizeObserver も要素サイズも無い。枠の幅を固定値で返す */
const STAGE_WIDTH = 600
function stubLayout() {
  class FakeResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver)
    }
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(STAGE_WIDTH)
}

beforeEach(() => {
  vi.useFakeTimers()
  stubLayout()
  vi.stubGlobal('localStorage', { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() })
})

afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('PlayPanel states', () => {
  it('shows only the start button when stopped', () => {
    const { play } = setup()
    render(play)
    expect(button('▶ 起動')).toBeDefined()
    expect(iframe()).toBeNull()
  })

  it('shows a spinner, elapsed seconds and a stop button while starting', async () => {
    const { play } = setup({ taskId: TASK_ID, status: 'starting' })
    render(play)
    expect(document.body.textContent).toContain('0 秒')
    await vi.advanceTimersByTimeAsync(3000)
    expect(document.body.textContent).toContain('3 秒')
    expect(button('停止')).toBeDefined()
    expect(document.querySelector('.spinner')).not.toBeNull()
  })

  it('shows the preview iframe and the control bar when ready', () => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL, port: 5173 })
    render(play)
    expect(iframe()?.getAttribute('src')).toBe(READY_URL)
    for (const label of ['⟳ 再起動', '■ 停止', '別タブで開く', '全画面']) expect(button(label)).toBeDefined()
  })

  it('shows a failure message and a retry button when failed', () => {
    const { play } = setup({ taskId: TASK_ID, status: 'failed' })
    render(play)
    expect(document.body.textContent).toContain('起動に失敗しました')
    expect(button('▶ もう一度')).toBeDefined()
    expect(iframe()).toBeNull()
  })

  it('shows the start log when failed so the cause can be read', async () => {
    const { play } = setup({ taskId: TASK_ID, status: 'failed' }, { getPlayOutput: vi.fn(async () => 'sh: vite: command not found') })
    render(play)
    await vi.waitFor(() => expect(document.querySelector('pre')?.textContent).toBe('sh: vite: command not found'))
  })

  it('announces state changes through a polite live region', () => {
    const { play } = setup()
    render(play)
    const status = document.querySelector('[role="status"]')!
    expect(status.getAttribute('aria-live')).toBe('polite')
    setState(play, { status: 'ready', url: READY_URL })
    expect(status.textContent).toContain('実行中')
  })
})

describe('PlayPanel iframe safety', () => {
  const sandboxTokens = () => iframe()!.getAttribute('sandbox')!.split(/\s+/)

  it('sandboxes the iframe without allow-top-navigation', () => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    expect(sandboxTokens()).not.toContain('allow-top-navigation')
    expect(sandboxTokens()).toEqual(expect.arrayContaining(['allow-scripts', 'allow-same-origin']))
  })

  it('sets referrerpolicy, allow and a title on the iframe', () => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    expect(iframe()!.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(iframe()!.getAttribute('allow')).toBe('fullscreen; gamepad; autoplay')
    expect(iframe()!.getAttribute('title')).toBeTruthy()
  })

  it.each([
    'javascript:alert(1)',
    'https://evil.example',
    'http://127.0.0.1.evil.example/',
    'http://127.0.0.1:80@evil.example/',
    'blob:http://localhost:5173/abc',
  ])('does not render an iframe for %s', (url) => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url })
    render(play)
    expect(iframe()).toBeNull()
    expect(button('別タブで開く')!.disabled).toBe(true)
  })

  it('accepts localhost URLs', () => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: 'http://localhost:5000/' })
    render(play)
    expect(iframe()).not.toBeNull()
  })

  it('accepts blob: only when the caller passes it in allowedUrlPrefixes', () => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: 'blob:http://localhost:5173/abc' })
    render(play, { allowedUrlPrefixes: ['blob:'] })
    expect(iframe()).not.toBeNull()
  })
})

describe('PlayPanel actions', () => {
  it('opens the preview in a new tab with noopener,noreferrer', () => {
    const open = vi.fn()
    vi.stubGlobal('open', open)
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    button('別タブで開く')!.click()
    expect(open).toHaveBeenCalledWith(READY_URL, '_blank', 'noopener,noreferrer')
  })

  it('requests fullscreen on the iframe and tolerates a rejection', async () => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    const requestFullscreen = vi.fn(() => Promise.reject(new Error('denied')))
    iframe()!.requestFullscreen = requestFullscreen
    button('全画面')!.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(requestFullscreen).toHaveBeenCalledTimes(1)
  })

  it('does not throw when fullscreen is unsupported', () => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    Object.defineProperty(iframe()!, 'requestFullscreen', { value: undefined })
    expect(() => button('全画面')!.click()).not.toThrow()
  })

  it('moves focus into the iframe from the focus button', () => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    button('キー入力をゲームへ')!.click()
    expect(document.activeElement).toBe(iframe())
  })

  it('focuses the iframe once it becomes ready after pressing start', async () => {
    const { play, api } = setup()
    render(play)
    button('▶ 起動')!.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.startPlay).toHaveBeenCalledWith(TASK_ID)
    setState(play, { status: 'ready', url: READY_URL })
    await tick()
    expect(document.activeElement).toBe(iframe())
  })

  it('sends start only once while the first request is in flight', async () => {
    let resolveStart!: (state: PlayState) => void
    const startPlay = vi.fn(() => new Promise<PlayState>((resolve) => (resolveStart = resolve)))
    const { play } = setup(undefined, { startPlay })
    render(play)
    const start = button('▶ 起動')!
    start.click()
    flushSync()
    expect(start.disabled).toBe(true)
    start.click()
    expect(startPlay).toHaveBeenCalledTimes(1)
    resolveStart({ taskId: TASK_ID, status: 'starting' })
    await vi.advanceTimersByTimeAsync(0)
    expect(document.body.textContent).toContain('起動しています')
  })

  it('stops through the stop button', async () => {
    const { play, api } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    button('■ 停止')!.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.stopPlay).toHaveBeenCalledWith(TASK_ID)
  })

  it('shows play.lastError inside the panel', async () => {
    const startPlay = vi.fn(async () => {
      throw new Error('boom: port in use')
    })
    const { play } = setup(undefined, { startPlay })
    render(play)
    button('▶ 起動')!.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('boom: port in use')
  })

  it('calls onClose from the close button', () => {
    const { play, onClose } = setup()
    render(play, { onClose })
    document.querySelector<HTMLButtonElement>('[aria-label="Play パネルを閉じる"]')!.click()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('gives every button an accessible name', () => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    for (const b of document.querySelectorAll('button')) expect(b.getAttribute('aria-label') || b.textContent?.trim()).toBeTruthy()
  })
})

describe('PlayPanel viewport', () => {
  const select = () => document.querySelector('select') as HTMLSelectElement
  const choose = (id: string) => {
    select().value = id
    select().dispatchEvent(new Event('change', { bubbles: true }))
    flushSync()
  }

  it('fills the width by default', () => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    expect(select().value).toBe('fill')
    expect(document.querySelector('.fit.is-fill iframe')).not.toBeNull()
  })

  it('keeps the iframe at the chosen size and scales its wrapper', () => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    choose('phone-portrait')
    const scaler = document.querySelector<HTMLElement>('.scaler')!
    expect(scaler.style.width).toBe('375px')
    expect(scaler.style.height).toBe('667px')
    expect(scaler.style.transform).toBe('scale(1)')
  })

  it.each([
    ['1280x720', 1280, 720],
    ['1920x1080', 1920, 1080],
  ])('shrinks %s to fit the panel without changing the iframe size', (id, width, height) => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    choose(id)
    const scale = STAGE_WIDTH / width
    const scaler = document.querySelector<HTMLElement>('.scaler')!
    const fit = document.querySelector<HTMLElement>('.fit')!
    expect(scaler.style.width).toBe(`${width}px`)
    expect(scaler.style.transform).toBe(`scale(${scale})`)
    expect(fit.style.width).toBe(`${width * scale}px`)
    expect(fit.style.height).toBe(`${height * scale}px`)
  })

  it('keeps the same iframe element when the size changes so the game is not reloaded', () => {
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    const before = iframe()
    choose('1280x720')
    choose('fill')
    expect(iframe()).toBe(before)
  })

  it('saves the choice and restores it on the next mount', () => {
    const setItem = vi.fn()
    vi.stubGlobal('localStorage', { getItem: vi.fn(() => '1920x1080'), setItem })
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    expect(select().value).toBe('1920x1080')
    choose('1280x720')
    expect(setItem).toHaveBeenCalledWith(VIEWPORT_STORAGE_KEY, '1280x720')
  })

  it('falls back to the default for an unknown stored value', () => {
    vi.stubGlobal('localStorage', { getItem: vi.fn(() => 'nonsense'), setItem: vi.fn() })
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    expect(select().value).toBe('fill')
  })

  it('works when localStorage throws', () => {
    const boom = () => {
      throw new Error('denied')
    }
    vi.stubGlobal('localStorage', { getItem: boom, setItem: boom })
    const { play } = setup({ taskId: TASK_ID, status: 'ready', url: READY_URL })
    render(play)
    expect(() => choose('1280x720')).not.toThrow()
    expect(select().value).toBe('1280x720')
  })
})
