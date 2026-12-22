import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { createChatMockFetch, MOCK_CHAT_PROJECT_ID } from '../../dev/mock-chat'
import { createMockServer } from '../../dev/mock-api'
import '../../dev/test-harness'
import { createApiClient } from '../../lib/api/client'
import { createWsClient } from '../../lib/api/ws'
import { createStores, type Stores } from '../../lib/stores'
import { MESSAGE_CHAT_BUSY, MESSAGE_CHAT_CREATE_PARTIAL } from '../../lib/stores/ai.svelte'
import ProjectChat from './ProjectChat.svelte'

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

async function render(existing?: { stores: Stores }) {
  const server = createMockServer()
  const requests: string[] = []
  const chatFetch = createChatMockFetch(server.fetch)
  let failure: { status: number; code: string; message: string } | undefined
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = `${init?.method ?? 'GET'} ${String(input)}`
    requests.push(request)
    if (failure && request.startsWith('POST') && request.endsWith('/chat')) {
      const { status, code, message } = failure
      return new Response(JSON.stringify({ error: { code, message } }), { status })
    }
    return chatFetch(input, init)
  }) as typeof fetch
  const api = createApiClient({ fetch: fetchImpl })
  const ws = createWsClient({ WebSocketImpl: server.WebSocketImpl })
  const stores = existing?.stores ?? createStores({ api, ws })
  await stores.tasks.load()
  component = mount(ProjectChat, {
    target: document.body,
    props: { stores, api, ws, projectId: MOCK_CHAT_PROJECT_ID, onSelectTask: () => {} },
  })
  await vi.waitFor(() => expect(entries().length).toBeGreaterThan(0))
  await vi.waitFor(() => expect(stores.ai.presets.length).toBeGreaterThan(0))
  flushSync()
  return { server, stores, requests, failPost: (next: typeof failure) => (failure = next) }
}

const entries = () => [...document.querySelectorAll('[data-testid="chat-entry"]')]
const byTestId = <T extends HTMLElement = HTMLButtonElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)
const input = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="AI へのメッセージ"]')!
const createButton = () => byTestId('chat-create')!

function type(text: string): void {
  input().value = text
  input().dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
}

function click(element: HTMLElement): void {
  element.click()
  flushSync()
}

describe('ProjectChat', () => {
  it('shows each reply usage, "不明" when missing, and the conversation total', async () => {
    await render()
    const tokens = [...document.querySelectorAll('.tokens')].map((el) => el.textContent)
    expect(tokens).toEqual(['使用量: 不明', '+2.1k tokens'])
    expect(byTestId('chat-usage')!.textContent).toContain('会話全体 2.1k tokens')
  })

  it('sends only the new message and appends both returned entries', async () => {
    await render()
    type('ボス戦がほしい')
    click(byTestId('chat-send')!)

    expect(input().disabled).toBe(true)
    await vi.waitFor(() => expect(entries()).toHaveLength(6))
    expect(entries()[4]!.textContent).toContain('ボス戦がほしい')
    expect(input().value).toBe('')
    expect(byTestId('chat-usage')!.textContent).toContain('会話全体 4.2k tokens')
  })

  it('sends with Cmd+Enter', async () => {
    await render()
    type('ボス戦がほしい')
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }))
    await vi.waitFor(() => expect(entries()).toHaveLength(6))
  })

  it.each([
    [400, 'bad_request', '会話が長くなりました。リセットしてください', '会話が長くなりました。リセットしてください'],
    [409, 'conflict', 'server detail', MESSAGE_CHAT_BUSY],
  ])('shows a fixed message and keeps the input on %i', async (status, code, message, expected) => {
    const { failPost } = await render()
    failPost({ status, code, message })
    type('ボス戦がほしい')
    click(byTestId('chat-send')!)

    await vi.waitFor(() => expect(byTestId('chat-error')?.textContent).toBe(expected))
    expect(input().value).toBe('ボス戦がほしい')
    expect(entries()).toHaveLength(4)
  })

  it('does not reset until confirmed', async () => {
    const { requests } = await render()
    click(byTestId('chat-reset')!)
    expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain('作ったタスクは消えません')
    expect(requests.some((r) => r.startsWith('DELETE'))).toBe(false)
  })

  it('empties the history after the reset is confirmed', async () => {
    await render()
    click(byTestId('chat-reset')!)
    click(byTestId('chat-reset-confirm')!)

    await vi.waitFor(() => expect(entries()).toHaveLength(0))
    expect(byTestId('chat-usage')!.textContent).toContain('会話全体 0 tokens')
  })

  it('shows child titles with a note that they are not created', async () => {
    await render()
    const children = byTestId<HTMLElement>('chat-draft-children')!.textContent
    expect(children).toContain('子タスクは作成されません')
    expect(children).toContain('開始の演出')
  })

  it('creates only the checked drafts, one task each and no children', async () => {
    const { server, stores, requests } = await render()
    const before = server.state.tasks.length
    click(document.querySelectorAll<HTMLInputElement>('[data-testid="chat-draft"] input[type="checkbox"]')[1]!)
    expect(createButton().textContent?.trim()).toBe('選んだ 2 件を作成')
    click(createButton())

    await vi.waitFor(() => expect(stores.tasks.items).toHaveLength(before + 2))
    expect(server.state.tasks.slice(before).map((t) => [t.title, t.description])).toEqual([
      ['敵の弾幕パターンを 3 種類足す', '既存の enemy.ts にパターンを追加する。'],
      ['ステージ演出を作る', '開始とクリアの演出を足す。'],
    ])
    expect(requests.some((r) => r.includes('/children'))).toBe(false)
  })

  it('keeps a failed draft selectable and shows a fixed message', async () => {
    const { server } = await render()
    server.failNext('POST /api/tasks', 'internal_error', '/secret/path')
    click(createButton())

    await vi.waitFor(() => expect(byTestId('chat-error')?.textContent).toBe(MESSAGE_CHAT_CREATE_PARTIAL))
    await vi.waitFor(() => expect(createButton().textContent?.trim()).toBe('選んだ 1 件を作成'))
  })

  it('marks created drafts as done after the screen is rebuilt', async () => {
    const first = await render()
    click(createButton())
    await vi.waitFor(() => expect(byTestId('chat-create')).toBeNull())
    unmount(component!)
    document.body.innerHTML = ''

    await render({ stores: first.stores })

    expect(byTestId('chat-create')).toBeNull()
  })
})
