import type { CreateTaskRequest, Project } from '@soma-kanban/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { createMockServer } from '../../dev/mock-api'
import { createApiClient } from '../../lib/api/client'
import { AiStore } from '../../lib/stores/ai.svelte'
import { MESSAGE_CHAT_FAILED, MESSAGE_DRAFTS_PARTIAL } from './chat/task-chat.svelte'
import NewTaskDialog, { type SubmitResult } from './NewTaskDialog.svelte'

const projects: Project[] = [{ id: 'p1', name: 'alpha', path: '/a', source: 'scan', isActive: true }]

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

function render(
  createDraftTask: (r: CreateTaskRequest) => Promise<boolean> = async () => true,
  wrapFetch: (inner: typeof fetch) => typeof fetch = (inner) => inner,
) {
  const server = createMockServer()
  const ai = new AiStore(createApiClient({ fetch: wrapFetch(server.fetch) }))
  const onSubmit = vi.fn(async () => ({ ok: true }) as SubmitResult)
  const onClose = vi.fn()
  component = mount(NewTaskDialog, {
    target: document.body,
    props: { projects, initialProjectId: 'p1', onSubmit, ai, createDraftTask, onClose },
  })
  flushSync()
  return { server, onSubmit, onClose }
}

const messageBox = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="AI へのメッセージ"]')!
const sendButton = () => [...document.querySelectorAll<HTMLButtonElement>('.chat button')].find((b) => b.textContent?.includes('送信'))!
const createButton = () => [...document.querySelectorAll<HTMLButtonElement>('.chat button')].find((b) => b.textContent?.includes('作成'))!
const cards = () => document.querySelectorAll('ul[aria-label="タスクの下書き"] li')
const alertText = () => document.querySelector('.chat [role="alert"]')?.textContent

async function say(text: string) {
  await vi.waitFor(() => expect(document.querySelector<HTMLSelectElement>('.chat select')!.value).toBe('preset-claude'))
  messageBox().value = text
  messageBox().dispatchEvent(new Event('input', { bubbles: true }))
  flushSync()
  sendButton().click()
}

describe('NewTaskDialog chat', () => {
  it('selects the first preset by default and lists the reply in the conversation', async () => {
    render()
    await say('ログインを作りたい')
    await vi.waitFor(() => expect(document.querySelectorAll('.message.assistant').length).toBe(1))
    expect(document.querySelector('.message.user')?.textContent).toBe('ログインを作りたい')
    expect(cards().length).toBe(0)
  })

  it('shows drafts for a split request and creates only the selected ones', async () => {
    const created: CreateTaskRequest[] = []
    const { onClose } = render(async (request) => (created.push(request), true))
    await say('分割して')
    await vi.waitFor(() => expect(cards().length).toBe(2))

    document.querySelectorAll<HTMLInputElement>('ul[aria-label="タスクの下書き"] input[type="checkbox"]')[1]!.click()
    const title = document.querySelector<HTMLInputElement>('ul[aria-label="タスクの下書き"] input[type="text"]')!
    title.value = '  編集したタイトル '
    title.dispatchEvent(new Event('input', { bubbles: true }))
    flushSync()
    createButton().click()

    await vi.waitFor(() => expect(created).toHaveLength(1))
    expect(created[0]).toMatchObject({ projectId: 'p1', title: '編集したタイトル', createWorktree: true })
    // 選ばなかった 1 件が残っているので、ダイアログは閉じない
    expect(onClose).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(cards().length).toBe(1))
  })

  it('closes the dialog after every selected draft is created', async () => {
    const { onClose } = render()
    await say('分割して')
    await vi.waitFor(() => expect(cards().length).toBe(2))
    createButton().click()
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('keeps only the failed drafts and shows an error when one creation fails', async () => {
    let calls = 0
    const { onClose } = render(async () => ++calls !== 1)
    await say('分割して')
    await vi.waitFor(() => expect(cards().length).toBe(2))
    createButton().click()
    await vi.waitFor(() => expect(alertText()).toBe(MESSAGE_DRAFTS_PARTIAL))
    expect(calls).toBe(2)
    expect(cards().length).toBe(1)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('shows a fixed message and keeps the input when the chat request fails', async () => {
    const { server } = render()
    server.failNext('POST /api/projects/p1/task-chat', 'internal_error', '/Users/me/secret/path で失敗')
    await say('作って')
    await vi.waitFor(() => expect(alertText()).toBe(MESSAGE_CHAT_FAILED))
    expect(messageBox().value).toBe('作って')
    expect(document.querySelectorAll('.message').length).toBe(0)
  })

  it('shows a sending indicator and disables sending while waiting for the AI', async () => {
    let release!: () => void
    render(undefined, (inner) => (input, init) =>
      String(input).includes('task-chat') ? new Promise((resolve) => (release = () => resolve(inner(input, init)))) : inner(input, init))
    await say('待たせる')
    await vi.waitFor(() => expect(document.querySelector('.message.pending')).not.toBeNull())
    expect(messageBox().disabled).toBe(true)
    release()
    await vi.waitFor(() => expect(document.querySelector('.message.pending')).toBeNull())
  })

  it('still creates a task by hand without using the chat', async () => {
    const { onSubmit } = render()
    const title = document.querySelector<HTMLInputElement>('form input[type="text"]')!
    title.value = '手入力'
    title.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ projectId: 'p1', title: '手入力', description: undefined, createWorktree: true }))
  })
})
