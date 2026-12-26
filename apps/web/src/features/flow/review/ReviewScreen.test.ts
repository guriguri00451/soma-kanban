import type { Annotation, Media } from '@soma-kanban/shared'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFixtures } from '../../../dev/fixtures'
import { createTestStores } from '../../../dev/test-harness'
import { installFakeCanvas } from '../../review/test-support'
import ReviewScreen from './ReviewScreen.svelte'

const TASK_ID = 'task-x'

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

async function render(items: Media[]) {
  const harness = createTestStores({ ...createFixtures(), media: items })
  const api = { ...harness.api, getBlob: vi.fn(async () => new Blob(['x'])) }
  const onApprove = vi.fn()
  const onReject = vi.fn()
  component = mount(ReviewScreen, { target: document.body, props: { taskId: TASK_ID, stores: harness.stores, api, onApprove, onReject } })
  await vi.advanceTimersByTimeAsync(0)
  flushSync()
  vi.spyOn(api, 'uploadAnnotationImage').mockResolvedValue('img-1')
  return { onApprove, onReject, createAnnotation: vi.spyOn(api, 'createAnnotation').mockResolvedValue({ id: 'a-1' } as Annotation) }
}

const byText = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)

describe('ReviewScreen', () => {
  it('OK を押すと onApprove が呼ばれる', async () => {
    const { onApprove } = await render([media('m-1', 1)])
    ;(document.querySelector('[data-testid="review-approve"]') as HTMLButtonElement).click()
    expect(onApprove).toHaveBeenCalledOnce()
  })

  it('最新のメディアを大きく表示し、サムネイルで切り替えられる', async () => {
    await render([media('m-1', 1), media('m-2', 2)])
    expect(document.querySelectorAll('.strip .item')).toHaveLength(2)
    expect(document.querySelector('.strip .item')?.getAttribute('data-media-id')).toBe('m-2')
    expect(document.querySelector('.strip .item[aria-pressed="true"]')?.getAttribute('data-media-id')).toBe('m-2')
    ;(document.querySelector('.strip .item[data-media-id="m-1"]') as HTMLButtonElement).click()
    flushSync()
    expect(document.querySelector('.strip .item[aria-pressed="true"]')?.getAttribute('data-media-id')).toBe('m-1')
  })

  it('書き込み中は OK を押せない', async () => {
    await render([media('m-1', 1)])
    byText('書き込む')!.click()
    flushSync()
    expect((document.querySelector('[data-testid="review-approve"]') as HTMLButtonElement).disabled).toBe(true)
  })

  it('赤ペンを添えて差し戻すと、送信後に onReject が呼ばれる', async () => {
    const { onReject, createAnnotation } = await render([media('m-1', 1)])
    byText('書き込む')!.click()
    flushSync()
    byText('赤ペンを添えて差し戻す')!.click()
    await vi.runAllTimersAsync()
    flushSync()
    expect(createAnnotation).toHaveBeenCalledOnce()
    expect(onReject).toHaveBeenCalledOnce()
  })

  it('メディアが無いときは案内を出し、OK は押せる', async () => {
    const { onApprove } = await render([])
    expect(document.body.textContent).toContain('まだ画像も動画もありません')
    ;(document.querySelector('[data-testid="review-approve-empty"]') as HTMLButtonElement).click()
    expect(onApprove).toHaveBeenCalledOnce()
  })
})
