import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import { createFixtures, type MockFixtures } from '../../dev/fixtures'
import { createTestStores, loadAll } from '../../dev/test-harness'
import { ApiError } from '../../lib/api/client'
import { createRunViewProps as createReactiveProps } from '../flow/run/test-props.svelte'
import TaskPane from '../shell/TaskPane.svelte'
import { DEFAULT_PRESET_STORAGE_KEY } from '../terminal/default-preset'
import { createFakeWs } from '../terminal/test-support'

let component: ReturnType<typeof mount> | undefined

beforeEach(() => {
  // jsdom には無い。添付のサムネイルが使う
  Object.assign(URL, { createObjectURL: () => 'blob:attachment', revokeObjectURL: () => {} })
})

afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  localStorage.clear()
})

async function settle(): Promise<void> {
  await tick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  flushSync()
}

async function open(taskId: string, fixtures: MockFixtures = createFixtures()) {
  const harness = createTestStores(fixtures)
  await loadAll(harness.stores)
  const onSelectTask = vi.fn()
  const { stores, api } = harness
  const props = createReactiveProps({ stores, api, ws: createFakeWs(), projectId: null, taskId: taskId as string | null, onSelectTask })
  component = mount(TaskPane, { target: document.body, props })
  await settle()
  return { ...harness, props, onSelectTask }
}

const byTestId = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
const click = async (id: string) => {
  byTestId(id)!.click()
  await settle()
}
const dialog = () => document.querySelector('[role="alertdialog"]')

describe('task pane: delete', () => {
  it('does not delete anything before the confirmation', async () => {
    const { api } = await open('t-1')
    const deleteTask = vi.spyOn(api, 'deleteTask')

    await click('task-delete')

    expect(dialog()).not.toBeNull()
    expect(deleteTask).not.toHaveBeenCalled()
  })

  it('closes the dialog without deleting on cancel', async () => {
    const { api, onSelectTask } = await open('t-1')
    const deleteTask = vi.spyOn(api, 'deleteTask')
    await click('task-delete')

    await click('delete-cancel')

    expect({ isOpen: dialog() !== null, calls: deleteTask.mock.calls.length, selects: onSelectTask.mock.calls.length }).toEqual({
      isOpen: false,
      calls: 0,
      selects: 0,
    })
  })

  it('deletes the task once on a double click and clears the selection', async () => {
    const { api, stores, onSelectTask } = await open('t-1')
    const deleteTask = vi.spyOn(api, 'deleteTask').mockResolvedValue(undefined)
    await click('task-delete')

    byTestId('delete-confirm')!.click()
    byTestId('delete-confirm')!.click()
    await settle()

    expect(deleteTask.mock.calls).toEqual([['t-1']])
    expect(onSelectTask.mock.calls).toEqual([[null]])
    expect(stores.tasks.items.some((task) => task.id === 't-1')).toBe(false)
  })

  it('keeps the task and shows the reason when the server refuses', async () => {
    const { api, stores, onSelectTask } = await open('t-4')
    const reason = 'worktree を削除できないためタスクを削除しませんでした'
    vi.spyOn(api, 'deleteTask').mockRejectedValue(new ApiError('git_error', 500, reason))
    await click('task-delete')

    await click('delete-confirm')

    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(reason)
    expect(byTestId('delete-confirm')!.disabled).toBe(false)
    expect(stores.tasks.lastError).toBeNull()
    expect(stores.tasks.items.some((task) => task.id === 't-4')).toBe(true)
    expect(onSelectTask).not.toHaveBeenCalled()
  })

  it('closes the dialog without deleting when another task is selected', async () => {
    const { api, props } = await open('t-1')
    const deleteTask = vi.spyOn(api, 'deleteTask')
    await click('task-delete')

    props.taskId = 't-2'
    await settle()

    expect(dialog()).toBeNull()
    expect(deleteTask).not.toHaveBeenCalled()
  })

  it('keeps the new selection and does not resend while a delete is pending', async () => {
    const { api, props, onSelectTask } = await open('t-1')
    let finish = () => {}
    const deleteTask = vi.spyOn(api, 'deleteTask').mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)))
    await click('task-delete')
    await click('delete-confirm')

    props.taskId = 't-2'
    await settle()
    props.taskId = 't-1'
    await settle()
    await click('task-delete')
    await click('delete-confirm')
    props.taskId = 't-2'
    await settle()
    finish()
    await settle()

    expect(deleteTask.mock.calls).toEqual([['t-1']])
    expect(onSelectTask).not.toHaveBeenCalled()
  })

  it.each([
    ['a task with a worktree', 't-4', ['worktree はフォルダごと削除', 'git が無視しているファイルも消えます', '/tmp/wt/title'], ['task/add-a-title-screen']],
    ['a task without a worktree', 't-1', ['タスクと説明'], ['プロジェクトのフォルダの中のファイル']],
  ])('lists what is removed and kept for %s', async (_name, taskId, removed, kept) => {
    await open(taskId)

    await click('task-delete')

    for (const text of removed) expect(byTestId('delete-removed')!.textContent).toContain(text)
    for (const text of kept) expect(byTestId('delete-kept')!.textContent).toContain(text)
  })

  it('says that running sessions are stopped and when an aborted delete has already stopped them', async () => {
    await open('t-4')

    await click('task-delete')

    expect(dialog()!.textContent).toContain('実行中のセッションと Play は停止します（実行中でも削除できます）')
    expect(dialog()!.textContent).toContain('削除前に worktree に未コミットの変更があれば、何も止めずに削除を中止します')
    expect(dialog()!.textContent).toContain('セッションと Play を止めたうえで削除を中止します（タスクと worktree は残ります）')
  })

  it('counts the child tasks that stay', async () => {
    const fixtures = createFixtures()
    fixtures.tasks.find((task) => task.id === 't-2')!.parentId = 't-1'
    await open('t-1', fixtures)

    await click('task-delete')

    expect(byTestId('delete-kept')!.textContent).toContain('子タスク 1 件')
  })
})

