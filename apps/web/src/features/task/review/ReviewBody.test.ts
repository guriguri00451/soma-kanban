import { API_PATHS, type Annotation, type Media, type TaskAnnotation } from '@soma-kanban/shared'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFixtures } from '../../../dev/fixtures'
import { createTestStores, loadAll } from '../../../dev/test-harness'
import { ApiError } from '../../../lib/api/client'
import { installFakeCanvas, pointer, stubRect } from '../../review/test-support'
import { createFakeWs } from '../../terminal/test-support'
import ReviewBody from '../ReviewBody.svelte'
import { MESSAGE_REWORK_FAILED, MESSAGE_REWORK_NO_SESSION } from './rework-draft.svelte'

const TASK_ID = 't-7'

const media = (id: string, minute: number): Media => ({
  id,
  taskId: TASK_ID,
  kind: 'image',
  source: 'capture',
  path: `review/${id}.png`,
  createdAt: `2026-01-01T09:${String(minute).padStart(2, '0')}:00.000Z`,
})

let component: ReturnType<typeof mount> | undefined

beforeEach(() => {
  vi.useFakeTimers()
  URL.createObjectURL = vi.fn(() => 'blob:mock')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(640)
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(360)
  installFakeCanvas()
})

afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function settle(): Promise<void> {
  await vi.runAllTimersAsync()
  flushSync()
}

async function render(history: TaskAnnotation[] = [], items: Media[] = [media('m-1', 1), media('m-2', 2)]) {
  const harness = createTestStores({ ...createFixtures(), media: items })
  await loadAll(harness.stores)
  const getBlob = vi.fn(async (path: string) =>
    // jsdom の Blob には text() が無いので、本物の getBlob と同じく Response から作る
    path === API_PATHS.taskAnnotations(TASK_ID) ? new Response(JSON.stringify({ annotations: history })).blob() : new Blob(['x']),
  )
  const api = { ...harness.api, getBlob }
  const createAnnotation = vi.spyOn(api, 'createAnnotation').mockResolvedValue({ id: 'a-1' } as Annotation)
  vi.spyOn(api, 'uploadAnnotationImage').mockResolvedValue('img-1')
  const createTaskFeedback = vi
    .spyOn(api, 'createTaskFeedback')
    .mockResolvedValue({ instruction: { id: 'i-1', comment: '', sentAt: '2026-01-01T09:00:00.000Z' } })
  const task = harness.stores.tasks.items.find((candidate) => candidate.id === TASK_ID)!
  const props = { task, stores: harness.stores, api, ws: createFakeWs() }
  const show = async () => {
    component = mount(ReviewBody, { target: document.body, props })
    await settle()
  }
  await show()
  const remount = async () => {
    unmount(component!)
    await show()
  }
  return { createAnnotation, createTaskFeedback, remount }
}

const byTestId = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
const byText = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!
const textarea = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="直す点"]')!
const attached = () => document.querySelectorAll('[aria-label="差し戻しに添付する画像"] li')

async function click(element: HTMLElement): Promise<void> {
  element.click()
  await settle()
}

async function attach(mediaId: string, shouldDraw = false): Promise<void> {
  await click(document.querySelector<HTMLElement>(`[data-media-id="${mediaId}"]`)!)
  await click(byText('書き込む'))
  if (shouldDraw) {
    const canvas = document.querySelector('canvas[aria-label="書き込み用のキャンバス"]')!
    stubRect(canvas, { left: 0, top: 0, width: 640, height: 360 })
    pointer('pointerdown', canvas, 10, 20)
    pointer('pointermove', canvas, 100, 120)
    pointer('pointerup', canvas, 100, 120)
    flushSync()
  }
  await click(byText('差し戻しに添付'))
}

async function type(value: string): Promise<void> {
  textarea().value = value
  textarea().dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}

async function pressSend(init: KeyboardEventInit = { metaKey: true }): Promise<void> {
  textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }))
  await settle()
}

