import type { Annotation, CreateAnnotationRequest, TaskAnnotation } from '@soma-kanban/shared'
import type { MockServer } from './mock-api'

/** 右の列のレビュー待ち（t-7）を `?mock` で確認するためのモック。指示の履歴と、差し戻し後の列の移動を足す */
export function installTaskReviewMock(server: MockServer): void {
  const histories = new Map<string, TaskAnnotation[]>([
    ['t-7', [{ id: 'ann-past', mediaId: 'm-1', comment: '送信ボタンが右にはみ出している。幅に収めて', sentAt: '2026-01-01T08:30:00.000Z' }]],
  ])
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), location.href)
    const method = (init?.method ?? 'GET').toUpperCase()
    const match = /^\/api\/tasks\/([^/]+)\/annotations$/.exec(url.pathname)
    if (method === 'GET' && match) {
      const annotations = histories.get(decodeURIComponent(match[1]!)) ?? []
      return new Response(JSON.stringify({ annotations }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const response = await original(input, init)
    if (method === 'POST' && url.pathname === '/api/annotations' && response.ok) {
      const { mediaId, comment } = JSON.parse(String(init?.body)) as CreateAnnotationRequest
      const { annotation } = (await response.clone().json()) as { annotation: Annotation }
      const task = server.state.tasks.find((candidate) => candidate.id === server.state.media.find((m) => m.id === mediaId)?.taskId)
      if (task) {
        histories.set(task.id, [...(histories.get(task.id) ?? []), { id: `${task.id}-${annotation.id}`, mediaId, comment, sentAt: new Date().toISOString() }])
        task.column = 'in_progress'
        server.emit({ type: 'task:moved', taskId: task.id, column: 'in_progress', order: 0 })
      }
    }
    return response
  }) as typeof fetch
}