describe('task pane: sessions', () => {
  const stopRequests = (requests: string[]) => requests.filter((request) => request.endsWith('/stop'))
  const pick = async (presetId: string) => {
    const select = document.querySelector<HTMLSelectElement>('[data-testid="session-preset"]')!
    select.value = presetId
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
  }
  const picked = () => document.querySelector<HTMLSelectElement>('[data-testid="session-preset"]')!.value

  it('stops the chosen session once on a double click', async () => {
    const { server } = await open('t-4')
    const stopButton = document.querySelector<HTMLButtonElement>('[data-session-id="s-6"] [data-testid="session-stop"]')!

    stopButton.click()
    stopButton.click()
    await settle()

    expect(stopRequests(server.requests)).toEqual(['POST /api/sessions/s-6/stop'])
    expect(document.querySelector('[data-session-id="s-6"]')).toBeNull()
  })

  it('adds one session with the chosen preset even while another is alive', async () => {
    const { server } = await open('t-6')
    await pick('preset-codex')

    byTestId('session-add')!.click()
    byTestId('session-add')!.click()
    await settle()

    const added = server.state.sessions.filter((session) => session.taskId === 't-6' && session.id !== 's-5')
    expect(added.map((session) => session.presetId)).toEqual(['preset-codex'])
  })

  it('preselects the default preset and does not save another choice as the default', async () => {
    localStorage.setItem(DEFAULT_PRESET_STORAGE_KEY, 'preset-gemini')
    await open('t-1')
    const initial = picked()

    await pick('preset-codex')

    expect({ initial, saved: localStorage.getItem(DEFAULT_PRESET_STORAGE_KEY) }).toEqual({
      initial: 'preset-gemini',
      saved: 'preset-gemini',
    })
  })

  it('does not start a session just by opening a task', async () => {
    localStorage.setItem(DEFAULT_PRESET_STORAGE_KEY, 'preset-gemini')
    const { server } = await open('t-1')

    expect(server.requests).not.toContain('POST /api/sessions')
  })

  it('offers nothing for a done task without live sessions', async () => {
    await open('t-9')

    expect(byTestId('task-sessions')).toBeNull()
  })
})

describe('task pane: play', () => {
  const button = (text: string) =>
    [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === text)

  it('starts and stops the play of a task in review', async () => {
    const { server } = await open('t-7')
    await click('play-open')

    button('▶ 起動')!.click()
    await settle()
    button('停止')!.closest('.panel')!.querySelector<HTMLButtonElement>('.center button')!.click()
    await settle()

    expect(server.requests.filter((request) => request.startsWith('POST /api/tasks/t-7/play'))).toEqual([
      'POST /api/tasks/t-7/play',
      'POST /api/tasks/t-7/play/stop',
    ])
  })

  it('opens the panel by itself when the play is already running', async () => {
    const harness = await open('t-1')
    await harness.api.startPlay('t-7')

    harness.props.taskId = 't-7'
    await settle()

    expect(document.querySelector('[aria-label="Play プレビュー"]')).not.toBeNull()
  })

  it('is not offered for a task that has not started', async () => {
    await open('t-1')

    expect(byTestId('play-open')).toBeNull()
  })
})
