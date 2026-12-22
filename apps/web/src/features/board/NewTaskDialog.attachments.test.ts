import type { Project } from '@soma-kanban/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { createApiClient } from '../../lib/api/client'
import { AttachmentsStore } from '../../lib/stores/attachments.svelte'
import { createMockServer } from '../../dev/mock-api'
import NewTaskDialog from './NewTaskDialog.svelte'

const projects: Project[] = [{ id: 'p1', name: 'alpha', path: '/a', source: 'scan', isActive: true }]

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

describe('NewTaskDialog attachments', () => {
  it('passes the selected files to onSubmit so the parent can upload them after the task exists', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:test')
    URL.revokeObjectURL = vi.fn()
    const api = createApiClient({ fetch: createMockServer().fetch })
    const onSubmit = vi.fn().mockResolvedValue({ ok: true })
    component = mount(NewTaskDialog, {
      target: document.body,
      props: { projects, initialProjectId: 'p1', onSubmit, onClose: vi.fn(), attachments: { api, store: new AttachmentsStore(api) } },
    })
    flushSync()

    const input = document.querySelector<HTMLInputElement>('[data-testid="attachment-input"]')!
    const file = new File([new Uint8Array(10)], 'shot.png', { type: 'image/png' })
    Object.defineProperty(input, 'files', { value: [file] })
    input.dispatchEvent(new Event('change', { bubbles: true }))
    flushSync()
    const title = document.querySelector<HTMLInputElement>('input[type="text"]')!
    title.value = 'With image'
    title.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))

    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalled())
    expect(onSubmit.mock.calls[0]![1]).toEqual([{ original: file }])
  })
})
