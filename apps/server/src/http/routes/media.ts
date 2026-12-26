import fs from 'node:fs'
import { Readable } from 'node:stream'
import type { Context, Hono } from 'hono'
import {
  API_PATHS,
  type CreateAnnotationRequest,
  type CreateAnnotationResponse,
  type CreateTaskFeedbackResponse,
  type ListMediaResponse,
  type ListTaskAnnotationsResponse,
  type UploadAnnotationImageResponse,
  type Stroke,
} from '@soma-kanban/shared'
import { openWithin, OutsideRootError } from '../../review/safe-open.js'
import { AnnotationImageRejectedError, FeedbackError } from '../../review/index.js'
import type { ImageSource } from '../../attachments/spool.js'
import { UnsafePathError } from '../../review/safe-dir.js'
import type { AppServices } from '../../services.js'
import type { AppEnv } from '../app.js'
import {
  ApiRequestError, badRequest, checkString, created, enumField, found, idField, isRecord, notFound, pathId,
  readJsonBody, requireRecord, stringField,
} from './validate.js'

const MAX_COMMENT_LENGTH = 10_000
const MAX_IMAGE_ID_LENGTH = 64
const MAX_STROKES = 2_000
const MAX_POINTS_PER_STROKE = 50_000
const MAX_STROKE_TEXT_LENGTH = 2_000
const MAX_COLOR_LENGTH = 64
const MAX_STROKE_WIDTH = 1_000
const STROKE_TOOLS = ['pen', 'arrow', 'rect', 'text'] as const

const FIXED_UNSAFE_DIR_MESSAGE = '.soma/feedback を安全に用意できません'

function finiteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw badRequest(`${label} は有限の数値にしてください`)
  return value
}

function parseStroke(value: unknown, index: number): Stroke {
  const label = `strokes[${index}]`
  const raw = requireRecord(value, label)
  const tool = enumField(raw, 'tool', STROKE_TOOLS)
  const color = stringField(raw, 'color', { min: 1, max: MAX_COLOR_LENGTH })
  const width = finiteNumber(raw.width, `${label}.width`)
  if (width < 0 || width > MAX_STROKE_WIDTH) throw badRequest(`${label}.width が範囲外です`)
  if (!Array.isArray(raw.points) || raw.points.length > MAX_POINTS_PER_STROKE) {
    throw badRequest(`${label}.points は ${MAX_POINTS_PER_STROKE} 件までの配列にしてください`)
  }
  const points = raw.points.map((point: unknown, pointIndex) => {
    if (!isRecord(point)) throw badRequest(`${label}.points[${pointIndex}] はオブジェクトにしてください`)
    return { x: finiteNumber(point.x, `${label}.points.x`), y: finiteNumber(point.y, `${label}.points.y`) }
  })
  const text = raw.text === undefined ? undefined : checkString(raw.text, `${label}.text`, { max: MAX_STROKE_TEXT_LENGTH, allowNul: true })
  return { tool, color, width, points, ...(text !== undefined && { text }) }
}

function parseAnnotationRequest(body: Record<string, unknown>): CreateAnnotationRequest {
  const mediaId = idField(body, 'mediaId')
  const comment = stringField(body, 'comment', { max: MAX_COMMENT_LENGTH })
  const renderedImageId = stringField(body, 'renderedImageId', { min: 1, max: MAX_IMAGE_ID_LENGTH })
  if (!Array.isArray(body.strokes) || body.strokes.length > MAX_STROKES) {
    throw badRequest(`strokes は ${MAX_STROKES} 件までの配列にしてください`)
  }
  const strokes = body.strokes.map(parseStroke)
  let frameMs: number | undefined
  if (body.frameMs !== undefined) {
    frameMs = finiteNumber(body.frameMs, 'frameMs')
    if (frameMs < 0) throw badRequest('frameMs は 0 以上にしてください')
  }
  return { mediaId, ...(frameMs !== undefined && { frameMs }), renderedImageId, strokes, comment }
}

type ByteRange = { start: number; end: number } | 'unsatisfiable' | undefined

/** `bytes=a-b` / `bytes=a-` / `bytes=-n` の単一範囲だけ扱う（動画のシークに必要な範囲）。複数範囲・不正な値は全体を返す */
function parseRange(header: string | undefined, size: number): ByteRange {
  const match = header === undefined ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (match[1] === '' && match[2] === '')) return undefined
  let start: number
  let end: number
  if (match[1] === '') {
    const suffix = Number(match[2])
    start = Math.max(size - suffix, 0)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) return 'unsatisfiable'
  return { start, end }
}

/** 中身がエージェントやゲーム由来で信頼できないので、ブラウザに解釈・実行させない */
const MEDIA_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': 'sandbox',
  'Cache-Control': 'private, no-store',
  'Accept-Ranges': 'bytes',
} as const

