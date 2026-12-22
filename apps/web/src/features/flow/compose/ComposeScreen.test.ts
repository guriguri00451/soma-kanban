import type { CreateTaskRequest } from '@soma-kanban/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { createFixtures } from '../../../dev/fixtures'
import { createMockServer } from '../../../dev/mock-api'
import '../../../dev/test-harness'
import { createApiClient } from '../../../lib/api/client'
import { createWsClient } from '../../../lib/api/ws'
import { createStores } from '../../../lib/stores'
import ComposeScreen from './ComposeScreen.svelte'

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

async function render(createTask: (r: CreateTaskRequest) => Promise<boolean> = async () => true) {
  const server = createMockServer(createFixtures())
  const api = createApiClient({ fetch: server.fetch })
  const ws = createWsClient({ WebSocketImpl: server.WebSocketImpl })
  const stores = createStores({ api, ws })
  await Promise.all([stores.projects.load(), stores.tasks.load()])
  const onRun = vi.fn()
  component = mount(ComposeScreen, { target: document.body, props: { stores, listPresets: () => api.listPresets(), createTask, onRun } })
  flushSync()
  return { stores, api, onRun, createTask }
}

const runButton = () => document.querySelector<HTMLButtonElement>('[data-testid="run-button"]')!
const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[name="proposal"]')]

describe('ComposeScreen', () => {
  it('lists only todo tasks as proposals', async () => {
    await render()
    const titles = [...document.querySelectorAll('.proposal .title')].map((el) => el.textContent)
    expect(titles).toContain('敵の弾幕パターンを追加する')
    expect(titles).not.toContain('Add a title screen')
  })

  it('disables the run button until a proposal is chosen', async () => {
    await render()
    expect(runButton().disabled).toBe(true)
  })

  it('calls onRun with the chosen task id', async () => {
    const { onRun } = await render()
    radios()[0]!.click()
    flushSync()
    runButton().click()
    await vi.waitFor(() => expect(onRun).toHaveBeenCalledWith(radios()[0]!.value))
  })

  it('shows a fixed error and does not navigate when no preset exists', async () => {
    const { onRun, api } = await render()
    vi.spyOn(api, 'listPresets').mockResolvedValue([])
    radios()[0]!.click()
    flushSync()
    runButton().click()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="run-error"]')).not.toBeNull())
    expect(onRun).not.toHaveBeenCalled()
  })

  it('starts only one session on a double click', async () => {
    const { stores, onRun } = await render()
    const start = vi.spyOn(stores.sessions, 'start')
    radios()[0]!.click()
    flushSync()
    runButton().click()
    runButton().click()
    await vi.waitFor(() => expect(onRun).toHaveBeenCalledTimes(1))
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('creates a task from the manual form with the entered title', async () => {
    const createTask = vi.fn(async (_request: CreateTaskRequest) => true)
    await render(createTask)
    document.querySelector<HTMLButtonElement>('[data-testid="manual-toggle"]')!.click()
    flushSync()
    const input = document.querySelector<HTMLInputElement>('.manual input[type="text"]')!
    input.value = '手入力のタスク'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    flushSync()
    document.querySelector<HTMLFormElement>('[data-testid="manual-form"]')!.requestSubmit()
    await vi.waitFor(() => expect(createTask).toHaveBeenCalledTimes(1))
    expect(createTask.mock.calls[0]![0]).toMatchObject({ title: '手入力のタスク' })
  })

  it('shows a fixed message when manual creation fails', async () => {
    await render(async () => false)
    document.querySelector<HTMLButtonElement>('[data-testid="manual-toggle"]')!.click()
    flushSync()
    const input = document.querySelector<HTMLInputElement>('.manual input[type="text"]')!
    input.value = 'x'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    flushSync()
    document.querySelector<HTMLFormElement>('[data-testid="manual-form"]')!.requestSubmit()
    await vi.waitFor(() => expect(document.querySelector('.manual [role="alert"]')).not.toBeNull())
  })

  it('renders the chat panel for the selected project', async () => {
    await render()
    expect(document.querySelector('textarea[aria-label="AI へのメッセージ"]')).not.toBeNull()
  })
})
