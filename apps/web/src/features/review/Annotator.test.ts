import type { Annotation, CreateAnnotationRequest } from '@soma-kanban/shared'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../lib/api/client'
import Annotator from './Annotator.svelte'
import { installFakeCanvas, pointer, stubRect } from './test-support'

const ANNOTATION: Annotation = { id: 'ann-1', mediaId: 'm-1', strokes: [], comment: '', renderedPath: '.soma/feedback/ann-1.png' }

let component: ReturnType<typeof mount> | undefined

beforeEach(() => {
  vi.useFakeTimers()
  installFakeCanvas()
})
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function render(options: { frameMs?: number; createAnnotation?: (request: CreateAnnotationRequest) => Promise<Annotation> } = {}) {
  const createAnnotation = vi.fn(options.createAnnotation ?? (async () => ANNOTATION))
  const uploadAnnotationImage = vi.fn(async (_png: Blob) => 'img-1')
  const onSent = vi.fn()
  const onClose = vi.fn()
  const source = document.createElement('canvas')
  component = mount(Annotator, {
    target: document.body,
    props: {
      target: { mediaId: 'm-1', frameMs: options.frameMs, source, width: 640, height: 360 },
      api: { createAnnotation, uploadAnnotationImage },
      onSent,
      onClose,
    },
  })
  flushSync()
  const canvas = document.body.querySelector<HTMLCanvasElement>('canvas[aria-label="書き込み用のキャンバス"]')!
  // 640x360 の画像を半分の大きさ（320x180）で、画面の (100, 50) に表示している想定
  stubRect(canvas, { left: 100, top: 50, width: 320, height: 180 })
  return { createAnnotation, uploadAnnotationImage, onSent, onClose, canvas }
}

const button = (name: string) =>
  [...document.body.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name || b.textContent?.trim() === name) as HTMLButtonElement
const textarea = () => document.body.querySelector('textarea')!
const flush = async () => {
  await vi.runAllTimersAsync()
  flushSync()
}
const key = (k: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init }))
function type(element: HTMLTextAreaElement | HTMLInputElement, value: string): void {
  element.value = value
  element.dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
}

function drag(canvas: Element, from: [number, number], to: [number, number]): void {
  pointer('pointerdown', canvas, ...from)
  pointer('pointermove', canvas, ...to)
  pointer('pointerup', canvas, ...to)
  flushSync()
}

async function sentRequest(createAnnotation: ReturnType<typeof vi.fn>): Promise<CreateAnnotationRequest> {
  await flush()
  return createAnnotation.mock.calls[0]![0] as CreateAnnotationRequest
}

describe('toolbar accessibility', () => {
  it('is a toolbar whose tool buttons have names and aria-pressed', () => {
    render()
    expect(document.body.querySelector('[role="toolbar"]')).not.toBeNull()
    for (const name of ['ペン', '矢印', '矩形', 'テキスト', '取り消し', 'やり直し', 'すべて消す']) {
      expect(button(name), name).toBeDefined()
    }
    expect(button('ペン').getAttribute('aria-pressed')).toBe('true')
    expect(button('矢印').getAttribute('aria-pressed')).toBe('false')
  })

  it('switches tools with P, A, R and T', () => {
    render()
    for (const [k, name] of [['a', '矢印'], ['r', '矩形'], ['t', 'テキスト'], ['p', 'ペン']] as const) {
      key(k)
      flushSync()
      expect(button(name).getAttribute('aria-pressed'), name).toBe('true')
    }
  })

  it('offers six colors with red as the default and three widths', () => {
    render()
    const colors = [...document.body.querySelectorAll('[aria-label^="色:"]')]
    expect(colors).toHaveLength(6)
    expect(button('色: 赤').getAttribute('aria-pressed')).toBe('true')
    expect(document.body.querySelectorAll('[aria-label^="太さ:"]')).toHaveLength(3)
  })
})

