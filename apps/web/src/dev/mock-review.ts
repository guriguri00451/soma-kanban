import type { Annotation, ApiErrorCode, Media, Stroke } from '@soma-kanban/shared'
import type { MockServer } from './mock-api'

/**
 * レビュー画面（?mock&panel=review）用のモック。mock-api の fetch を包んで、
 * メディアのファイルと赤ペンの送信だけをここで受ける（他は mock-api にそのまま渡す）。
 * 画像はゲーム画面を模した canvas、動画は captureStream + MediaRecorder で作る（使えなければ動画なし）。
 */
const SIZE = { width: 1280, height: 720 }
const BASE_TIME = Date.parse('2026-01-01T09:00:00.000Z')
const VIDEO_SECONDS = 2
const REVIEW_TASK_ID = 't-7'
const FAILING_TASK_ID = 't-8'

function drawGameScreen(ctx: CanvasRenderingContext2D, variant: number, frame = 0): void {
  const { width, height } = SIZE
  const sky = ctx.createLinearGradient(0, 0, 0, height)
  sky.addColorStop(0, '#0b1030')
  sky.addColorStop(1, ['#27205a', '#12384a', '#4a1f3d'][variant % 3]!)
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, width, height)

  ctx.fillStyle = '#ffffff'
  for (let i = 0; i < 90; i++) {
    const x = (i * 197 + variant * 53) % width
    const y = (i * 89 + frame * 3) % height
    ctx.fillRect(x, y, 2 + (i % 3), 2 + (i % 3))
  }

  const enemyColors = ['#ff5d73', '#ffb347', '#7ee081']
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 6; col++) {
      const x = 260 + col * 130 + Math.sin((frame + col * 8) / 12) * 18
      const y = 90 + row * 80 + variant * 14
      ctx.fillStyle = enemyColors[row]!
      ctx.fillRect(x, y, 64, 36)
      ctx.fillStyle = '#0b1030'
      ctx.fillRect(x + 12, y + 10, 10, 10)
      ctx.fillRect(x + 42, y + 10, 10, 10)
    }
  }

  const shipX = 560 + variant * 70 + Math.sin(frame / 14) * 40
  ctx.fillStyle = '#7dd3fc'
  ctx.beginPath()
  ctx.moveTo(shipX, 600)
  ctx.lineTo(shipX + 80, 600)
  ctx.lineTo(shipX + 40, 530)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = '#fde047'
  ctx.fillRect(shipX + 36, 470 - (frame % 40) * 3, 8, 28)

  ctx.fillStyle = '#e6e9ee'
  ctx.font = 'bold 36px monospace'
  ctx.fillText(`SCORE ${String(1200 + variant * 450).padStart(6, '0')}`, 32, 56)
  ctx.fillText(`STAGE ${variant + 1}`, width - 220, 56)
}

function canvasOf(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas')
  canvas.width = SIZE.width
  canvas.height = SIZE.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('canvas を使えないため、モックの画像を作れません')
  return { canvas, ctx }
}

function makeImage(variant: number): Promise<Blob> {
  const { canvas, ctx } = canvasOf()
  drawGameScreen(ctx, variant)
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('モック画像の PNG 変換に失敗しました'))), 'image/png'),
  )
}

/** 使えない環境（Safari 等）では undefined を返し、動画なしで続ける */
async function makeVideo(): Promise<Blob | undefined> {
  if (typeof MediaRecorder === 'undefined') return undefined
  try {
    const { canvas, ctx } = canvasOf()
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: 'video/webm' })
    const chunks: Blob[] = []
    recorder.ondataavailable = (event) => chunks.push(event.data)
    const finished = new Promise<void>((resolve) => (recorder.onstop = () => resolve()))
    recorder.start()
    const startedAt = performance.now()
    await new Promise<void>((resolve) => {
      const tick = (now: number) => {
        drawGameScreen(ctx, 1, Math.round((now - startedAt) / 16))
        if (now - startedAt < VIDEO_SECONDS * 1000) requestAnimationFrame(tick)
        else resolve()
      }
      requestAnimationFrame(tick)
    })
    recorder.stop()
    await finished
    return new Blob(chunks, { type: 'video/webm' })
  } catch (error) {
    console.warn('モックの動画を作れなかったので、動画なしで続けます', error)
    return undefined
  }
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const failure = (status: number, code: ApiErrorCode, message: string) => json(status, { error: { code, message } })

export interface ReviewMock {
  annotations: Annotation[]
}

export async function installReviewMock(server: MockServer): Promise<ReviewMock> {
  const files = new Map<string, Blob>()
  const media: Media[] = []
  const add = (id: string, taskId: string, kind: Media['kind'], source: Media['source'], blob: Blob) => {
    files.set(id, blob)
    media.push({ id, taskId, kind, source, path: `review/${id}`, createdAt: new Date(BASE_TIME + media.length * 60_000).toISOString() })
  }

  const images = await Promise.all([0, 1, 2].map(makeImage))
  const video = await makeVideo()
  images.forEach((blob, index) => add(`rv-${index + 1}`, REVIEW_TASK_ID, 'image', index === 1 ? 'agent' : 'capture', blob))
  if (video) add('rv-video', REVIEW_TASK_ID, 'video', 'capture', video)
  add('rv-fail-1', FAILING_TASK_ID, 'image', 'capture', images[0]!)
  add('rv-fail-2', FAILING_TASK_ID, 'image', 'agent', images[1]!)

  // fixtures の既存メディアはファイルを持たないので、置き換える
  server.state.media = media

  const result: ReviewMock = { annotations: [] }
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), location.href)
    const method = (init?.method ?? 'GET').toUpperCase()
    const fileMatch = /^\/api\/media\/([^/]+)\/file$/.exec(url.pathname)
    if (method === 'GET' && fileMatch) {
      const blob = files.get(decodeURIComponent(fileMatch[1]!))
      return blob ? new Response(blob) : failure(404, 'not_found', `メディア ${fileMatch[1]} が見つかりません`)
    }
    if (method === 'POST' && url.pathname === '/api/annotations') {
      const body = JSON.parse(String(init?.body)) as { mediaId: string; frameMs?: number; strokes: Stroke[]; comment: string }
      const target = media.find((item) => item.id === body.mediaId)
      if (!target) return failure(404, 'not_found', `メディア ${body.mediaId} が見つかりません`)
      if (target.taskId === FAILING_TASK_ID) return failure(409, 'session_not_running', '実行中のセッションがありません')
      const annotation: Annotation = {
        id: `ann-${result.annotations.length + 1}`,
        mediaId: body.mediaId,
        ...(body.frameMs !== undefined ? { frameMs: body.frameMs } : {}),
        strokes: body.strokes,
        comment: body.comment,
        renderedPath: `.soma/feedback/ann-${result.annotations.length + 1}.png`,
        sentAt: new Date().toISOString(),
      }
      result.annotations.push(annotation)
      // 合成 PNG の中身を目で確認できるよう、最後の 1 件だけ window に置く（開発専用）
      ;(globalThis as { __mockLastAnnotation?: unknown }).__mockLastAnnotation = { ...body, annotation }
      return json(201, { annotation })
    }
    return original(input, init)
  }) as typeof fetch
  return result
}
