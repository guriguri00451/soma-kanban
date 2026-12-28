import type { Stroke } from '@soma-kanban/shared'
import { drawStrokes, type DrawingContext } from './render'

type ExportContext = DrawingContext & Pick<CanvasRenderingContext2D, 'drawImage'>

function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('PNG への変換に失敗しました（canvas が大きすぎるか、メモリが足りません）'))
    }, 'image/png')
  })
}

/**
 * 元画像に書き込みを合成した PNG を作る。サイズの上限は設けない（縮小もしない）。
 * 失敗しうるのはブラウザの canvas の限界（巨大な解像度）だけで、そのときは toBlob のエラーを出す
 */
export async function renderAnnotatedPng(
  source: CanvasImageSource,
  width: number,
  height: number,
  strokes: readonly Stroke[],
): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width))
  canvas.height = Math.max(1, Math.round(height))
  const ctx = canvas.getContext('2d') as ExportContext | null
  if (!ctx) throw new Error('canvas の 2D コンテキストを取得できませんでした')
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  drawStrokes(ctx, strokes)
  return toBlob(canvas)
}
