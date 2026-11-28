import { afterEach, describe, expect, it } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import App from '../../App.svelte'
import { createFixtures } from '../../dev/fixtures'
import { createMockServer } from '../../dev/mock-api'
import { createApiClient, type ApiClient } from '../../lib/api/client'
import { AttachmentsStore } from '../../lib/stores/attachments.svelte'
import { createWsClient } from '../../lib/api/ws'
import '../../dev/test-harness'

let app: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (app) unmount(app)
  app = undefined
  document.body.innerHTML = ''
})

const badgeOf = (title: string) =>
  document.querySelector(`article[aria-label="${title}"] [data-testid="attachment-badge"]`)?.textContent?.trim()

describe('Board attachment badges (mock)', () => {
  it('shows the seeded attachment counts on the cards', async () => {
    const server = createMockServer(createFixtures())
    const api = createApiClient({ fetch: server.fetch })
    const ws = createWsClient({ WebSocketImpl: server.WebSocketImpl })
    app = mount(App, { target: document.body, props: { api, ws } })
    flushSync()

    await expect.poll(() => badgeOf('Fix the hero section on mobile')).toBe('1')
    expect(badgeOf('Add a title screen')).toBe('2')
    expect(badgeOf('ダークモードの配色を見直す')).toBe('5')
    expect(badgeOf('敵の弾幕パターンを追加する')).toBeUndefined()
  })
})

describe('AttachmentsStore.ensureLoaded', () => {
  it('never runs more than 4 list requests at once and loads each task once', async () => {
    let inFlight = 0
    let peak = 0
    const calls: string[] = []
    const api = {
      listAttachments: async (taskId: string) => {
        calls.push(taskId)
        peak = Math.max(peak, ++inFlight)
        await new Promise((resolve) => setTimeout(resolve, 5))
        inFlight--
        return []
      },
    } as unknown as ApiClient
    const store = new AttachmentsStore(api)
    const ids = Array.from({ length: 12 }, (_, i) => `t${i}`)
    for (const id of [...ids, ...ids]) store.ensureLoaded(id)

    await expect.poll(() => Object.keys(store.byTask).length).toBe(12)
    expect(peak).toBeLessThanOrEqual(4)
    expect(calls).toHaveLength(12)
  })
})
