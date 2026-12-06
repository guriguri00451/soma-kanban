import type { MockServer } from './mock-api'

/** 右の列の削除を `?mock` で確認するためのモック。確認ダイアログの全項目が出るよう、t-7 に worktree と子タスクも足す */
export function installTaskActionsMock(server: MockServer): void {
  const review = server.state.tasks.find((task) => task.id === 't-7')
  const child = server.state.tasks.find((task) => task.id === 't-2')
  if (review) review.worktreePath = '/Users/me/projects/.soma-worktrees/portfolio-site/task-contact-form'
  if (child) child.parentId = 't-7'

  const original = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const match = /^\/api\/tasks\/([^/]+)$/.exec(new URL(String(input), location.href).pathname)
    if ((init?.method ?? 'GET').toUpperCase() !== 'DELETE' || !match) return original(input, init)
    const taskId = decodeURIComponent(match[1]!)
    server.state.tasks = server.state.tasks.filter((task) => task.id !== taskId)
    for (const task of server.state.tasks) if (task.parentId === taskId) delete task.parentId
    return new Response(null, { status: 204 })
  }) as typeof fetch
}
