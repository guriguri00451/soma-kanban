import type { TaskAttachment } from '@soma-kanban/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { createApiClient } from '../../../lib/api/client'
import { AttachmentsStore } from '../../../lib/stores/attachments.svelte'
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

function setup(options: { taskId?: string; attachments?: TaskAttachment[]; pending?: File[] } = {}) {
  const fixtures = createFixtures()
  if (options.attachments) fixtures.attachments = options.attachments
  const server = createMockServer(fixtures)
  const api = createApiClient({ fetch: server.fetch })
  const store = new AttachmentsStore(api)
  const box = createFilesBox()
  box.files = options.pending ?? []
  component = mount(AttachmentField, {
    target: document.body,
    props: { api, store, taskId: options.taskId, get files() { return box.files }, set files(v: File[]) { box.files = v } },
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

describe('editing an attachment with the red pen', () => {
  it('adds the edited PNG as a new attachment and keeps the original', async () => {
    const { server, store } = setup({ taskId: 't-1', attachments: saved('t-1', 1) })
    await openEditor()
    draw()
    byText('編集後の画像を追加')!.click()
    await vi.waitFor(() => expect(store.count('t-1')).toBe(2))
    expect(server.requests.filter((r) => r.startsWith('POST') && r.includes('attachments'))).toHaveLength(1)
    expect(store.forTask('t-1').map((a) => a.fileName)).toEqual(['s0.png', 's0-edited.png'])
    flushSync()
    expect(canvas()).toBeNull()
  })

  it('does not offer a comment box or send an annotation in this mode', async () => {
    const { server } = setup({ taskId: 't-1', attachments: saved('t-1', 1) })
    await openEditor()
    expect(document.querySelector('textarea')).toBeNull()
    expect(server.requests.some((r) => r.includes('annotations'))).toBe(false)
  })

  it('disables saving and says why when the limit is reached', async () => {
    const { server } = setup({ taskId: 't-1', attachments: saved('t-1', 5) })
    await openEditor()
    expect(byText('編集後の画像を追加')!.disabled).toBe(true)
    expect(document.body.textContent).toContain('上限の 5 枚に達している')
    expect(server.requests.some((r) => r.startsWith('POST') && r.includes('attachments'))).toBe(false)
  })

  it('adds the edited file to the pending list for a task that is not created yet', async () => {
    const pending = new File([new Uint8Array(10)], 'shot.png', { type: 'image/png' })
    const { box } = setup({ pending: [pending] })
    await openEditor()
    byText('編集後の画像を追加')!.click()
    await vi.waitFor(() => expect(box.files).toHaveLength(2))
    expect(box.files.map((f) => f.name)).toEqual(['shot.png', 'shot-edited.png'])
    expect(box.files[1]!.type).toBe('image/png')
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
