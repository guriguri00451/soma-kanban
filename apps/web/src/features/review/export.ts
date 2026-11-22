import type { Stroke } from '@soma-kanban/shared'
import { drawStrokes, type DrawingContext } from './render'

/** サーバの上限（デコード後 20MB）に余裕を持たせた値 */
export const MAX_PNG_BYTES = 18 * 1024 * 1024
const SHRINK_FACTOR = 0.75
const MAX_SHRINKS = 3

export class PngTooLargeError extends Error {
  constructor(sizeBytes: number) {
    super(
      `画像が大きすぎて送れません（縮小しても ${(sizeBytes / 1024 / 1024).toFixed(1)}MB。上限は ${MAX_PNG_BYTES / 1024 / 1024}MB）。もっと小さい画像・動画で試してください`,
    )
    this.name = 'PngTooLargeError'
  }
}

type ExportContext = DrawingContext & Pick<CanvasRenderingContext2D, 'drawImage' | 'scale'>

function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('PNG への変換に失敗しました（canvas が大きすぎるか、メモリが足りません）'))
    }, 'image/png')
  })
}

async function renderOnce(
  source: CanvasImageSource,
  width: number,
  height: number,
  strokes: readonly Stroke[],
  scale: number,
): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const ctx = canvas.getContext('2d') as ExportContext | null
  if (!ctx) throw new Error('canvas の 2D コンテキストを取得できませんでした')
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  // 書き込みの座標は元画像基準なので、縮小したときは座標系ごと縮める
  ctx.scale(scale, scale)
  drawStrokes(ctx, strokes)
  return toBlob(canvas)
}

/** 元画像に書き込みを合成した PNG を作る。上限を超えたら 0.75 倍にして描き直す（最大 3 回） */
export async function renderAnnotatedPng(
  source: CanvasImageSource,
  width: number,
  height: number,
  strokes: readonly Stroke[],
): Promise<Blob> {
  let scale = 1
  let blob = await renderOnce(source, width, height, strokes, scale)
  for (let shrinks = 0; blob.size > MAX_PNG_BYTES && shrinks < MAX_SHRINKS; shrinks++) {
    scale *= SHRINK_FACTOR
    blob = await renderOnce(source, width, height, strokes, scale)
  }
  if (blob.size > MAX_PNG_BYTES) throw new PngTooLargeError(blob.size)
  return blob
}

/** `data:` 接頭辞なしの base64。btoa に巨大な文字列を渡すと固まるので FileReader を使う */
export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error(`画像の base64 変換に失敗しました: ${reader.error?.message ?? '原因不明'}`))
    reader.onload = () => {
      const result = String(reader.result)
      resolve(result.slice(result.indexOf(',') + 1))
    }
    reader.readAsDataURL(blob)
  })
}
