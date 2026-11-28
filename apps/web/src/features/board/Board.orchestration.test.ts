import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import { addOrchestrationFixtures, createFixtures } from '../../dev/fixtures'
import { createMockServer } from '../../dev/mock-api'
import { createTestStores, loadAll } from '../../dev/test-harness'
import Board from './Board.svelte'

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

async function render(childrenMode: 'ok' | 'loading' | 'error' = 'ok') {
  const fixtures = addOrchestrationFixtures(createFixtures())
  const harness = createTestStores(fixtures)
  if (childrenMode !== 'ok') {
    // モックサーバの設定を変えるため、同じ fixtures でサーバを作り直して API を差し替える
    const server = createMockServer(fixtures, { childrenMode })
    const { createApiClient } = await import('../../lib/api/client')
    const { createWsClient } = await import('../../lib/api/ws')
    const { createStores } = await import('../../lib/stores')
    const api = createApiClient({ fetch: server.fetch })
    const stores = createStores({ api, ws: createWsClient({ WebSocketImpl: server.WebSocketImpl }) })
    await loadAll(stores)
    component = mount(Board, { target: document.body, props: { stores, api, onPlay: vi.fn(), onOpenTerminal: vi.fn(), onOpenReview: vi.fn() } })
    flushSync()
    return
  }
  await loadAll(harness.stores)
  component = mount(Board, {
    target: document.body,
    props: { stores: harness.stores, api: harness.api, onPlay: vi.fn(), onOpenTerminal: vi.fn(), onOpenReview: vi.fn() },
  })
  flushSync()
}

const card = (title: string) => document.querySelector<HTMLElement>(`article[aria-label="${title}"]`)!
const toggleOf = (title: string) => card(title).querySelector<HTMLButtonElement>('button.toggle')!

describe('Board parent/child display', () => {
  it('shows aggregated child counts on the parent card', async () => {
    await render()
    const summary = card('ポートフォリオのトップページを刷新する').querySelector('[data-testid="children-summary"]')!
    expect(summary.textContent).toMatch(/進行中 1.*要対応 1.*blocked 1/s)
  })

  it('marks the blocked child card', async () => {
    await render()
    expect(card('フッターのリンクを実装する').dataset.blocked).toBe('true')
  })

  it('shows the parent title on a child card', async () => {
    await render()
    expect(card('ヒーローセクションを実装する').querySelector('[data-testid="parent-link"]')?.textContent).toContain('ポートフォリオのトップページを刷新する')
  })

  it('says a parent without children has none', async () => {
    await render()
    expect(card('ステージ選択画面を作る（子はまだいない）').querySelector('[data-testid="children-summary"]')?.textContent).toContain('子はまだいません')
  })

  it('lists children with the blocked output tail after opening', async () => {
    await render()
    toggleOf('ポートフォリオのトップページを刷新する').click()
    await vi.waitFor(() => {
      if (!document.querySelector('[data-testid="child-list"] ul')) throw new Error('not loaded')
    })
    expect(document.querySelector('[data-testid="child-list"] .tail')?.textContent).toContain('(A/B)')
  })

  it('shows a loading state while children are being fetched', async () => {
    await render('loading')
    toggleOf('ポートフォリオのトップページを刷新する').click()
    await tick()
    expect(document.querySelector('[data-testid="child-list-loading"]')).not.toBeNull()
  })

  it('shows an error with a retry button when children cannot be fetched', async () => {
    await render('error')
    toggleOf('ポートフォリオのトップページを刷新する').click()
    await vi.waitFor(() => {
      if (!document.querySelector('[data-testid="child-list-error"]')) throw new Error('no error yet')
    })
    expect(document.querySelector('[data-testid="child-list-error"] button')?.textContent).toBe('再試行')
  })
})
