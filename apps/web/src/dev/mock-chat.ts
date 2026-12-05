import type { ProjectChatEntry, TaskDraft, TokenUsage } from '@soma-kanban/shared'

/** 相談 AI の `?mock` とテスト用。`/api/projects/:id/chat` だけを受け、他は元の fetch に流す */
const MOCK_MAX_MESSAGES = 50
export const MOCK_CHAT_PROJECT_ID = 'p-game'

const usage: TokenUsage = { inputTokens: 1200, outputTokens: 600, cacheReadTokens: 300, cacheCreationTokens: 0 }
const usageSum = (value: TokenUsage) =>
  value.inputTokens + value.outputTokens + value.cacheReadTokens + value.cacheCreationTokens

const SEED_DRAFTS: TaskDraft[] = [
  { title: '敵の弾幕パターンを 3 種類足す', description: '既存の enemy.ts にパターンを追加する。' },
  { title: 'スコアをローカルに保存する', description: 'localStorage に最高スコアを保存する。' },
  {
    title: 'ステージ演出を作る',
    description: '開始とクリアの演出を足す。',
    children: [
      { title: '開始の演出', description: '', role: 'worker' },
      { title: 'クリアの演出', description: '', role: 'worker' },
    ],
  },
]

const seedEntries = (): ProjectChatEntry[] => [
  { id: 'chat-1', role: 'user', content: 'このゲームに足りないものは？', createdAt: '2026-01-01T09:00:00.000Z' },
  // usage の無い発言（「不明」の表示確認用）
  { id: 'chat-2', role: 'assistant', content: '敵の変化と、遊んだ記録が残らない点です。', createdAt: '2026-01-01T09:00:10.000Z' },
  { id: 'chat-3', role: 'user', content: '敵の弾幕を増やしたい。あとスコアも残したい', createdAt: '2026-01-01T09:01:00.000Z' },
  {
    id: 'chat-4',
    role: 'assistant',
    content: '3 つの案にしました。作りたいものにチェックしてください。',
    drafts: SEED_DRAFTS,
    usage,
    createdAt: '2026-01-01T09:01:10.000Z',
  },
]

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

export function createChatMockFetch(next: typeof fetch, options: { delayMs?: number } = {}): typeof fetch {
  const histories = new Map<string, ProjectChatEntry[]>([[MOCK_CHAT_PROJECT_ID, seedEntries()]])
  const inFlight = new Set<string>()
  let nextId = 100

  const historyOf = (projectId: string) => histories.get(projectId) ?? []
  const totalOf = (entries: ProjectChatEntry[]) =>
    entries.reduce((sum, entry) => sum + (entry.usage ? usageSum(entry.usage) : 0), 0)

  async function post(projectId: string, content: string): Promise<Response> {
    if (inFlight.has(projectId)) return json(409, { error: { code: 'conflict', message: '返事を作成中です' } })
    if (historyOf(projectId).length >= MOCK_MAX_MESSAGES) {
      return json(400, { error: { code: 'bad_request', message: '会話が長くなりました。リセットしてください' } })
    }
    inFlight.add(projectId)
    try {
      if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs))
      const createdAt = new Date().toISOString()
      const user: ProjectChatEntry = { id: `chat-${nextId++}`, role: 'user', content, createdAt }
      const assistant: ProjectChatEntry = {
        id: `chat-${nextId++}`,
        role: 'assistant',
        content: '案を出しました。',
        drafts: [{ title: `${content.slice(0, 40)}を実装する`, description: content }],
        usage,
        createdAt,
      }
      const entries = [...historyOf(projectId), user, assistant]
      histories.set(projectId, entries)
      return json(200, { entries: [user, assistant], totalTokens: totalOf(entries) })
    } finally {
      inFlight.delete(projectId)
    }
  }

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://mock.local')
    const match = /^\/api\/projects\/([^/]+)\/chat$/.exec(url.pathname)
    if (!match) return next(input, init)
    const projectId = decodeURIComponent(match[1]!)
    const method = (init?.method ?? 'GET').toUpperCase()
    if (method === 'POST') return post(projectId, String((JSON.parse(String(init?.body)) as { content: string }).content))
    if (method === 'DELETE') {
      histories.delete(projectId)
      return new Response(null, { status: 204 })
    }
    const entries = historyOf(projectId)
    return json(200, { entries, totalTokens: totalOf(entries) })
  }) as typeof fetch
}

export function installChatMock(): void {
  globalThis.fetch = createChatMockFetch(globalThis.fetch, { delayMs: 600 })
}
