import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderAnnotatedPng } from './export'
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

  it('does not shrink or reject a very large PNG', async () => {
    const hugeBytes = 100 * 1024 * 1024
    canvas = installFakeCanvas([hugeBytes])
    const blob = await renderAnnotatedPng(source, 800, 600, strokes)
    expect(blob.size).toBe(hugeBytes)
    expect(canvas.blobCanvasSizes).toEqual([{ width: 800, height: 600 }])
  })

  it('rejects when the canvas context is unavailable', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    await expect(renderAnnotatedPng(source, 10, 10, [])).rejects.toThrow('2D コンテキスト')
  })
})
