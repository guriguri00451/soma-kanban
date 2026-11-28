import { PLAN_END_MARKER, PLAN_START_MARKER, type Task } from '@soma-kanban/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import EditTaskDialog from './EditTaskDialog.svelte'

const baseTask: Task = {
  id: 't1', projectId: 'p1', title: '親', description: '依頼文', column: 'todo', order: 0, manualOverride: false,
  createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-29T00:00:00.000Z',
}

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

function render(description: string) {
  component = mount(EditTaskDialog, {
    target: document.body,
    props: { task: { ...baseTask, description }, onSubmit: vi.fn(async () => ({ ok: true as const })), onClose: vi.fn() },
  })
  flushSync()
}

const textarea = () => document.querySelector('textarea')!

describe('EditTaskDialog', () => {
  it('keeps the description box short when there is no plan section', () => {
    render('依頼文')
    expect(textarea().rows).toBe(4)
  })

  it('makes the description box tall enough to edit the plan when a plan section exists', () => {
    render(`依頼文\n\n${PLAN_START_MARKER}\n## 計画\n${PLAN_END_MARKER}`)
    expect(textarea().rows).toBe(16)
  })

  it('warns not to delete the markers when a plan section exists', () => {
    render(`依頼文\n\n${PLAN_START_MARKER}\n## 計画\n${PLAN_END_MARKER}`)
    expect(document.body.textContent).toContain('目印は消さないでください')
  })

  it('shows no marker warning without a plan section', () => {
    render('依頼文')
    expect(document.body.textContent).not.toContain('目印は消さないでください')
  })
})
