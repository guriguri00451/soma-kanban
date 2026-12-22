import type { FinishPreview } from '@soma-kanban/shared'
import type { FinishResponse, Task } from '@soma-kanban/shared'
import { flushSync, mount, unmount } from 'svelte'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../../../lib/api/client'
import { createTestStores, loadAll } from '../../../dev/test-harness'
import ProjectsSection from '../../settings/ProjectsSection.svelte'
import ProjectPane from '../../shell/ProjectPane.svelte'
import { createFakeWs } from '../../terminal/test-support'
import DoneBody from '../DoneBody.svelte'
import FinishSection from './FinishSection.svelte'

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

const TASK_ID = 't-7'
const PR: FinishResponse = { mode: 'pr', prUrl: 'https://github.com/o/r/pull/1' }

async function render(options: { previews?: FinishPreview[]; finish?: () => Promise<FinishResponse> }) {
  const harness = createTestStores()
  await loadAll(harness.stores)
  const queue = [...(options.previews ?? [preview()])]
  const getFinishPreview = vi.fn(async () => queue.length > 1 ? queue.shift()! : queue[0]!)
  const finishTask = vi.fn(options.finish ?? (async () => PR))
  const task = harness.stores.tasks.items.find((candidate: Task) => candidate.id === TASK_ID)!
  const props = { task, stores: harness.stores, api: { ...harness.api, getFinishPreview, finishTask }, ws: createFakeWs() }
  component = mount(FinishSection, { target: document.body, props: { ...props, onBack: () => {} } })
  await settle()
  const showDoneBody = () => {
    unmount(component!)
    component = mount(DoneBody, { target: document.body, props })
    flushSync()
  }
  return { getFinishPreview, finishTask, props, showDoneBody }
}

