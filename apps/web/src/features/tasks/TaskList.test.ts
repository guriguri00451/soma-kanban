import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import { createFixtures, type MockFixtures } from '../../dev/fixtures'
import { createTestStores, loadAll } from '../../dev/test-harness'
import TaskList from './TaskList.svelte'

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

async function render({ projectId = null as string | null, selectedTaskId = null as string | null, fixtures = createFixtures() as MockFixtures } = {}) {
  const harness = createTestStores(fixtures)
  await loadAll(harness.stores)
  const onSelectTask = vi.fn()
  const { stores, api, ws } = harness
  component = mount(TaskList, { target: document.body, props: { stores, api, ws, projectId, selectedTaskId, onSelectTask } })
  flushSync()
  return { ...harness, onSelectTask }
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const rowIds = (status: string) =>
  [...(byTestId(`task-group-${status}`)?.querySelectorAll<HTMLElement>('.row') ?? [])].map((row) => row.dataset.testid!.replace('task-row-', ''))
const groupHead = (status: string) => byTestId(`task-group-${status}`)!.querySelector<HTMLButtonElement>('.group-head')!
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const titleInput = () => document.querySelector<HTMLInputElement>('[role="dialog"] input[type="text"]')!

async function openDialogAndSubmit(title: string): Promise<void> {
  document.querySelector<HTMLButtonElement>('.new-task')!.click()
  await tick()
  titleInput().value = title
  titleInput().dispatchEvent(new Event('input', { bubbles: true }))
  titleInput().closest('form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
}

describe('TaskList', () => {
  it('shows the groups from the most urgent one', async () => {
    await render()
    const groups = [...document.querySelectorAll<HTMLElement>('.group')].map((group) => group.dataset.testid)
    expect(groups).toEqual(['waiting', 'review', 'running', 'todo', 'done'].map((status) => `task-group-${status}`))
  })

  it('puts each task into the group of its status', async () => {
    await render()
    expect({ waiting: rowIds('waiting').sort(), review: rowIds('review').sort(), running: rowIds('running') }).toEqual({
      waiting: ['t-4', 't-5'],
      review: ['t-7', 't-8'],
      running: ['t-6'],
    })
  })

  it('collapses the done group by default and opens it on click', async () => {
    await render()
    expect(rowIds('done')).toEqual([])
    groupHead('done').click()
    await tick()
    expect(rowIds('done').sort()).toEqual(['t-10', 't-9'])
  })

  it('opens the done group when the selected task is inside it', async () => {
    await render({ selectedTaskId: 't-9' })
    expect(byTestId('task-row-t-9')?.getAttribute('aria-current')).toBe('true')
  })

  it('shows only the tasks of the selected project', async () => {
    await render({ projectId: 'p-godot' })
    const ids = [...document.querySelectorAll<HTMLElement>('.row')].map((row) => row.dataset.testid)
    expect(ids.sort()).toEqual(['task-row-t-3', 'task-row-t-8'])
  })

  it('nests a child under its parent in the group of the most urgent member', async () => {
    const fixtures = createFixtures()
    fixtures.tasks.find((task) => task.id === 't-5')!.parentId = 't-2'
    await render({ fixtures, projectId: 'p-site' })
    expect(rowIds('waiting')).toEqual(['t-2', 't-5'])
    expect(byTestId('task-row-t-5')!.dataset.depth).toBe('1')
  })

  it('calls back with the clicked task', async () => {
    const { onSelectTask } = await render()
    byTestId('task-row-t-7')!.click()
    expect(onSelectTask).toHaveBeenCalledWith('t-7')
  })

  it('moves a review task to waiting when a permission prompt arrives', async () => {
    const { stores } = await render()
    stores.progress.handleMessage({ type: 'task:progress', taskId: 't-7', line: 'Do you want to proceed?', sessionId: 's-3', permission: true })
    flushSync()
    expect(rowIds('waiting')).toContain('t-7')
  })

  it('shows the number of media on a review row', async () => {
    await render()
    await vi.waitFor(() => expect(byTestId('task-row-t-7')!.querySelector('.hint')?.textContent).toBe('画像 1 枚'))
  })

  it('creates a task from the dialog, closes it and lists the task', async () => {
    const { server } = await render({ projectId: 'p-game' })
    await openDialogAndSubmit('新しいタスク')
    await vi.waitFor(() => expect(dialog()).toBeNull())
    expect(server.state.tasks.find((task) => task.title === '新しいタスク')?.projectId).toBe('p-game')
    expect(byTestId('task-group-todo')!.textContent).toContain('新しいタスク')
  })

  it('uploads the attached images after creating the task', async () => {
    const { server, stores } = await render()
    // jsdom には添付のサムネイルが使う object URL が無い
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} }))
    const uploadMany = vi.spyOn(stores.attachments, 'uploadMany')
    document.querySelector<HTMLButtonElement>('.new-task')!.click()
    await tick()
    const picker = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="file"]')!
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'shot.png', { type: 'image/png' })
    Object.defineProperty(picker, 'files', { value: [file], configurable: true })
    picker.dispatchEvent(new Event('change', { bubbles: true }))
    await tick()
    titleInput().value = '画像つき'
    titleInput().dispatchEvent(new Event('input', { bubbles: true }))
    titleInput().closest('form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    await vi.waitFor(() => expect(dialog()).toBeNull())
    const created = server.state.tasks.find((task) => task.title === '画像つき')!
    expect(uploadMany).toHaveBeenCalledWith(created.id, [{ original: file }])
  })

  it('keeps the dialog open with the error and input when creation fails', async () => {
    const { server, stores } = await render()
    server.failNext('POST /api/tasks', 'git_error', 'worktree を作れませんでした')
    await openDialogAndSubmit('失敗するタスク')
    await vi.waitFor(() => expect(dialog()?.querySelector('.error')?.textContent).toContain('worktree を作れませんでした'))
    expect(titleInput().value).toBe('失敗するタスク')
    expect(stores.tasks.lastError).toBeNull()
  })
})
