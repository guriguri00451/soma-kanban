import type { Media } from '@soma-kanban/shared'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFixtures } from '../../dev/fixtures'
import { createTestStores } from '../../dev/test-harness'
import ReviewPanel from './ReviewPanel.svelte'
import { installFakeCanvas } from './test-support'

const TASK_ID = 'task-x'

const media = (id: string, minute: number, partial: Partial<Media> = {}): Media => ({
  id,
  taskId: TASK_ID,
  kind: 'image',
  source: 'capture',
  path: `review/${id}.png`,
  createdAt: `2026-01-01T09:${String(minute).padStart(2, '0')}:00.000Z`,
  ...partial,
})

let component: ReturnType<typeof mount> | undefined
let videoSize = { width: 640, height: 360 }
let blobCount = 0

beforeEach(() => {
  vi.useFakeTimers()
  blobCount = 0
  videoSize = { width: 640, height: 360 }
  URL.createObjectURL = vi.fn(() => `blob:mock-${++blobCount}`)
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(640)
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(360)
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockImplementation(() => videoSize.width)
  vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockImplementation(() => videoSize.height)
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { value: false, configurable: true })
    return Promise.resolve()
  })
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { value: true, configurable: true })
  })
  installFakeCanvas()
})

afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function render(items: Media[], taskId = TASK_ID) {
  const harness = createTestStores({ ...createFixtures(), media: items })
  const getBlob = vi.fn(async () => new Blob(['x']))
  const api = { ...harness.api, getBlob }
  const onClose = vi.fn()
  const onSent = vi.fn()
  component = mount(ReviewPanel, { target: document.body, props: { taskId, stores: harness.stores, api, onClose, onSent } })
  await vi.advanceTimersByTimeAsync(0)
  flushSync()
  return { ...harness, api, getBlob, onClose, onSent }
}

const query = <T extends Element>(selector: string) => document.body.querySelector<T>(selector)
const items = () => [...document.body.querySelectorAll<HTMLElement>('[data-media-id]')].map((el) => el.dataset.mediaId)
const button = (name: string) =>
  [...document.body.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name)!
async function click(element: Element): Promise<void> {
  ;(element as HTMLElement).click()
  await vi.advanceTimersByTimeAsync(0)
  flushSync()
}

describe('gallery', () => {
  it('lists media newest first', async () => {
    await render([media('old', 1), media('new', 5), media('mid', 3)])
    expect(items()).toEqual(['new', 'mid', 'old'])
  })

  it('shows the kind, source and time of each item', async () => {
    await render([media('a', 1, { source: 'agent' }), media('b', 2, { kind: 'video' })])
    const text = document.body.textContent
    expect(text).toContain('エージェント')
    expect(text).toContain('自動撮影')
    expect(query('[data-media-id="b"]')!.textContent).toContain('動画')
  })

  it('filters by image and video', async () => {
    await render([media('img', 1), media('vid', 2, { kind: 'video' })])
    await click(button('動画'))
    expect(items()).toEqual(['vid'])
    await click(button('画像'))
    expect(items()).toEqual(['img'])
    await click(button('すべて'))
    expect(items()).toHaveLength(2)
  })

  it('adds a media:added item at the top without moving the selection', async () => {
    const { stores } = await render([media('a', 1), media('b', 2)])
    expect(query('[data-media-id="b"]')!.getAttribute('aria-pressed')).toBe('true')
    stores.media.handleMessage({ type: 'media:added', media: media('c', 9) })
    flushSync()
    expect(items()).toEqual(['c', 'b', 'a'])
    expect(query('[data-media-id="b"]')!.getAttribute('aria-pressed')).toBe('true')
    expect(query('[data-media-id="c"]')!.getAttribute('aria-pressed')).toBe('false')
  })

  it('shows the guidance when there is no media', async () => {
    await render([])
    expect(document.body.textContent).toContain('まだ画像も動画もありません。エージェントの作業が終わると、自動で撮影されます')
  })

  it('displays media through blob URLs fetched with getBlob, never an API URL', async () => {
    const { getBlob } = await render([media('a', 1)])
    expect(getBlob).toHaveBeenCalledWith('/api/media/a/file')
    const sources = [...document.body.querySelectorAll('img')].map((img) => img.getAttribute('src'))
    expect(sources.length).toBeGreaterThan(0)
    for (const src of sources) expect(src).toMatch(/^blob:/)
  })

  it('revokes blob URLs when the panel is closed', async () => {
    await render([media('a', 1)])
    unmount(component!)
    component = undefined
    expect(URL.revokeObjectURL).toHaveBeenCalled()
  })
})

describe('load failure', () => {
  it('shows the failure and a retry button, then the image after retry', async () => {
    const harness = createTestStores({ ...createFixtures(), media: [media('a', 1)] })
    const getBlob = vi.fn().mockRejectedValueOnce(new Error('接続できません')).mockResolvedValue(new Blob(['x']))
    component = mount(ReviewPanel, {
      target: document.body,
      props: { taskId: TASK_ID, stores: harness.stores, api: { ...harness.api, getBlob }, onClose: vi.fn() },
    })
    await vi.advanceTimersByTimeAsync(0)
    flushSync()
    expect(document.body.textContent).toContain('読み込めませんでした')
    expect(document.body.textContent).toContain('接続できません')
    await click(button('再試行'))
    expect(document.body.textContent).not.toContain('読み込めませんでした')
    expect(getBlob).toHaveBeenCalledTimes(2)
  })
})

