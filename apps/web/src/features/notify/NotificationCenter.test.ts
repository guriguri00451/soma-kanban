import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import type { NotifyLevel } from '@soma-kanban/shared'
import { NotificationsStore } from '../../lib/stores/notifications.svelte'
import NotificationCenter from './NotificationCenter.svelte'

let component: ReturnType<typeof mount> | undefined

afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

function render(onOpenTask?: (taskId: string) => void) {
  const notifications = new NotificationsStore()
  component = mount(NotificationCenter, {
    target: document.body,
    props: { notifications, onOpenTask, taskTitleOf: (id: string) => `タスク名 ${id}` },
  })
  flushSync()
  return notifications
}
const push = (store: NotificationsStore, title: string, level: NotifyLevel = 'info', taskId?: string) => {
  store.handleMessage({ type: 'notify', title, body: '', level, taskId })
  flushSync()
}
const bell = () => document.querySelector<HTMLButtonElement>('.bell')!
const openPanel = () => {
  bell().click()
  flushSync()
}

describe('NotificationCenter', () => {
  it('shows no badge without unread notifications', () => {
    render()
    expect(document.querySelector('[data-testid="unread-badge"]')).toBeNull()
  })

  it('shows the unread count on the badge and in the bell name', () => {
    const store = render()
    push(store, 'a')
    push(store, 'b')
    expect(document.querySelector('[data-testid="unread-badge"]')?.textContent).toBe('2')
    expect(bell().getAttribute('aria-label')).toContain('2')
  })

  it('lists newest first inside a named list', () => {
    const store = render()
    push(store, '古い')
    push(store, '新しい')
    openPanel()
    const list = document.querySelector('ul[role="list"]')!
    expect(list.getAttribute('aria-label')).toBeTruthy()
    expect(Array.from(list.querySelectorAll('.title')).map((el) => el.textContent)).toEqual(['新しい', '古い'])
  })

  it.each([
    ['info', '情報'],
    ['success', '成功'],
    ['warning', '警告'],
    ['error', 'エラー'],
  ] as const)('labels %s with text, not only color', (level, label) => {
    const store = render()
    push(store, 'x', level)
    openPanel()
    expect(document.querySelector('.level')?.textContent).toContain(label)
  })

  it('shows the task name and the time the notification arrived', () => {
    const store = render()
    push(store, 'x', 'info', 't-1')
    openPanel()
    expect(document.querySelector('.task')?.textContent).toBe('タスク名 t-1')
    expect(document.querySelector('time')).not.toBeNull()
  })

  it('marks everything read', () => {
    const store = render()
    push(store, 'a')
    openPanel()
    Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'すべて既読')!.click()
    flushSync()
    expect(store.unreadCount).toBe(0)
    expect(document.querySelector('[data-testid="unread-badge"]')).toBeNull()
  })

  it('opens the task and closes the panel when an item is clicked', () => {
    const onOpenTask = vi.fn()
    const store = render(onOpenTask)
    push(store, 'a', 'success', 't-7')
    openPanel()
    document.querySelector<HTMLButtonElement>('.item')!.click()
    flushSync()
    expect(onOpenTask).toHaveBeenCalledWith('t-7')
    expect(document.querySelector('#notification-panel')).toBeNull()
  })

  it('disables items that have no task', () => {
    const store = render()
    push(store, 'a')
    openPanel()
    expect(document.querySelector<HTMLButtonElement>('.item')!.disabled).toBe(true)
  })

  it('exposes the open state on the bell and closes with Escape', () => {
    render()
    openPanel()
    expect(bell().getAttribute('aria-expanded')).toBe('true')
    document.querySelector('.center')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    flushSync()
    expect(bell().getAttribute('aria-expanded')).toBe('false')
  })

  it('shows an empty message when there are no notifications', () => {
    render()
    openPanel()
    expect(document.body.textContent).toContain('通知はありません')
  })
})
