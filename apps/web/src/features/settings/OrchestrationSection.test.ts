import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { createTestStores } from '../../dev/test-harness'
import OrchestrationSection from './OrchestrationSection.svelte'

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

async function render() {
  const harness = createTestStores()
  component = mount(OrchestrationSection, { target: document.body, props: { api: harness.api } })
  flushSync()
  await vi.waitFor(() => {
    if (!document.querySelector('select')) throw new Error('not loaded')
  })
  return harness
}

const select = (slot: string) => document.querySelector<HTMLSelectElement>(`#orchestration-${slot}`)!

describe('OrchestrationSection', () => {
  it('shows the saved preset for a slot and marks unassigned slots', async () => {
    await render()
    expect(select('coordinator').value).toBe('preset-claude')
    expect(document.querySelector('[data-testid="unset-worker"]')).not.toBeNull()
  })

  it('saves the chosen preset through the API', async () => {
    const { api } = await render()
    select('worker').value = 'preset-codex'
    select('worker').dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(async () => {
      expect((await api.getOrchestrationSettings()).presets.worker).toBe('preset-codex')
    })
  })

  it('reverts the selection and shows the error when saving fails', async () => {
    const { server } = await render()
    server.failNext('PUT /api/orchestration/settings', 'internal_error', '保存に失敗')
    select('worker').value = 'preset-codex'
    select('worker').dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => {
      if (!document.querySelector('.status.error')) throw new Error('no error')
    })
    expect(select('worker').value).toBe('')
  })

  it('shows an error with retry when settings cannot be loaded', async () => {
    const harness = createTestStores()
    harness.server.failNext('GET /api/orchestration/settings', 'internal_error', '読めない')
    component = mount(OrchestrationSection, { target: document.body, props: { api: harness.api } })
    await vi.waitFor(() => {
      if (!document.querySelector('[data-testid="orchestration-error"]')) throw new Error('no error')
    })
    expect(document.querySelector('[data-testid="orchestration-error"]')?.textContent).toContain('読めない')
  })
})
