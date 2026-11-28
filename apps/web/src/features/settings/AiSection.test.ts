import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { createApiClient } from '../../lib/api/client'
import { createWsClient } from '../../lib/api/ws'
import { createStores } from '../../lib/stores'
import { createMockServer } from '../../dev/mock-api'
import { loadAll } from '../../dev/test-harness'
import AiSection from './AiSection.svelte'

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  vi.useRealTimers()
})

async function render(options: { generatingPolls?: number } = {}) {
  const server = createMockServer(undefined, options)
  const api = createApiClient({ fetch: server.fetch })
  const ws = createWsClient({ WebSocketImpl: server.WebSocketImpl })
  const stores = createStores({ api, ws })
  await loadAll(stores)
  component = mount(AiSection, { target: document.body, props: { stores } })
  flushSync()
  await vi.waitFor(() => {
    if (!document.querySelector('[aria-label="概要の状態"]') && !document.querySelector('[aria-label="概要"]')) throw new Error('not ready')
    if (stores.ai.roles.length === 0) throw new Error('roles not loaded')
  })
  return { server, stores }
}

const overview = () => document.querySelector<HTMLTextAreaElement>('[aria-label="概要"]')!
const buttonByText = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!
function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('AiSection overview', () => {
  it('saves an edited overview and shows it as hand-edited', async () => {
    await render()
    setValue(overview(), '手で書いた概要')
    flushSync()
    buttonByText('概要を保存').click()
    await vi.waitFor(() => expect(document.body.textContent).toContain('手編集済み'))
    expect(overview().value).toBe('手で書いた概要')
  })

  it('shows the fixed message when saving the overview fails', async () => {
    const { server } = await render()
    setValue(overview(), 'x')
    flushSync()
    server.failNext('PUT /api/projects/', 'internal_error', '内部の詳細メッセージ')
    buttonByText('概要を保存').click()
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('保存に失敗しました。もう一度お試しください'))
    expect(document.body.textContent).not.toContain('内部の詳細メッセージ')
  })

  it('asks for confirmation before regenerating a hand-edited overview', async () => {
    await render()
    setValue(overview(), '手書き')
    flushSync()
    buttonByText('概要を保存').click()
    await vi.waitFor(() => expect(document.body.textContent).toContain('手編集済み'))
    buttonByText('再生成').click()
    flushSync()
    expect(document.body.textContent).toContain('上書きされます')
    buttonByText('やめる').click()
    flushSync()
    expect(document.body.textContent).not.toContain('上書きされます')
  })

  it('disables regenerate while generating, then polls until ready', async () => {
    await render({ generatingPolls: 2 })
    buttonByText('再生成').click()
    await vi.waitFor(() => expect(buttonByText('生成中…').disabled).toBe(true))
    await vi.waitFor(() => expect(overview().value).toContain('モック生成'), { timeout: 8000 })
    expect(buttonByText('再生成').disabled).toBe(false)
  }, 10000)
})

describe('AiSection roles', () => {
  it('adds and saves a role', async () => {
    const { stores } = await render()
    buttonByText('＋ ロールを追加').click()
    flushSync()
    const names = document.querySelectorAll<HTMLInputElement>('[aria-label="ロール名"]')
    expect(buttonByText('ロールを保存').disabled).toBe(true)
    setValue(names[names.length - 1]!, 'QA')
    flushSync()
    buttonByText('ロールを保存').click()
    await vi.waitFor(() => expect(stores.ai.roles.map((role) => role.name)).toContain('QA'))
  })

  it('deletes a role and saves the rest', async () => {
    const { stores } = await render()
    document.querySelector<HTMLButtonElement>('[aria-label="ロールを削除: エンジニア"]')!.click()
    flushSync()
    buttonByText('ロールを保存').click()
    await vi.waitFor(() => expect(stores.ai.roles.map((role) => role.name)).toEqual(['デザイナー']))
  })

  it('shows the fixed message when saving roles fails', async () => {
    const { server } = await render()
    buttonByText('＋ ロールを追加').click()
    flushSync()
    const names = document.querySelectorAll<HTMLInputElement>('[aria-label="ロール名"]')
    setValue(names[names.length - 1]!, 'QA')
    flushSync()
    server.failNext('PUT /api/ai/roles', 'internal_error', '内部の詳細')
    buttonByText('ロールを保存').click()
    await vi.waitFor(() => expect(document.body.textContent).toContain('保存に失敗しました。もう一度お試しください'))
  })
})