async function serveMediaFile(c: Context<AppEnv>, services: AppServices, mediaId: string): Promise<Response> {
  const { media } = services
  const resolved = media.resolveMediaFile(mediaId)
  if (!resolved) throw notFound('メディア')
  let handle
  try {
    // resolveMediaFile の確認から open までの間に差し替えられても、途中の symlink は拒否される
    handle = await openWithin(resolved.path, fs.constants.O_RDONLY, media.mediaRoot)
  } catch (error) {
    if (!(error instanceof OutsideRootError) && (error as NodeJS.ErrnoException).code !== 'ELOOP') {
      console.error('[media] failed to open media file:', (error as NodeJS.ErrnoException).code ?? 'unknown')
    }
    throw notFound('メディア')
  }
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw notFound('メディア')
    const range = parseRange(c.req.header('range'), stat.size)
    if (range === 'unsatisfiable') {
      await handle.close()
      return new Response(null, {
        status: 416,
        headers: { ...MEDIA_HEADERS, 'Content-Range': `bytes */${stat.size}` },
      })
    }
    const start = range?.start ?? 0
    const end = range?.end ?? Math.max(stat.size - 1, 0)
    const length = stat.size === 0 ? 0 : end - start + 1
    if (c.req.method === 'HEAD') {
      // 本文は読まない。ストリームを作らないと handle は誰も閉じず GC 任せ（DEP0137）になるので、ここで閉じる
      await handle.close()
      return new Response(null, {
        status: range ? 206 : 200,
        headers: {
          ...MEDIA_HEADERS,
          'Content-Type': resolved.contentType,
          'Content-Length': String(length),
          ...(range && { 'Content-Range': `bytes ${start}-${end}/${stat.size}` }),
        },
      })
    }
    // ストリームが閉じる（完了・中断）と handle も閉じる
    const stream = handle.createReadStream({ start, end, autoClose: true })
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: range ? 206 : 200,
      headers: {
        ...MEDIA_HEADERS,
        'Content-Type': resolved.contentType,
        'Content-Length': String(length),
        ...(range && { 'Content-Range': `bytes ${start}-${end}/${stat.size}` }),
      },
    })
  } catch (error) {
    await handle.close().catch(() => undefined)
    throw error
  }
}

function toApiError(error: unknown): unknown {
  if (error instanceof FeedbackError) {
    // FeedbackService のメッセージは固定文言（パスを含めない作り）なのでそのまま返してよい
    if (error.code === 'not_found') return new ApiRequestError(404, 'not_found', error.message)
    if (error.code === 'session_not_running') return new ApiRequestError(409, 'session_not_running', error.message)
    return badRequest(error.message)
  }
  if (error instanceof AnnotationImageRejectedError) {
    return badRequest(error.reason === 'empty' ? '画像が空です' : 'PNG の画像だけ送れます')
  }
  // safe-dir 由来のエラーは fs のメッセージに絶対パスを含み得る。固定文言に置き換える
  if (error instanceof UnsafePathError) return badRequest(FIXED_UNSAFE_DIR_MESSAGE)
  return error
}

export function registerMediaRoutes(app: Hono<AppEnv>, services: AppServices): void {
  const { store, feedback, annotationImages } = services

  app.get(API_PATHS.taskMedia(':id'), (c) => {
    const task = found(store.tasks.get(pathId(c, 'タスク')), 'タスク')
    return c.json<ListMediaResponse>({ media: store.media.list({ taskId: task.id }) })
  })

  app.get(API_PATHS.taskAnnotations(':id'), (c) => {
    const task = found(store.tasks.get(pathId(c, 'タスク')), 'タスク')
    return c.json<ListTaskAnnotationsResponse>({ annotations: store.annotations.listSentByTask(task.id) })
  })

  app.get(API_PATHS.mediaFile(':id'), (c) => serveMediaFile(c, services, pathId(c, 'メディア')))

  app.post(API_PATHS.taskFeedback(':id'), async (c) => {
    const taskId = pathId(c, 'タスク')
    const comment = stringField(await readJsonBody(c), 'comment', { max: MAX_COMMENT_LENGTH })
    try {
      const { instruction, startedSessionId } = await feedback.sendText(taskId, comment)
      return created(c, { instruction, ...(startedSessionId && { startedSessionId }) } satisfies CreateTaskFeedbackResponse)
    } catch (error) {
      throw toApiError(error)
    }
  })

  // 本文は生の PNG。サイズの上限は設けず（app.ts の UNLIMITED_BODY_ROUTES）、ストリームのままディスクへ書く
  app.post(API_PATHS.annotationImages, async (c) => {
    try {
      const imageId = await annotationImages.save((c.req.raw.body as ImageSource | null) ?? Buffer.alloc(0))
      return created(c, { imageId } satisfies UploadAnnotationImageResponse)
    } catch (error) {
      throw toApiError(error)
    }
  })

  app.post(API_PATHS.annotations, async (c) => {
    const request = parseAnnotationRequest(await readJsonBody(c))
    try {
      const { annotation, startedSessionId } = await feedback.send(request)
      return created(c, { annotation, ...(startedSessionId && { startedSessionId }) } satisfies CreateAnnotationResponse)
    } catch (error) {
      throw toApiError(error)
    }
  })
}
