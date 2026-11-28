import type { Task } from '@soma-kanban/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, unmount } from 'svelte'
import type { AggregateSessionStatus } from '../../lib/stores'
import TaskCard from './TaskCard.svelte'

const task: Task = {
  id: 't1', projectId: 'p1', title: 'Fix login', description: '', column: 'todo', order: 0,
  manualOverride: false, createdAt: '', updatedAt: '', branch: 'task/fix-login',
}

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

function render(props: Partial<Parameters<typeof mount<any, any>>[1]['props']> = {}) {
  const handlers = { onPlay: vi.fn(), onOpenTerminal: vi.fn(), onOpenReview: vi.fn(), onDelete: vi.fn() }
  component = mount(TaskCard, {
    target: document.body,
    props: { task, projectName: 'my-game', status: 'none' as AggregateSessionStatus, ...handlers, ...props },
  })
  return handlers
}

describe('TaskCard', () => {
  it('calls onDelete with the task id when the delete button is clicked', () => {
    const handlers = render()
    document.querySelector<HTMLButtonElement>('button[aria-label^="タスクを削除"]')?.click()
    expect(handlers.onDelete).toHaveBeenCalledWith('t1')
  })

  it('shows the title, project badge and branch', () => {
    render()
    expect(document.body.textContent).toContain('Fix login')
    expect(document.body.textContent).toContain('my-game')
    expect(document.body.textContent).toContain('task/fix-login')
  })

  it('hides the status badge when there is no session', () => {
    render({ status: 'none' })
    expect(document.querySelector('[data-testid="status-badge"]')).toBeNull()
  })

  it.each([
    ['running', '実行中'],
    ['waiting', '入力待ち'],
    ['exited', '終了'],
    ['failed', 'エラー'],
  ] as const)('shows a text label for status %s', (status, label) => {
    render({ status })
    expect(document.querySelector('[data-testid="status-badge"]')?.textContent).toContain(label)
  })

  it('uses a distinct glyph for every status so color is not the only cue', () => {
    const glyphs = new Set<string>()
    for (const status of ['running', 'waiting', 'exited', 'failed'] as const) {
      render({ status })
      glyphs.add(document.querySelector('[data-testid="status-badge"] [aria-hidden]')?.textContent ?? '')
      unmount(component!)
      component = undefined
      document.body.innerHTML = ''
    }
    expect(glyphs.size).toBe(4)
  })

  it('calls the callbacks with the task id', () => {
    const handlers = render()
    const click = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label^="${name}"]`)!.click()
    click('Play')
    click('ターミナルを開く')
    click('レビューを開く')
    expect(handlers.onPlay).toHaveBeenCalledWith('t1')
    expect(handlers.onOpenTerminal).toHaveBeenCalledWith('t1')
    expect(handlers.onOpenReview).toHaveBeenCalledWith('t1')
  })

  it('gives every button an accessible name', () => {
    render()
    for (const button of document.querySelectorAll('button')) {
      expect(button.getAttribute('aria-label') || button.textContent?.trim()).toBeTruthy()
    }
  })

  it('uses the thumbnail src from the prop', () => {
    render({ thumbnailSrc: (id: string) => `blob:thumb-${id}` })
    expect(document.querySelector('img')?.getAttribute('src')).toBe('blob:thumb-t1')
  })

  it('shows a placeholder instead of an image when the prop returns nothing', () => {
    render({ thumbnailSrc: () => undefined })
    expect(document.querySelector('img')).toBeNull()
    expect(document.querySelector('.placeholder')).not.toBeNull()
  })
})

describe('TaskCard attachment badge', () => {
  it('shows the attachment count', () => {
    render({ attachmentCount: 3 })
    const badge = document.querySelector('[data-testid="attachment-badge"]')!
    expect(badge.textContent?.trim()).toBe('3')
    expect(badge.getAttribute('aria-label')).toBe('添付画像 3 枚')
  })

  it('hides the badge when there are no attachments', () => {
    render({ attachmentCount: 0 })
    expect(document.querySelector('[data-testid="attachment-badge"]')).toBeNull()
  })
})