describe('drawing', () => {
  it('converts pointer positions on a shrunk canvas into original pixels', async () => {
    const { canvas, createAnnotation } = render()
    key('r')
    drag(canvas, [120, 60], [220, 110]) // 表示 (20,10)→(120,60) = 元 (40,20)→(240,120)
    button('赤ペンを添えて差し戻す').click()
    const { strokes } = await sentRequest(createAnnotation)
    expect(strokes).toHaveLength(1)
    expect(strokes[0]).toMatchObject({ tool: 'rect', points: [{ x: 40, y: 20 }, { x: 240, y: 120 }] })
  })

  it('draws a dot from a single click with the pen', async () => {
    const { canvas, createAnnotation } = render()
    pointer('pointerdown', canvas, 200, 100)
    pointer('pointerup', canvas, 200, 100)
    flushSync()
    button('赤ペンを添えて差し戻す').click()
    const { strokes } = await sentRequest(createAnnotation)
    expect(strokes[0]).toMatchObject({ tool: 'pen', points: [{ x: 200, y: 100 }] })
  })

  it('thins freehand points that are too close together', async () => {
    const { canvas, createAnnotation } = render()
    pointer('pointerdown', canvas, 200, 100)
    for (let i = 1; i <= 5; i++) pointer('pointermove', canvas, 200 + i * 0.1, 100) // 表示上 1px 未満の動き
    pointer('pointermove', canvas, 260, 100)
    pointer('pointerup', canvas, 260, 100)
    flushSync()
    button('赤ペンを添えて差し戻す').click()
    const { strokes } = await sentRequest(createAnnotation)
    expect(strokes[0]!.points).toHaveLength(2)
    expect(strokes[0]!.points.at(-1)).toEqual({ x: 320, y: 100 })
  })

  it('discards arrows and rectangles that are only a stray click', async () => {
    const { canvas, createAnnotation } = render()
    key('a')
    drag(canvas, [200, 100], [201, 100])
    button('赤ペンを添えて差し戻す').click()
    expect((await sentRequest(createAnnotation)).strokes).toEqual([])
  })

  it('uses the selected color and a width scaled to the image size', async () => {
    const { canvas, createAnnotation } = render()
    button('色: 青').click()
    button('太さ: 太').click()
    flushSync()
    drag(canvas, [120, 60], [220, 110])
    button('赤ペンを添えて差し戻す').click()
    const { strokes } = await sentRequest(createAnnotation)
    expect(strokes[0]!.color).toBe('#2a6df4')
    expect(strokes[0]!.width).toBe(10)
  })

  it('ignores drawing while locked after a send starts', async () => {
    const { canvas } = render({ createAnnotation: () => new Promise(() => undefined) })
    button('赤ペンを添えて差し戻す').click()
    flushSync()
    drag(canvas, [120, 60], [220, 110])
    expect(button('取り消し').disabled).toBe(true)
  })
})

describe('text tool', () => {
  it('adds text where clicked on Enter', async () => {
    const { canvas, createAnnotation } = render()
    key('t')
    pointer('pointerdown', canvas, 120, 70)
    pointer('pointerup', canvas, 120, 70)
    flushSync()
    const input = document.body.querySelector<HTMLInputElement>('input[aria-label="書く文字"], input[aria-label="書き込む文字"]')!
    type(input, '遅い')
    key('Enter', {}, input)
    flushSync()
    button('赤ペンを添えて差し戻す').click()
    const { strokes } = await sentRequest(createAnnotation)
    expect(strokes[0]).toMatchObject({ tool: 'text', text: '遅い', points: [{ x: 40, y: 40 }] })
  })

  it('cancels on Escape and does not send the Enter to the form', async () => {
    const { canvas, createAnnotation } = render()
    key('t')
    pointer('pointerdown', canvas, 120, 70)
    pointer('pointerup', canvas, 120, 70)
    flushSync()
    const input = document.body.querySelector<HTMLInputElement>('input.text-input')!
    type(input, '消える')
    key('Escape', {}, input)
    flushSync()
    expect(document.body.querySelector('input.text-input')).toBeNull()
    expect(createAnnotation).not.toHaveBeenCalled()
    button('赤ペンを添えて差し戻す').click()
    expect((await sentRequest(createAnnotation)).strokes).toEqual([])
  })
})

describe('undo and redo', () => {
  it('undoes with Ctrl+Z, redoes with Ctrl+Shift+Z and clears with a button that undo restores', async () => {
    const { canvas, createAnnotation } = render()
    key('r')
    drag(canvas, [120, 60], [220, 110])
    drag(canvas, [130, 70], [230, 120])
    key('z', { ctrlKey: true })
    flushSync()
    expect(button('やり直し').disabled).toBe(false)
    key('z', { ctrlKey: true, shiftKey: true })
    flushSync()
    expect(button('やり直し').disabled).toBe(true)
    button('すべて消す').click()
    flushSync()
    expect(button('すべて消す').disabled).toBe(true)
    key('z', { metaKey: true })
    flushSync()
    button('赤ペンを添えて差し戻す').click()
    expect((await sentRequest(createAnnotation)).strokes).toHaveLength(2)
  })

  it('drops the redo history when drawing after an undo', () => {
    const { canvas } = render()
    key('r')
    drag(canvas, [120, 60], [220, 110])
    key('z', { ctrlKey: true })
    flushSync()
    drag(canvas, [130, 70], [230, 120])
    expect(button('やり直し').disabled).toBe(true)
  })

  it('leaves Ctrl+Z to the comment field while typing there', () => {
    const { canvas } = render()
    key('r')
    drag(canvas, [120, 60], [220, 110])
    const event = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })
    textarea().dispatchEvent(event)
    flushSync()
    expect(event.defaultPrevented).toBe(false)
    expect(button('取り消し').disabled).toBe(false)
  })
})

