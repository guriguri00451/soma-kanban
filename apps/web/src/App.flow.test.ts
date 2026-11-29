import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import App from './App.svelte'
import { createFixtures } from './dev/fixtures'
import { createMockServer } from './dev/mock-api'
import { createApiClient } from './lib/api/client'
import { createWsClient } from './lib/api/ws'
import './dev/test-harness' // jsdom 用の getAnimations 代替を入れる

let app: ReturnType<typeof mount> | undefined

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:mock')
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => {
  if (app) unmount(app)
  app = undefined
  document.body.innerHTML = ''
  localStorage.clear()
  location.hash = ''
})

function render(hash: string) {
  location.hash = hash
  const server = createMockServer(createFixtures())
  const api = createApiClient({ fetch: server.fetch })
  const ws = createWsClient({ WebSocketImpl: server.WebSocketImpl })
  app = mount(App, { target: document.body, props: { api, ws } })
  flushSync()
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)

describe('App flow wiring', () => {
  it('Compose で選んだタスクの「実行」で Run へ進み、そのタスクの進捗ビューを出す', async () => {
    render('#/compose')
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>('input[name="proposal"]')).not.toBeNull())
    const first = document.querySelector<HTMLInputElement>('input[name="proposal"]')!
    first.click()
    flushSync()
    byTestId('run-button')!.click()
    await vi.waitFor(() => expect(location.hash).toBe(`#/run/${encodeURIComponent(first.value)}`))
    flushSync()
    expect(byTestId('step-run')!.getAttribute('aria-current')).toBe('step')
  })

  it('Review の OK で Done へ進む', async () => {
    render('#/review/t-4')
    await vi.waitFor(() => expect(byTestId('review-approve') ?? byTestId('review-approve-empty')).not.toBeNull())
    ;(byTestId('review-approve') ?? byTestId('review-approve-empty'))!.click()
    flushSync()
    expect(location.hash).toBe('#/done/t-4')
  })

  it.each(['run', 'review', 'done'])('タスク未選択の %s は空の案内を出し、Compose へ戻れる', (stage) => {
    render(`#/${stage}`)
    expect(byTestId('empty-guide')).not.toBeNull()
    byTestId('empty-guide')!.querySelector('button')!.click()
    flushSync()
    expect(location.hash).toBe('#/compose')
  })

  it('ハッシュが無いときは従来どおりボードから始まる', () => {
    render('')
    expect(byTestId('board-toggle')!.getAttribute('aria-pressed')).toBe('true')
  })
})
