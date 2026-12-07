import type { CreateTaskFeedbackRequest, ListTaskAnnotationsResponse, TaskAnnotation } from '@soma-kanban/shared'
import type { MockServer } from './mock-api'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** 文章だけの差し戻しを `?mock` で確認するためのモック。履歴は先に登録されたモックの応答へ足す */
export function installTaskFeedbackMock(server: MockServer): void {
  const sent = new Map<string, TaskAnnotation[]>()
  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), location.href)
    const method = (init?.method ?? 'GET').toUpperCase()
    const match = /^\/api\/tasks\/([^/]+)\/(feedback|annotations)$/.exec(url.pathname)
    if (!match) return original(input, init)
    const taskId = decodeURIComponent(match[1]!)
    const entries = sent.get(taskId) ?? []
    if (method === 'POST' && match[2] === 'feedback') {
      const task = server.state.tasks.find((candidate) => candidate.id === taskId)
      if (!task) return json(404, { error: { code: 'not_found', message: 'タスクが見つかりません' } })
      const { comment } = JSON.parse(String(init?.body)) as CreateTaskFeedbackRequest
      const instruction = { id: `${taskId}-text-${entries.length}`, comment, sentAt: new Date().toISOString() }
      sent.set(taskId, [...entries, instruction])
      task.column = 'in_progress'
      server.emit({ type: 'task:moved', taskId, column: 'in_progress', order: 0 })
      return json(201, { instruction })
    }
    const response = await original(input, init)
    if (method !== 'GET' || match[2] !== 'annotations' || !response.ok) return response
    const { annotations } = (await response.json()) as ListTaskAnnotationsResponse
    return json(200, { annotations: [...annotations, ...entries].sort((a, b) => a.sentAt.localeCompare(b.sentAt)) })
  }) as typeof fetch
}
