import type { FinishPreview } from '@soma-kanban/shared'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../lib/api/client'
import { createTestStores } from '../../../dev/test-harness'
import DoneScreen from './DoneScreen.svelte'

const HEAD = 'a'.repeat(40)
const preview = (overrides: Partial<FinishPreview> = {}): FinishPreview => ({
  mode: 'pr',
  branch: 'task/x',
  baseBranch: 'main',
  commitCount: 2,
  diffStat: ' a.ts | 2 +-',
  headSha: HEAD,
  canCreatePr: true,
  ...overrides,
})

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

const settle = async () => {
  await vi.waitFor(() => expect(document.querySelector('[data-testid="done-loading"]')).toBeNull())
  flushSync()
}
const query = (id: string) => document.querySelector(`[data-testid="${id}"]`)
const confirmButton = () => query('done-confirm') as HTMLButtonElement

async function render(options: { previews?: FinishPreview[]; finish?: () => Promise<{ mode: 'pr'; prUrl: string }> }) {
  const { api } = createTestStores()
  const queue = [...(options.previews ?? [preview()])]
  const getFinishPreview = vi.fn(async () => queue.length > 1 ? queue.shift()! : queue[0]!)
  const finishTask = vi.fn(options.finish ?? (async () => ({ mode: 'pr' as const, prUrl: 'https://github.com/o/r/pull/1' })))
  component = mount(DoneScreen, { target: document.body, props: { taskId: 't-1', api: { ...api, getFinishPreview, finishTask } } })
  await settle()
  return { getFinishPreview, finishTask }
}

describe('DoneScreen', () => {
  it('プレビューを見せ、確定で expectedHead にプレビューの headSha を送り、PR の URL を新規タブで出す', async () => {
    const { finishTask } = await render({})
    expect(query('done-preview')?.textContent).toContain('task/x')
    confirmButton().click()
    await vi.waitFor(() => expect(query('done-pr-link')).not.toBeNull())
    expect(finishTask).toHaveBeenCalledWith('t-1', { expectedHead: HEAD })
    const link = query('done-pr-link') as HTMLAnchorElement
    expect(link.getAttribute('href')).toBe('https://github.com/o/r/pull/1')
    expect(link.target).toBe('_blank')
    expect(link.rel).toBe('noopener noreferrer')
  })

  it('gh が無い（canCreatePr=false）と確定ボタンを無効にして blockedReason を出す', async () => {
    const { finishTask } = await render({ previews: [preview({ canCreatePr: false, blockedReason: 'PR を作れません（gh が見つかりません）' })] })
    expect(confirmButton().disabled).toBe(true)
    expect(query('done-blocked')?.textContent).toContain('gh が見つかりません')
    confirmButton().click()
    expect(finishTask).not.toHaveBeenCalled()
  })

  it('HEAD 不一致の 409 ではプレビューを取り直し、「内容が変わりました」を出して、新しい headSha で再確認できる', async () => {
    const nextHead = 'b'.repeat(40)
    let calls = 0
    const { getFinishPreview, finishTask } = await render({
      previews: [preview(), preview({ headSha: nextHead, commitCount: 3 })],
      finish: async () => {
        if (calls++ === 0) throw new ApiError('conflict', 409, 'head_mismatch')
        return { mode: 'pr' as const, prUrl: 'https://github.com/o/r/pull/2' }
      },
    })
    confirmButton().click()
    await vi.waitFor(() => expect(query('done-changed')).not.toBeNull())
    expect(getFinishPreview).toHaveBeenCalledTimes(2)
    expect(confirmButton().disabled).toBe(false)
    confirmButton().click()
    await vi.waitFor(() => expect(query('done-pr-link')).not.toBeNull())
    expect(finishTask).toHaveBeenLastCalledWith('t-1', { expectedHead: nextHead })
  })

  it('完了済みの再送の 409 は「内容が変わりました」にせず、固定文言を出して再送させない', async () => {
    const { getFinishPreview } = await render({
      finish: async () => {
        throw new ApiError('conflict', 409, 'このタスクは完了処理が済んでいます')
      },
    })
    confirmButton().click()
    await vi.waitFor(() => expect(query('done-conflict')).not.toBeNull())
    expect(query('done-conflict')?.textContent).toContain('完了処理が済んでいます')
    expect(query('done-changed')).toBeNull()
    expect(confirmButton().disabled).toBe(true)
    expect(getFinishPreview).toHaveBeenCalledOnce()
  })

  it('送信中は無効になり、連打しても finish は 1 回しか呼ばれない', async () => {
    let resolveFinish: (value: { mode: 'pr'; prUrl: string }) => void = () => {}
    const { finishTask } = await render({ finish: () => new Promise((resolve) => (resolveFinish = resolve)) })
    confirmButton().click()
    confirmButton().click()
    flushSync()
    expect(confirmButton().disabled).toBe(true)
    expect(finishTask).toHaveBeenCalledOnce()
    resolveFinish({ mode: 'pr' as const, prUrl: 'https://github.com/o/r/pull/3' })
    await vi.waitFor(() => expect(query('done-pr-link')).not.toBeNull())
  })

  it.each(['javascript:alert(1)', 'data:text/html,x'])('%s の URL はリンクにしない', async (prUrl) => {
    await render({ finish: async () => ({ mode: 'pr' as const, prUrl }) })
    confirmButton().click()
    await vi.waitFor(() => expect(query('done-success')).not.toBeNull())
    expect(query('done-pr-link')).toBeNull()
    expect(document.querySelector('a[href]')).toBeNull()
    expect(query('done-pr-unsafe')).not.toBeNull()
  })

  it('その他の失敗はメッセージを出し、もう一度押せる', async () => {
    await render({
      finish: async () => {
        throw new ApiError('git_error', 422, 'push に失敗しました')
      },
    })
    confirmButton().click()
    await vi.waitFor(() => expect(query('done-submit-error')?.textContent).toContain('push に失敗しました'))
    expect(confirmButton().disabled).toBe(false)
  })
})
