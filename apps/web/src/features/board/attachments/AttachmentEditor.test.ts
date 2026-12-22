import type { TaskAttachment } from '@soma-kanban/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { createApiClient } from '../../../lib/api/client'
import { AttachmentsStore, type PendingAttachment } from '../../../lib/stores/attachments.svelte'
import { createMockServer } from '../../../dev/mock-api'
import { createFixtures } from '../../../dev/fixtures'
import { installFakeCanvas, pointer, stubRect } from '../../review/test-support'
import AttachmentField from './AttachmentField.svelte'
import { createFilesBox } from './files-box.svelte'

let component: ReturnType<typeof mount> | undefined
let createdUrls: string[]
let revokedUrls: string[]

beforeEach(() => {
  createdUrls = []
  revokedUrls = []
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:test/${createdUrls.length}`
    createdUrls.push(url)
    return url
  })
  URL.revokeObjectURL = vi.fn((url: string) => void revokedUrls.push(url))
  installFakeCanvas()
  // jsdom には画像のデコードが無い
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 640, height: 360, close: vi.fn() })))
})

afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const saved = (taskId: string, n: number): TaskAttachment[] =>
  Array.from({ length: n }, (_, i) => ({ id: `a${i}`, taskId, fileName: `s${i}.png`, mime: 'image/png', sizeBytes: 1, createdAt: '' }))

function setup(options: { taskId?: string; attachments?: TaskAttachment[]; pending?: PendingAttachment[] } = {}) {
  const fixtures = createFixtures()
  if (options.attachments) fixtures.attachments = options.attachments
  const server = createMockServer(fixtures)
  const api = createApiClient({ fetch: server.fetch })
  const store = new AttachmentsStore(api)
  const box = createFilesBox()
  box.files = options.pending ?? []
  component = mount(AttachmentField, {
    target: document.body,
    props: { api, store, taskId: options.taskId, get files() { return box.files }, set files(v: PendingAttachment[]) { box.files = v } },
  })
  flushSync()
  return { server, store, box }
}

const byText = (text: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined
const canvas = () => document.body.querySelector<HTMLCanvasElement>('canvas[aria-label="書き込み用のキャンバス"]')

async function openEditor(): Promise<void> {
  await vi.waitFor(() => expect(document.querySelector('.thumb .open')).not.toBeNull())
  document.querySelector<HTMLButtonElement>('.thumb .open')!.click()
  flushSync()
  byText('赤ペンで編集')!.click()
  await vi.waitFor(() => expect(canvas()).not.toBeNull())
}

function draw(): void {
  const target = canvas()!
  stubRect(target, { left: 0, top: 0, width: 320, height: 180 })
  pointer('pointerdown', target, 10, 10)
  pointer('pointermove', target, 100, 80)
  pointer('pointerup', target, 100, 80)
  flushSync()
}

const SAVE = '編集後の画像に置き換え'
const revertButton = () => document.querySelector<HTMLButtonElement>('button.revert')

describe('editing an attachment with the red pen', () => {
  it('replaces the saved image in place without adding an attachment', async () => {
    const { server, store } = setup({ taskId: 't-1', attachments: saved('t-1', 1) })
    await openEditor()
    draw()
    byText(SAVE)!.click()
    await vi.waitFor(() => expect(store.forTask('t-1')[0]!.edited?.revision).toBe(1))
    expect(store.count('t-1')).toBe(1)
    expect(server.requests).toContain('PUT /api/tasks/t-1/attachments/a0/edited')
    expect(server.requests.some((r) => r.startsWith('POST') && r.includes('attachments'))).toBe(false)
    flushSync()
    expect(canvas()).toBeNull()
  })

  it('refetches the thumbnail so it shows the edited image', async () => {
    const { server } = setup({ taskId: 't-1', attachments: saved('t-1', 1) })
    await openEditor()
    byText(SAVE)!.click()
    await vi.waitFor(() => expect(revertButton()).not.toBeNull())
    const thumbnailFetches = () => server.requests.filter((r) => r === 'GET /api/tasks/t-1/attachments/a0').length
    // 一覧の取得・拡大・編集の読み込み・置き換え後の再取得
    await vi.waitFor(() => expect(thumbnailFetches()).toBeGreaterThanOrEqual(4))
  })

  it('does not offer a comment box or send an annotation in this mode', async () => {
    const { server } = setup({ taskId: 't-1', attachments: saved('t-1', 1) })
    await openEditor()
    expect(document.querySelector('textarea')).toBeNull()
    expect(server.requests.some((r) => r.includes('annotations'))).toBe(false)
  })

  it('still lets you save an edit when the task is at the attachment limit', async () => {
    setup({ taskId: 't-1', attachments: saved('t-1', 5) })
    await openEditor()
    expect(byText(SAVE)!.disabled).toBe(false)
  })

  it('offers revert only on an edited attachment', async () => {
    const edited: TaskAttachment = { ...saved('t-1', 1)[0]!, id: 'a1', edited: { mime: 'image/png', sizeBytes: 2, revision: 1, editedAt: '' } }
    setup({ taskId: 't-1', attachments: [saved('t-1', 1)[0]!, edited] })
    await vi.waitFor(() => expect(document.querySelectorAll('[data-testid="attachment-item"]')).toHaveLength(2))
    expect(document.querySelectorAll('button.revert')).toHaveLength(1)
    expect(revertButton()!.getAttribute('aria-label')).toBe('元に戻す: s0.png')
  })

  it('reverts a saved attachment to the original image', async () => {
    const { server, store } = setup({ taskId: 't-1', attachments: saved('t-1', 1) })
    await openEditor()
    byText(SAVE)!.click()
    await vi.waitFor(() => expect(revertButton()).not.toBeNull())
    revertButton()!.click()
    await vi.waitFor(() => expect(store.forTask('t-1')[0]!.edited).toBeUndefined())
    expect(server.requests).toContain('DELETE /api/tasks/t-1/attachments/a0/edited')
    flushSync()
    expect(revertButton()).toBeNull()
    expect(store.count('t-1')).toBe(1)
  })

  it('shows why a revert failed', async () => {
    const edited: TaskAttachment = { ...saved('t-1', 1)[0]!, edited: { mime: 'image/png', sizeBytes: 2, revision: 1, editedAt: '' } }
    const { server } = setup({ taskId: 't-1', attachments: [edited] })
    server.failNext('DELETE /api/tasks/t-1/attachments/a0/edited', 'internal_error', 'ディスクに書けません')
    await vi.waitFor(() => expect(revertButton()).not.toBeNull())
    revertButton()!.click()
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('ディスクに書けません'))
  })

  it('replaces a pending file for a task that is not created yet and keeps the original', async () => {
    const original = new File([new Uint8Array(10)], 'shot.png', { type: 'image/png' })
    const { box, server } = setup({ pending: [{ original }] })
    await openEditor()
    byText(SAVE)!.click()
    await vi.waitFor(() => expect(box.files[0]!.edited).toBeDefined())
    expect(box.files).toHaveLength(1)
    expect(box.files[0]!.original).toBe(original)
    expect(box.files[0]!.edited!.type).toBe('image/png')
    expect(server.requests.some((r) => r.includes('attachments'))).toBe(false)
  })

  it('reverts a pending file to its original', async () => {
    const original = new File([new Uint8Array(10)], 'shot.png', { type: 'image/png' })
    const edited = new File([new Uint8Array(20)], 'shot-edited.png', { type: 'image/png' })
    const { box } = setup({ pending: [{ original, edited }] })
    expect(revertButton()!.getAttribute('aria-label')).toBe('元に戻す: shot.png')
    revertButton()!.click()
    flushSync()
    expect(box.files).toEqual([{ original }])
    expect(revertButton()).toBeNull()
  })

  it('closes without saving and revokes the blob URLs it created', async () => {
    const { store } = setup({ taskId: 't-1', attachments: saved('t-1', 1) })
    await openEditor()
    byText('書き込みをやめる')!.click()
    flushSync()
    expect(canvas()).toBeNull()
    expect(store.count('t-1')).toBe(1)
    unmount(component!)
    component = undefined
    expect([...revokedUrls].sort()).toEqual([...createdUrls].sort())
  })

  it('shows a reason when the image cannot be decoded', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => Promise.reject(new Error('壊れた画像'))))
    setup({ taskId: 't-1', attachments: saved('t-1', 1) })
    await vi.waitFor(() => expect(document.querySelector('.thumb .open')).not.toBeNull())
    document.querySelector<HTMLButtonElement>('.thumb .open')!.click()
    flushSync()
    byText('赤ペンで編集')!.click()
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('壊れた画像'))
  })
})