describe('FinishSection', () => {
  it('プレビューを見せ、確定で expectedHead にプレビューの headSha を送り、PR の URL を新規タブで出す', async () => {
    const { finishTask } = await render({})
    expect(query('done-preview')?.textContent).toContain('task/x')
    confirmButton().click()
    await vi.waitFor(() => expect(query('done-pr-link')).not.toBeNull())
    expect(finishTask).toHaveBeenCalledWith(TASK_ID, { expectedHead: HEAD })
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
    await vi.waitFor(() => expect(confirmButton().disabled).toBe(false))
    expect(getFinishPreview).toHaveBeenCalledTimes(2)
    confirmButton().click()
    await vi.waitFor(() => expect(query('done-pr-link')).not.toBeNull())
    expect(finishTask).toHaveBeenLastCalledWith(TASK_ID, { expectedHead: nextHead })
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

const MERGE_SHA = 'c'.repeat(40)
const mergeResult = (isLocalBaseUpdated: boolean): FinishResponse => ({ mode: 'merge', mergedSha: MERGE_SHA, baseBranch: 'main', isLocalBaseUpdated })

describe('完了処理の mode ごとの表示', () => {
  it('pr は「PR を作る」を出す', async () => {
    await render({})
    expect(confirmButton().textContent?.trim()).toBe('PR を作る')
  })

  it('merge は実行前に base ブランチ名とコミット数を見せ、「main にマージする」を出す', async () => {
    await render({ previews: [preview({ mode: 'merge' })] })
    expect(confirmButton().textContent?.trim()).toBe('main にマージする')
    expect(query('done-plan')?.textContent).toMatch(/2 コミット.*main.*push/)
  })

  it('merge でも blockedReason があれば実行できない', async () => {
    const { finishTask } = await render({ previews: [preview({ mode: 'merge', canCreatePr: false, blockedReason: '衝突します' })] })
    expect(confirmButton().disabled).toBe(true)
    expect(query('done-blocked')?.textContent).toContain('衝突します')
    confirmButton().click()
    expect(finishTask).not.toHaveBeenCalled()
  })

  it('merge の成功はマージ先とコミットを出し、ローカル更新済みなら pull の案内を出さない', async () => {
    await render({ previews: [preview({ mode: 'merge' })], finish: async () => mergeResult(true) })
    confirmButton().click()
    await vi.waitFor(() => expect(query('done-merged')).not.toBeNull())
    expect(query('done-merged')?.textContent).toContain('main')
    expect(query('done-merged')?.textContent).toContain(MERGE_SHA.slice(0, 7))
    expect(query('done-local-stale')).toBeNull()
  })

  it('isLocalBaseUpdated=false はローカルを更新していないことと pull を案内する', async () => {
    await render({ previews: [preview({ mode: 'merge' })], finish: async () => mergeResult(false) })
    confirmButton().click()
    await vi.waitFor(() => expect(query('done-local-stale')).not.toBeNull())
    expect(query('done-local-stale')?.textContent).toContain('ローカルの main は更新していません。pull してください')
  })
})

describe('完了したタスクの表示', () => {
  it('実行した直後は結果を出す', async () => {
    const { showDoneBody } = await render({})
    confirmButton().click()
    await vi.waitFor(() => expect(query('done-success')).not.toBeNull())
    showDoneBody()
    expect(query('done-pr-link')?.getAttribute('href')).toBe(PR.mode === 'pr' ? PR.prUrl : '')
  })

  it('応答より先に完了の表示へ切り替わっても、届いた結果を出す', async () => {
    let resolveFinish: (value: FinishResponse) => void = () => {}
    const { showDoneBody } = await render({ finish: () => new Promise((resolve) => (resolveFinish = resolve)) })
    confirmButton().click()
    showDoneBody()
    expect(query('done-success')).toBeNull()
    resolveFinish(PR)
    await vi.waitFor(() => expect(query('done-pr-link')).not.toBeNull())
  })

  it('この画面で実行していなければ「完了しました」だけを出す', async () => {
    const { showDoneBody } = await render({})
    showDoneBody()
    expect(query('done-body')?.textContent).toContain('完了しました')
    expect(query('done-success')).toBeNull()
  })

  it('送信中に開き直しても、もう一度は送れない', async () => {
    const { finishTask, props } = await render({ finish: () => new Promise(() => {}) })
    confirmButton().click()
    unmount(component!)
    component = mount(FinishSection, { target: document.body, props: { ...props, onBack: () => {} } })
    await settle()
    expect(confirmButton().disabled).toBe(true)
    expect(finishTask).toHaveBeenCalledOnce()
  })
})

describe('完了処理モードの設定と見出し', () => {
  const modeLabel = () => query('project-finish-mode')?.textContent

  async function mountPane(projectId: string | null) {
    const { stores, api, server } = createTestStores()
    await loadAll(stores)
    component = mount(ProjectPane, {
      target: document.body,
      props: { stores, api, ws: createFakeWs(), projectId, selectedTaskId: null, onSelectTask: () => {}, tab: 'tasks' as const, onSelectTab: () => {} },
    })
    flushSync()
    return { stores, api, server }
  }

  it('見出しにプロジェクトのモードを出し、変更に追従する', async () => {
    const { stores } = await mountPane(createTestStores().server.state.projects[0]!.id)
    expect(modeLabel()).toBe('完了処理: PR')
    await stores.projects.setFinishMode(stores.projects.items[0]!.id, 'merge')
    flushSync()
    expect(modeLabel()).toBe('完了処理: merge')
    expect(stores.projects.items[0]!.isActive).toBe(true)
  })

  it('「すべて」ではモードを出さない', async () => {
    await mountPane(null)
    expect(query('project-finish-mode')).toBeNull()
  })

  async function chooseMerge(shouldFail: boolean) {
    const { stores, api, server } = createTestStores()
    await loadAll(stores)
    component = mount(ProjectsSection, { target: document.body, props: { api, stores } })
    flushSync()
    if (shouldFail) server.failNext('PATCH /api/projects', 'internal_error', '保存できません')
    const select = document.querySelector('select')!
    select.value = 'merge'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    return { server, select }
  }

  it('設定で merge を選ぶと PATCH で保存する', async () => {
    const { server } = await chooseMerge(false)
    await vi.waitFor(() => expect(server.state.projects[0]!.finishMode).toBe('merge'))
  })

  it('保存に失敗したら選択を戻してエラーを出す', async () => {
    const { select } = await chooseMerge(true)
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('保存できません'))
    expect(select.value).toBe('pr')
  })
})
