import type { TaskAttachment } from '@soma-kanban/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { createApiClient } from '../../../lib/api/client'
import { AttachmentsStore, type PendingAttachment } from '../../../lib/stores/attachments.svelte'
import { createMockServer } from '../../../dev/mock-api'
import { createFixtures } from '../../../dev/fixtures'
import AttachmentField from './AttachmentField.svelte'
import { createFilesBox } from './files-box.svelte'

const png = (name: string, size = 1000, type = 'image/png') => new File([new Uint8Array(size)], name, { type })

let component: ReturnType<typeof mount> | undefined
let createdUrls: string[]
let revokedUrls: string[]

beforeEach(() => {
  createdUrls = []
  revokedUrls = []
  // jsdom には blob URL が無い。生成と解放の対応を見られるようにする
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:test/${createdUrls.length}`
    createdUrls.push(url)
    return url
  })
  URL.revokeObjectURL = vi.fn((url: string) => void revokedUrls.push(url))
})

afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

function setup(options: { taskId?: string; attachments?: TaskAttachment[]; uploadFail?: boolean } = {}) {
  const fixtures = createFixtures()
  if (options.attachments) fixtures.attachments = options.attachments
  const server = createMockServer(fixtures, { shouldFailAttachmentUpload: options.uploadFail })
  const api = createApiClient({ fetch: server.fetch })
  const store = new AttachmentsStore(api)
  const box = createFilesBox()
  component = mount(AttachmentField, { target: document.body, props: { api, store, taskId: options.taskId, get files() { return box.files }, set files(v: PendingAttachment[]) { box.files = v } } })
  flushSync()
  return { server, store, props: box }
}

const items = () => document.querySelectorAll('[data-testid="attachment-item"]')
const errorText = () => document.querySelector('[role="alert"]')?.textContent ?? ''
const count = () => document.querySelector('[data-testid="attachment-count"]')?.textContent
async function choose(...files: File[]) {
  const input = document.querySelector<HTMLInputElement>('[data-testid="attachment-input"]')!
  Object.defineProperty(input, 'files', { value: files, configurable: true })
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await vi.waitFor(() => flushSync())
}

function savedAttachments(taskId: string, n: number): TaskAttachment[] {
  return Array.from({ length: n }, (_, i) => ({ id: `a${i}`, taskId, fileName: `s${i}.png`, mime: 'image/png', sizeBytes: 1, createdAt: '' }))
}

describe('AttachmentField (new task: files are held until the task exists)', () => {
  it('shows a thumbnail for a selected file and does not call the API', async () => {
    const { server, props } = setup()
    await choose(png('shot.png'))
    expect(items()).toHaveLength(1)
    expect(props.files.map((f) => f.original.name)).toEqual(['shot.png'])
    expect(server.requests.filter((r) => r.includes('attachments'))).toEqual([])
  })

  it('rejects a non-PNG/JPEG file with a reason', async () => {
    setup()
    await choose(png('anim.gif', 10, 'image/gif'))
    expect(items()).toHaveLength(0)
    expect(errorText()).toContain('PNG / JPEG')
  })

  it('accepts a file over 10MB because there is no size limit', async () => {
    setup()
    await choose(png('huge.png', 10 * 1024 * 1024 + 1))
    expect(items()).toHaveLength(1)
  })

  it('stops at 5 files and says why for the sixth', async () => {
    setup()
    await choose(...Array.from({ length: 6 }, (_, i) => png(`${i}.png`)))
    expect(items()).toHaveLength(5)
    expect(count()).toBe('5 / 5')
    expect(errorText()).toContain('5 枚まで')
    expect(document.querySelector<HTMLButtonElement>('button.pick')!.disabled).toBe(true)
  })

  it('adds an image pasted from the clipboard', async () => {
    setup()
    const event = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown }
    event.clipboardData = { files: [png('image.png')] }
    window.dispatchEvent(event)
    flushSync()
    expect(items()).toHaveLength(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it('leaves a text-only paste alone', () => {
    setup()
    const event = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown }
    event.clipboardData = { files: [] }
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('adds a dropped image', async () => {
    setup()
    const event = new Event('drop', { bubbles: true, cancelable: true }) as Event & { dataTransfer: unknown }
    event.dataTransfer = { types: ['Files'], files: [png('dropped.png')] }
    window.dispatchEvent(event)
    flushSync()
    expect(items()).toHaveLength(1)
  })

  it('removes a pending file and revokes its blob URL', async () => {
    const { props } = setup()
    await choose(png('shot.png'))
    await vi.waitFor(() => expect(createdUrls).toHaveLength(1))
    document.querySelector<HTMLButtonElement>('button.remove')!.click()
    flushSync()
    expect(props.files).toEqual([])
    expect(revokedUrls).toEqual(createdUrls)
  })
})

describe('AttachmentField (existing task)', () => {
  it('lists saved attachments and fetches each as a blob URL', async () => {
    setup({ taskId: 't-1', attachments: savedAttachments('t-1', 1) })
    await vi.waitFor(() => expect(items()).toHaveLength(1))
    await vi.waitFor(() => expect(document.querySelector('img')).not.toBeNull())
    expect(document.querySelector('img')!.getAttribute('src')).toBe(createdUrls[0])
  })

  it('revokes blob URLs when unmounted', async () => {
    setup({ taskId: 't-1', attachments: savedAttachments('t-1', 2) })
    await vi.waitFor(() => expect(createdUrls).toHaveLength(2))
    unmount(component!)
    component = undefined
    expect(revokedUrls.sort()).toEqual([...createdUrls].sort())
  })

  it('uploads immediately and shows the uploading state until done', async () => {
    const { server, store } = setup({ taskId: 't-1', attachments: [] })
    await choose(png('shot.png'))
    await vi.waitFor(() => expect(store.count('t-1')).toBe(1))
    expect(server.requests).toContain('POST /api/tasks/t-1/attachments')
    expect(document.querySelector('[data-kind="uploading"]')).toBeNull()
    expect(count()).toBe('1 / 5')
  })

  it('shows the server reason when the upload is rejected', async () => {
    setup({ taskId: 't-1', attachments: [], uploadFail: true })
    await choose(png('shot.png'))
    await vi.waitFor(() => expect(errorText()).toContain('PNG か JPEG'))
    expect(items()).toHaveLength(0)
  })

  it('shows the 409 reason when the server says the limit is reached', async () => {
    const { server } = setup({ taskId: 't-1', attachments: [] })
    server.failNext('POST /api/tasks/t-1/attachments', 'conflict', '添付は 1 タスクにつき 5 枚までです')
    await choose(png('shot.png'))
    await vi.waitFor(() => expect(errorText()).toContain('5 枚まで'))
  })

  it('deletes a saved attachment', async () => {
    const { store } = setup({ taskId: 't-1', attachments: savedAttachments('t-1', 2) })
    await vi.waitFor(() => expect(items()).toHaveLength(2))
    document.querySelector<HTMLButtonElement>('button.remove')!.click()
    await vi.waitFor(() => expect(store.count('t-1')).toBe(1))
    flushSync()
    expect(items()).toHaveLength(1)
  })

  it('opens an enlarged view on click and closes it with Escape without closing the parent', async () => {
    setup({ taskId: 't-1', attachments: savedAttachments('t-1', 1) })
    await vi.waitFor(() => expect(items()).toHaveLength(1))
    document.querySelector<HTMLButtonElement>('button.open')!.click()
    flushSync()
    const lightbox = document.querySelector<HTMLElement>('[aria-label^="画像の拡大"]')!
    expect(lightbox).not.toBeNull()
    const parentKeydown = vi.fn()
    document.body.addEventListener('keydown', parentKeydown)
    lightbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    flushSync()
    expect(document.querySelector('[aria-label^="画像の拡大"]')).toBeNull()
    expect(parentKeydown).not.toHaveBeenCalled()
  })
})
