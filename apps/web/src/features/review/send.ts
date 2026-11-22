import type { Annotation, Stroke } from '@soma-kanban/shared'
import { ApiError, type ApiClient } from '../../lib/api/client'
import { blobToBase64, renderAnnotatedPng } from './export'

export const MAX_COMMENT_LENGTH = 2000

export const MESSAGE_SESSION_NOT_RUNNING =
  '動いているセッションがありません。ターミナルでセッションを開始してから、もう一度送ってください'

export interface SendAnnotationInput {
  api: Pick<ApiClient, 'createAnnotation'>
  mediaId: string
  frameMs?: number
  source: CanvasImageSource
  width: number
  height: number
  strokes: readonly Stroke[]
  comment: string
}

/** 合成 → base64 → 送信。書き込みが 0 本でも、元の画像（動画ならそのフレーム）をそのまま送る */
export async function sendAnnotation(input: SendAnnotationInput): Promise<Annotation> {
  const blob = await renderAnnotatedPng(input.source, input.width, input.height, input.strokes)
  const renderedPngBase64 = await blobToBase64(blob)
  return input.api.createAnnotation({
    mediaId: input.mediaId,
    ...(input.frameMs !== undefined ? { frameMs: input.frameMs } : {}),
    renderedPngBase64,
    strokes: [...input.strokes],
    comment: input.comment,
  })
}

export function describeSendError(error: unknown): string {
  if (error instanceof ApiError && error.code === 'session_not_running') return MESSAGE_SESSION_NOT_RUNNING
  if (error instanceof Error) return error.message
  return String(error)
}
