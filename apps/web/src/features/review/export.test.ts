import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { blobToBase64, MAX_PNG_BYTES, PngTooLargeError, renderAnnotatedPng } from './export'
import { installFakeCanvas, type FakeCanvasEnvironment } from './test-support'

let canvas: FakeCanvasEnvironment
const source = document.createElement('canvas')
const strokes = [{ tool: 'rect' as const, color: '#e5322d', width: 6, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] }]

afterEach(() => vi.restoreAllMocks())

describe('renderAnnotatedPng', () => {
  it('draws the source and strokes at the original size and returns the PNG', async () => {
    canvas = installFakeCanvas([1000])
    const blob = await renderAnnotatedPng(source, 800, 600, strokes)
    expect(blob.size).toBe(1000)
    expect(canvas.blobCanvasSizes).toEqual([{ width: 800, height: 600 }])
    const ctx = [...canvas.contexts.values()][0]!
    expect(ctx.named('drawImage')[0]!.args).toEqual([source, 0, 0, 800, 600])
    expect(ctx.named('strokeRect')).toHaveLength(1)
  })

  it('redraws at 0.75x when the PNG exceeds 18MB, scaling the strokes with it', async () => {
    canvas = installFakeCanvas([MAX_PNG_BYTES + 1, 1000])
    const blob = await renderAnnotatedPng(source, 800, 600, strokes)
    expect(blob.size).toBe(1000)
    expect(canvas.blobCanvasSizes).toEqual([
      { width: 800, height: 600 },
      { width: 600, height: 450 },
    ])
    const retryContext = [...canvas.contexts.values()][1]!
    expect(retryContext.named('scale')[0]!.args).toEqual([0.75, 0.75])
  })

  it('does not shrink a PNG of exactly 18MB', async () => {
    canvas = installFakeCanvas([MAX_PNG_BYTES])
    await renderAnnotatedPng(source, 800, 600, strokes)
    expect(canvas.blobCanvasSizes).toHaveLength(1)
  })

  it('gives up with an error after shrinking three times', async () => {
    canvas = installFakeCanvas([MAX_PNG_BYTES + 1])
    await expect(renderAnnotatedPng(source, 800, 600, strokes)).rejects.toBeInstanceOf(PngTooLargeError)
    expect(canvas.blobCanvasSizes.map((size) => size.width)).toEqual([800, 600, 450, 338])
  })

  it('explains the reason in the error message', async () => {
    canvas = installFakeCanvas([MAX_PNG_BYTES + 1])
    await expect(renderAnnotatedPng(source, 800, 600, strokes)).rejects.toThrow('画像が大きすぎて送れません')
  })

  it('rejects when the canvas context is unavailable', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    await expect(renderAnnotatedPng(source, 10, 10, [])).rejects.toThrow('2D コンテキスト')
  })
})

describe('blobToBase64', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('returns base64 without the data: prefix', async () => {
    const promise = blobToBase64(new Blob(['hello'], { type: 'image/png' }))
    await vi.runAllTimersAsync()
    const encoded = await promise
    expect(encoded).toBe(btoa('hello'))
    expect(encoded).not.toContain('data:')
  })
})
