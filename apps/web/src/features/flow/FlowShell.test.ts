import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import App from '../../App.svelte'
import { createFixtures } from '../../dev/fixtures'
import { createMockServer } from '../../dev/mock-api'
import '../../dev/test-harness'
import { createApiClient } from '../../lib/api/client'
import { createWsClient } from '../../lib/api/ws'

let app: ReturnType<typeof mount> | undefined

afterEach(() => {
  if (app) unmount(app)
  app = undefined
  document.body.innerHTML = ''
  localStorage.clear()
  location.hash = ''
})

function render() {
  const server = createMockServer(createFixtures())
  const api = createApiClient({ fetch: server.fetch })
  const ws = createWsClient({ WebSocketImpl: server.WebSocketImpl })
  app = mount(App, { target: document.body, props: { api, ws } })
  flushSync()
  return server
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!

describe('FlowShell wired into App', () => {
  it('starts on the board and shows the step bar', async () => {
    render()
    await vi.waitFor(() => expect(document.querySelectorAll('article').length).toBe(10))
    expect(byTestId('board-toggle').getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelectorAll('.step').length).toBe(4)
  })

  it('switches stage from the step bar and syncs the URL hash', async () => {
    render()
    byTestId('step-run').click()
    await tick()
    expect(byTestId('step-run').getAttribute('aria-current')).toBe('step')
    expect(location.hash).toBe('#/run')
    expect(document.querySelectorAll('article').length).toBe(0)
  })

  it('returns to the board with the board button', async () => {
    render()
    byTestId('step-review').click()
    await tick()
    byTestId('board-toggle').click()
    await tick()
    expect(location.hash).toBe('#/board')
    await vi.waitFor(() => expect(document.querySelectorAll('article').length).toBe(10))
  })

  it('restores the stage and task from the hash on load', async () => {
    location.hash = '#/review/t1'
    render()
    expect(byTestId('step-review').getAttribute('aria-current')).toBe('step')
    expect(location.hash).toBe('#/review/t1')
  })

  it('jumps to Review when a success notification is opened', async () => {
    const server = render()
    await vi.waitFor(() => expect(document.querySelectorAll('article').length).toBe(10))
    server.emit({ type: 'notify', title: '完了', body: '', level: 'success', taskId: 't1' })
    await tick()
    document.querySelector<HTMLElement>('.bell')!.click()
    await tick()
    document.querySelector<HTMLElement>('.item')!.click()
    await tick()
    expect(byTestId('step-review').getAttribute('aria-current')).toBe('step')
    expect(location.hash).toBe('#/review/t1')
  })

  it('jumps to Run when a warning notification is opened', async () => {
    const server = render()
    server.emit({ type: 'notify', title: '許可待ち', body: '', level: 'warning', taskId: 't2' })
    await tick()
    document.querySelector<HTMLElement>('.bell')!.click()
    await tick()
    document.querySelector<HTMLElement>('.item')!.click()
    await tick()
    expect(byTestId('step-run').getAttribute('aria-current')).toBe('step')
    expect(location.hash).toBe('#/run/t2')
  })
})