describe('review body: rework', () => {
  it('sends the comment with the red-pen image and strokes on Cmd+Enter', async () => {
    const { createAnnotation } = await render()
    await attach('m-1', true)
    await type('  ボタンを大きく  ')

    await pressSend()

    expect(createAnnotation.mock.calls).toEqual([
      [
        {
          mediaId: 'm-1',
          renderedImageId: 'img-1',
          strokes: [expect.objectContaining({ tool: 'pen', points: [{ x: 10, y: 20 }, { x: 100, y: 120 }] })],
          comment: 'ボタンを大きく',
        },
      ],
    ])
    expect(attached()).toHaveLength(0)
    expect(textarea().value).toBe('')
  })

  it('does not send on Enter alone or while the IME is composing', async () => {
    const { createAnnotation } = await render()
    await attach('m-1')

    await pressSend({})
    await pressSend({ metaKey: true, isComposing: true })

    expect(createAnnotation).not.toHaveBeenCalled()
  })

  it('does not send twice while the first send is pending, even after remounting', async () => {
    const { createAnnotation, remount } = await render()
    createAnnotation.mockReturnValue(new Promise(() => {}))
    await attach('m-1')

    await pressSend({ ctrlKey: true })
    await remount()
    await pressSend()

    expect(createAnnotation).toHaveBeenCalledOnce()
    expect(byTestId('rework-send')!.disabled).toBe(true)
    expect(byTestId('review-approve')!.disabled).toBe(true)
  })

  it('keeps only the unsent images and shows a fixed message when a send fails', async () => {
    const { createAnnotation } = await render()
    createAnnotation.mockResolvedValueOnce({ id: 'a-1' } as Annotation).mockRejectedValueOnce(new Error('/private/path'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await attach('m-1')
    await attach('m-2')
    await type('直して')

    await click(byTestId('rework-send')!)

    expect(attached()).toHaveLength(1)
    expect(textarea().value).toBe('直して')
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(MESSAGE_REWORK_FAILED)
  })

  it('explains when the server could not start a session', async () => {
    const { createAnnotation } = await render()
    createAnnotation.mockRejectedValue(new ApiError('session_not_running', 409, 'x'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await attach('m-1')

    await pressSend()

    expect(document.querySelector('[role="alert"]')?.textContent).toBe(MESSAGE_REWORK_NO_SESSION)
  })

  it('shows the instructions already sent to the task', async () => {
    await render([{ id: 'a-0', mediaId: 'm-1', comment: '前の指示', sentAt: '2026-01-01T09:00:00.000Z' }])

    await click(byTestId('rework-toggle')!)

    expect(document.querySelector('[aria-label="送った指示の履歴"]')?.textContent).toContain('前の指示')
  })
})

describe('review body: text-only rework', () => {
  it('sends only the trimmed text for a task without any media', async () => {
    const { createAnnotation, createTaskFeedback } = await render([], [])
    await click(byTestId('rework-toggle')!)
    await type('  余白を詰めて  ')

    await click(byTestId('rework-send')!)

    expect(createTaskFeedback.mock.calls).toEqual([[TASK_ID, { comment: '余白を詰めて' }]])
    expect(createAnnotation).not.toHaveBeenCalled()
    expect(textarea().value).toBe('')
  })

  it('does not send blank text', async () => {
    const { createTaskFeedback } = await render()
    await click(byTestId('rework-toggle')!)
    await type(' \n\u3000')

    await pressSend()

    expect(byTestId('rework-send')!.disabled).toBe(true)
    expect(createTaskFeedback).not.toHaveBeenCalled()
  })

  it('keeps the text and shows a fixed message when the send fails', async () => {
    const { createTaskFeedback } = await render()
    createTaskFeedback.mockRejectedValue(new Error('/private/path'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await click(byTestId('rework-toggle')!)
    await type('直して')

    await pressSend()

    expect(textarea().value).toBe('直して')
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(MESSAGE_REWORK_FAILED)
  })
})

describe('review body: approve', () => {
  it('switches to the finish section on OK and back again', async () => {
    await render()

    await click(byTestId('review-approve')!)
    expect(byTestId('finish-section')).not.toBeNull()
    expect(byTestId('review-approve')).toBeNull()

    await click(byTestId('finish-back')!)
    expect(byTestId('finish-section')).toBeNull()
    expect(byTestId('review-approve')).not.toBeNull()
  })
})
