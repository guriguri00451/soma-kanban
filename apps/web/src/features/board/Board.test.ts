import type { TaskColumn } from '@soma-kanban/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import { createFixtures } from '../../dev/fixtures'
import { createTestStores, loadAll } from '../../dev/test-harness'
import Board from './Board.svelte'

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

async function render(fixtures = createFixtures(), thumbnailSrc?: (id: string) => string | undefined) {
  const harness = createTestStores(fixtures)
  await loadAll(harness.stores)
  const handlers = { onPlay: vi.fn(), onOpenTerminal: vi.fn(), onOpenReview: vi.fn() }
  component = mount(Board, { target: document.body, props: { stores: harness.stores, thumbnailSrc, ...handlers } })
  flushSync()
  return { ...harness, handlers }
}

const column = (id: TaskColumn) => document.querySelector<HTMLElement>(`[data-column="${id}"]`)!
const titlesIn = (id: TaskColumn) => Array.from(column(id).querySelectorAll('h3')).map((h) => h.textContent)

describe('Board', () => {
  it('shows the four columns in order', async () => {
    await render()
    const headings = Array.from(document.querySelectorAll('h2')).map((h) => h.textContent)
    expect(headings).toEqual(['Todo', 'In Progress', 'Review', 'Done'])
  })

  it('orders cards by task order within a column', async () => {
    const fixtures = createFixtures()
    fixtures.tasks = fixtures.tasks.filter((t) => t.column === 'todo')
    const [first, second, third] = fixtures.tasks
    first!.order = 2
    second!.order = 0
    third!.order = 1
    await render(fixtures)
    expect(titlesIn('todo')).toEqual([second!.title, third!.title, first!.title])
  })

  it('shows the task count in each column header', async () => {
    await render()
    expect(document.querySelector('[data-testid="count-todo"]')?.textContent).toBe('3')
    expect(document.querySelector('[data-testid="count-in_progress"]')?.textContent).toBe('3')
    expect(document.querySelector('[data-testid="count-review"]')?.textContent).toBe('2')
    expect(document.querySelector('[data-testid="count-done"]')?.textContent).toBe('2')
  })

  it('shows only the selected project and updates the counts', async () => {
    const { stores } = await render()
    stores.projects.select('p-site')
    await tick()
    expect(document.querySelector('[data-testid="count-todo"]')?.textContent).toBe('1')
    expect(titlesIn('todo')).toEqual(['Fix the hero section on mobile'])
  })

  it('shows a project badge and the aggregated session status on cards', async () => {
    await render()
    const runningCard = Array.from(document.querySelectorAll('article')).find((a) => a.textContent?.includes('Add a title screen'))!
    expect(runningCard.textContent).toContain('space-shooter')
    expect(runningCard.querySelector('[data-testid="status-badge"]')?.textContent).toContain('実行中')
  })

  it('passes the thumbnail src through to cards', async () => {
    await render(createFixtures(), (taskId) => (taskId === 't-7' ? 'blob:review-thumb' : undefined))
    expect(document.querySelectorAll('img')).toHaveLength(1)
    expect(document.querySelector('img')?.getAttribute('src')).toBe('blob:review-thumb')
  })

  it('shows a drop hint in empty columns only', async () => {
    const fixtures = createFixtures()
    fixtures.tasks = fixtures.tasks.filter((t) => t.column !== 'done')
    await render(fixtures)
    expect(column('done').textContent).toContain('ここにドロップ')
    expect(column('todo').textContent).not.toContain('ここにドロップ')
  })

  it('guides the user to add a project when there are no projects and no tasks', async () => {
    const fixtures = createFixtures()
    fixtures.projects = []
    fixtures.tasks = []
    await render(fixtures)
    expect(document.querySelector('[data-testid="empty-guide"]')?.textContent).toContain('設定からプロジェクトを追加')
  })

  it('guides the user to create a task when projects exist but no tasks', async () => {
    const fixtures = createFixtures()
    fixtures.tasks = []
    await render(fixtures)
    expect(document.querySelector('[data-testid="empty-guide"]')?.textContent).toContain('新規タスクを作ってください')
  })

  it('moves the task via the store when the zone reports a drop into another column', async () => {
    const { stores, server } = await render()
    const reviewZone = column('review').querySelector('.zone')!
    const items = [...stores.tasks.byColumn('review'), stores.tasks.items.find((t) => t.id === 't-2')!]
    reviewZone.dispatchEvent(
      new CustomEvent('finalize', { detail: { items, info: { id: 't-2', trigger: 'droppedIntoZone', source: 'pointer' } } }),
    )
    await vi.waitFor(() => expect(server.state.tasks.find((t) => t.id === 't-2')).toMatchObject({ column: 'review' }))
    await vi.waitFor(() => expect(titlesIn('review')).toContain('Fix the hero section on mobile'))
  })

  it('does not call the API when a card is dropped back where it was', async () => {
    const { stores, server } = await render()
    const before = server.requests.length
    column('todo').querySelector('.zone')!.dispatchEvent(
      new CustomEvent('finalize', {
        detail: { items: stores.tasks.byColumn('todo'), info: { id: 't-1', trigger: 'droppedIntoZone', source: 'pointer' } },
      }),
    )
    await tick()
    expect(server.requests).toHaveLength(before)
  })

  it('exposes cards as keyboard-focusable list items', async () => {
    await render()
    const slot = column('todo').querySelector<HTMLElement>('.slot')!
    expect(slot.tabIndex).toBe(0)
    expect(column('todo').querySelector('.zone')!.getAttribute('role')).toBe('list')
  })

  it('moves a card with the keyboard and commits once when the drag ends', async () => {
    const { server } = await render()
    // in_progress は [t-4(game), t-5(site), t-6(game)]。t-4 を 2 つ下げると、同じプロジェクトの中では末尾（order 1）になる
    const zone = column('in_progress').querySelector('.zone')!
    const slots = () => Array.from(zone.querySelectorAll<HTMLElement>('.slot'))
    const press = (el: HTMLElement, key: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    slots()[0]!.focus()
    press(slots()[0]!, 'Enter')
    await tick()
    press(slots()[0]!, 'ArrowDown')
    await tick()
    press(slots()[1]!, 'ArrowDown')
    await tick()
    const moveCalls = () => server.requests.filter((request) => request.startsWith('POST /api/tasks/') && request.endsWith('/move'))
    expect(moveCalls()).toHaveLength(0)
    press(slots()[2]!, 'Enter')
    await vi.waitFor(() => expect(server.state.tasks.find((t) => t.id === 't-4')?.order).toBe(1))
    expect(moveCalls()).toHaveLength(1)
  })
})