describe('viewer', () => {
  it('toggles an image between fit and 100%', async () => {
    await render([media('a', 1)])
    const stage = query('[data-testid="viewer-stage"]')!
    expect(stage.classList.contains('actual')).toBe(false)
    await click(button('100%'))
    expect(stage.classList.contains('actual')).toBe(true)
    expect(button('100%').getAttribute('aria-pressed')).toBe('true')
    await click(button('ウィンドウに合わせる'))
    expect(stage.classList.contains('actual')).toBe(false)
  })

  it('shows a video with controls, playsinline and metadata preload', async () => {
    await render([media('v', 1, { kind: 'video' })])
    const video = query<HTMLVideoElement>('video')!
    expect(video.controls).toBe(true)
    expect(video.hasAttribute('playsinline')).toBe(true)
    expect(video.getAttribute('preload')).toBe('metadata')
    expect(video.getAttribute('src')).toMatch(/^blob:/)
  })

  it('steps a video by 1/30 second with the arrow keys', async () => {
    await render([media('v', 1, { kind: 'video' })])
    const video = query<HTMLVideoElement>('video')!
    let time = 1
    Object.defineProperty(video, 'currentTime', { get: () => time, set: (value: number) => (time = value) })
    video.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    expect(time).toBeCloseTo(1 + 1 / 30)
    video.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    video.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    expect(time).toBeCloseTo(1 - 1 / 30)
  })

  it('does not step before zero', async () => {
    await render([media('v', 1, { kind: 'video' })])
    const video = query<HTMLVideoElement>('video')!
    let time = 0
    Object.defineProperty(video, 'currentTime', { get: () => time, set: (value: number) => (time = value) })
    video.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    expect(time).toBe(0)
  })

  it('toggles playback with Space', async () => {
    await render([media('v', 1, { kind: 'video' })])
    const video = query<HTMLVideoElement>('video')!
    Object.defineProperty(video, 'paused', { value: true, configurable: true })
    video.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1)
  })

  it('explains the reason and does not start annotating when the video frame is unavailable', async () => {
    videoSize = { width: 0, height: 0 }
    await render([media('v', 1, { kind: 'video' })])
    await click(button('このフレームに書き込む'))
    expect(document.body.textContent).toContain('フレームを取り出せませんでした')
    expect(query('[aria-label="書き込みツール"]')).toBeNull()
  })

  it('starts annotating a video frame at its native size', async () => {
    await render([media('v', 1, { kind: 'video' })])
    await click(button('このフレームに書き込む'))
    expect(query('[role="toolbar"]')).not.toBeNull()
    expect(query<HTMLCanvasElement>('canvas[aria-label="書き込み用のキャンバス"]')!.width).toBe(640)
  })
})

describe('compare', () => {
  it('shows two items side by side and hides the annotate button', async () => {
    await render([media('a', 1), media('b', 2)])
    await click(button('並べて比較'))
    expect(document.body.querySelectorAll('.compare-cell')).toHaveLength(2)
    expect(document.body.querySelectorAll('img[src^="blob:"]').length).toBeGreaterThanOrEqual(2)
    expect(document.body.textContent).toContain('比較中は書き込めません')
    expect(button('書き込む')).toBeUndefined()
  })

  it('disables compare when there are fewer than two items', async () => {
    await render([media('a', 1)])
    expect((button('並べて比較') as HTMLButtonElement).disabled).toBe(true)
  })

  it('returns to a single view where annotating is possible', async () => {
    await render([media('a', 1), media('b', 2)])
    await click(button('並べて比較'))
    await click(document.body.querySelectorAll<HTMLElement>('.cell-head button')[1]!)
    expect(document.body.querySelectorAll('.compare-cell')).toHaveLength(0)
    expect(button('書き込む')).toBeDefined()
  })

  it('syncs play and seek between two videos when the checkbox is on', async () => {
    await render([media('v1', 1, { kind: 'video' }), media('v2', 2, { kind: 'video' })])
    await click(button('並べて比較'))
    const [left, right] = [...document.body.querySelectorAll<HTMLVideoElement>('video')]
    let leftTime = 0
    let rightTime = 0
    Object.defineProperty(left!, 'currentTime', { get: () => leftTime, set: (v: number) => (leftTime = v) })
    Object.defineProperty(right!, 'currentTime', { get: () => rightTime, set: (v: number) => (rightTime = v) })
    Object.defineProperty(right!, 'paused', { value: true, configurable: true })
    leftTime = 1.5
    left!.dispatchEvent(new Event('seeked'))
    expect(rightTime).toBe(1.5)
    left!.dispatchEvent(new Event('play'))
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled()
  })

  it('does not sync when the checkbox is off', async () => {
    await render([media('v1', 1, { kind: 'video' }), media('v2', 2, { kind: 'video' })])
    await click(button('並べて比較'))
    const checkbox = query<HTMLInputElement>('.sync input')!
    checkbox.click()
    await vi.advanceTimersByTimeAsync(0)
    flushSync()
    const [left, right] = [...document.body.querySelectorAll<HTMLVideoElement>('video')]
    let rightTime = 0
    Object.defineProperty(right!, 'currentTime', { get: () => rightTime, set: (v: number) => (rightTime = v) })
    Object.defineProperty(left!, 'currentTime', { get: () => 2 })
    left!.dispatchEvent(new Event('seeked'))
    expect(rightTime).toBe(0)
  })
})