describe('sending', () => {
  it('sends mediaId, frameMs, the rendered PNG, strokes and the comment', async () => {
    const { canvas, createAnnotation, uploadAnnotationImage } = render({ frameMs: 1500 })
    key('r')
    drag(canvas, [120, 60], [220, 110])
    type(textarea(), '  弾が遅い  ')
    button('赤ペンを添えて差し戻す').click()
    const request = await sentRequest(createAnnotation)
    expect(request).toMatchObject({ mediaId: 'm-1', frameMs: 1500, comment: '弾が遅い' })
    // 画像は JSON に載せず、先に送って受け取った ID を差し戻しに渡す
    expect(uploadAnnotationImage).toHaveBeenCalledOnce()
    expect(request.renderedImageId).toBe('img-1')
    expect(request.strokes).toHaveLength(1)
  })

  it('omits frameMs for images', async () => {
    const { createAnnotation } = render()
    button('赤ペンを添えて差し戻す').click()
    expect('frameMs' in (await sentRequest(createAnnotation))).toBe(false)
  })

  it('can send the original image with no strokes and no comment', async () => {
    const { createAnnotation } = render()
    expect(document.body.textContent).toContain('コメントなしで送ります')
    button('赤ペンを添えて差し戻す').click()
    expect(await sentRequest(createAnnotation)).toMatchObject({ strokes: [], comment: '' })
  })

  it('shows the remaining characters out of 2000', () => {
    render()
    type(textarea(), 'あいう')
    expect(document.body.textContent).toContain('残り 1997 文字')
    expect(textarea().maxLength).toBe(2000)
  })

  it('prevents a double send while one is in flight', async () => {
    const { createAnnotation } = render({ createAnnotation: () => new Promise(() => undefined) })
    const submit = button('赤ペンを添えて差し戻す')
    submit.click()
    submit.click()
    key('Enter', { ctrlKey: true }, textarea())
    await flush()
    expect(createAnnotation).toHaveBeenCalledTimes(1)
    expect(button('送信中…').disabled).toBe(true)
  })

  it('sends with Ctrl+Enter or Cmd+Enter in the comment field', async () => {
    const { createAnnotation } = render()
    key('Enter', { metaKey: true }, textarea())
    await flush()
    expect(createAnnotation).toHaveBeenCalledTimes(1)
  })

  it('does not send on Enter alone', async () => {
    const { createAnnotation } = render()
    key('Enter', {}, textarea())
    await flush()
    expect(createAnnotation).not.toHaveBeenCalled()
  })

  it('on success shows the message, clears strokes and comment, and calls onSent', async () => {
    const { canvas, onSent } = render()
    key('r')
    drag(canvas, [120, 60], [220, 110])
    type(textarea(), 'ここ')
    button('赤ペンを添えて差し戻す').click()
    await flush()
    expect(document.body.textContent).toContain('送りました。カードを In Progress に戻しました')
    expect(textarea().value).toBe('')
    expect(button('すべて消す').disabled).toBe(true)
    expect(onSent).toHaveBeenCalledWith(ANNOTATION)
  })

  it('explains session_not_running and keeps strokes and comment', async () => {
    const { canvas, onSent } = render({
      createAnnotation: async () => {
        throw new ApiError('session_not_running', 409, 'no session')
      },
    })
    key('r')
    drag(canvas, [120, 60], [220, 110])
    type(textarea(), '直して')
    button('赤ペンを添えて差し戻す').click()
    await flush()
    expect(document.body.querySelector('[role="alert"]')!.textContent).toBe(
      '動いているセッションがありません。ターミナルでセッションを開始してから、もう一度送ってください',
    )
    expect(textarea().value).toBe('直して')
    expect(button('すべて消す').disabled).toBe(false)
    expect(onSent).not.toHaveBeenCalled()
    expect(button('赤ペンを添えて差し戻す').disabled).toBe(false)
  })

  it.each(['not_found', 'bad_request', 'internal_error'] as const)('shows the server message for %s and keeps the work', async (code) => {
    const { canvas } = render({
      createAnnotation: async () => {
        throw new ApiError(code, 400, `サーバの説明 ${code}`)
      },
    })
    key('r')
    drag(canvas, [120, 60], [220, 110])
    type(textarea(), 'コメント')
    button('赤ペンを添えて差し戻す').click()
    await flush()
    expect(document.body.querySelector('[role="alert"]')!.textContent).toBe(`サーバの説明 ${code}`)
    expect(textarea().value).toBe('コメント')
    expect(button('取り消し').disabled).toBe(false)
  })
})
