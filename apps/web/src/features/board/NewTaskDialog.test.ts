import type { Project } from '@soma-kanban/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import NewTaskDialog, { type SubmitResult } from './NewTaskDialog.svelte'

const projects: Project[] = [
  { id: 'p1', name: 'alpha', path: '/a', source: 'scan', isActive: true },
  { id: 'p2', name: 'beta', path: '/b', source: 'manual', isActive: true },
]

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

function render(onSubmit: (r: any) => Promise<SubmitResult>, initialProjectId: string | null = null) {
  const onClose = vi.fn()
  component = mount(NewTaskDialog, { target: document.body, props: { projects, initialProjectId, onSubmit, onClose } })
  flushSync()
  return { onClose }
}

const titleInput = () => document.querySelector<HTMLInputElement>('input[type="text"]')!
const form = () => document.querySelector('form')!
function type(value: string) {
  titleInput().value = value
  titleInput().dispatchEvent(new Event('input', { bubbles: true }))
}
const submit = () => form().dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))

describe('NewTaskDialog', () => {
  it('defaults the project to the filtered one and worktree to on', () => {
    render(async () => ({ ok: true }), 'p2')
    expect(document.querySelector<HTMLSelectElement>('select')!.value).toBe('p2')
    expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true)
  })

  it('does not submit and shows an error when the title is empty', async () => {
    const onSubmit = vi.fn(async () => ({ ok: true }) as SubmitResult)
    render(onSubmit)
    submit()
    await tick()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('タイトル')
  })

  it('does not submit a whitespace-only title', async () => {
    const onSubmit = vi.fn(async () => ({ ok: true }) as SubmitResult)
    render(onSubmit)
    type('   　 ')
    submit()
    await tick()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('submits a trimmed title with the selected options', async () => {
    const onSubmit = vi.fn(async () => ({ ok: true }) as SubmitResult)
    render(onSubmit, 'p1')
    type('  Add boss  ')
    submit()
    await tick()
    expect(onSubmit).toHaveBeenCalledWith({ projectId: 'p1', title: 'Add boss', description: undefined, createWorktree: true })
  })

  it('ignores a second submit while the first is in flight', async () => {
    let finish!: (r: SubmitResult) => void
    const onSubmit = vi.fn(() => new Promise<SubmitResult>((resolve) => (finish = resolve)))
    render(onSubmit)
    type('Task')
    submit()
    submit()
    await tick()
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true)
    finish({ ok: true })
  })

  it('keeps the input and shows the error when the submit fails', async () => {
    render(async () => ({ ok: false, message: 'git worktree に失敗しました' }))
    type('Keep me')
    submit()
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('git worktree'))
    expect(titleInput().value).toBe('Keep me')
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false)
  })

  it('closes on Escape', () => {
    const { onClose } = render(async () => ({ ok: true }))
    document.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('is an accessible modal dialog and focuses the title input', () => {
    render(async () => ({ ok: true }))
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy()
    expect(document.activeElement).toBe(titleInput())
  })

  it('keeps Tab focus inside the dialog', () => {
    render(async () => ({ ok: true }))
    const buttons = document.querySelectorAll<HTMLButtonElement>('button')
    const last = buttons[buttons.length - 1]!
    last.focus()
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    last.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(document.querySelector('[role="dialog"]')!.contains(document.activeElement)).toBe(true)
  })

  it('returns focus to the opener when it is destroyed', () => {
    const opener = document.createElement('button')
    document.body.append(opener)
    opener.focus()
    render(async () => ({ ok: true }))
    expect(document.activeElement).not.toBe(opener)
    unmount(component!)
    component = undefined
    expect(document.activeElement).toBe(opener)
  })
})
