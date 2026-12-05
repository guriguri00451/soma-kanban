import type { Annotation, ApiErrorCode, Media, Stroke } from '@soma-kanban/shared'
import type { MockServer } from './mock-api'
import { MOCK_VIDEO_MP4_BASE64 } from './mock-video-data'

/**
 * `?mock#/review/t-7` `#/review/t-8` 用。メディアのファイル取得と赤ペン送信だけを受ける。
 * canvas / MediaRecorder に頼らない（同期に作れ、Safari でも動く）。panel=review の mock-review とは独立。
 */
const BASE_TIME = Date.parse('2026-01-01T09:00:00.000Z')
const REVIEW_TASK_ID = 't-7'
const VIDEO_TASK_ID = 't-8'

function gameScreenSvg(width: number, height: number, hue: number, label: string): Blob {
  const stars = Array.from({ length: 40 }, (_, i) => {
    const x = (i * 197 + hue) % width
    const y = (i * 89 + hue * 3) % height
    return `<rect x="${x}" y="${y}" width="3" height="3" fill="#fff"/>`
  }).join('')
  const unit = Math.min(width, height) / 12
  const enemies = Array.from({ length: 12 }, (_, i) => {
    const x = width * 0.15 + (i % 4) * unit * 2.2
    const y = height * 0.12 + Math.floor(i / 4) * unit * 1.6
    return `<rect x="${x}" y="${y}" width="${unit * 1.4}" height="${unit * 0.8}" fill="hsl(${(hue + i * 25) % 360} 80% 65%)"/>`
  }).join('')
  const shipX = width / 2
  const shipY = height * 0.82
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0b1030"/><stop offset="1" stop-color="hsl(${hue} 45% 22%)"/></linearGradient></defs>
<rect width="${width}" height="${height}" fill="url(#sky)"/>${stars}${enemies}
<polygon points="${shipX - unit},${shipY + unit} ${shipX + unit},${shipY + unit} ${shipX},${shipY - unit}" fill="#7dd3fc"/>
<text x="${unit * 0.6}" y="${unit * 1.2}" font-family="monospace" font-size="${unit * 0.9}" font-weight="bold" fill="#e6e9ee">${label}</text>
</svg>`
  return new Blob([svg], { type: 'image/svg+xml' })
}

function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const failure = (status: number, code: ApiErrorCode, message: string) => json(status, { error: { code, message } })

export function installMediaMock(server: MockServer): void {
  const files = new Map<string, Blob>()
  const media: Media[] = []
  const add = (id: string, taskId: string, kind: Media['kind'], source: Media['source'], blob: Blob) => {
    files.set(id, blob)
    media.push({ id, taskId, kind, source, path: `review/${id}`, createdAt: new Date(BASE_TIME + media.length * 60_000).toISOString() })
  }
  // 横長（16:9）と縦長（9:16）。一覧は新しい順なので、先に足した横長が下に並ぶ
  add('m-1', REVIEW_TASK_ID, 'image', 'capture', gameScreenSvg(1280, 720, 260, 'STAGE 1 (landscape)'))
  add('m-2', REVIEW_TASK_ID, 'image', 'agent', gameScreenSvg(720, 1280, 170, 'STAGE 2'))
  add('m-3', VIDEO_TASK_ID, 'video', 'capture', new Blob([decodeBase64(MOCK_VIDEO_MP4_BASE64)], { type: 'video/mp4' }))
  // fixtures の m-1 はファイルを持たないので、同じ id ごと置き換える
  server.state.media = media

  const annotations: Annotation[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), location.href)
    const method = (init?.method ?? 'GET').toUpperCase()
    const fileMatch = /^\/api\/media\/([^/]+)\/file$/.exec(url.pathname)
    if (method === 'GET' && fileMatch) {
      const blob = files.get(decodeURIComponent(fileMatch[1]!))
      return blob ? new Response(blob, { headers: { 'content-type': blob.type } }) : failure(404, 'not_found', `メディア ${fileMatch[1]} が見つかりません`)
    }
    if (method === 'POST' && url.pathname === '/api/annotations') {
      const body = JSON.parse(String(init?.body)) as { mediaId: string; frameMs?: number; strokes: Stroke[]; comment: string }
      if (!files.has(body.mediaId)) return failure(404, 'not_found', `メディア ${body.mediaId} が見つかりません`)
      const annotation: Annotation = {
        id: `ann-${annotations.length + 1}`,
        mediaId: body.mediaId,
        ...(body.frameMs !== undefined ? { frameMs: body.frameMs } : {}),
        strokes: body.strokes,
        comment: body.comment,
        renderedPath: `.soma/feedback/ann-${annotations.length + 1}.png`,
        sentAt: new Date().toISOString(),
      }
      annotations.push(annotation)
      return json(201, { annotation })
    }
    return original(input, init)
  }) as typeof fetch
}
