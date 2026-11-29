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

const modelSelect = (slot: string) => document.querySelector<HTMLSelectElement>(`#orchestration-model-${slot}`)!
const change = (element: HTMLSelectElement | HTMLInputElement, value: string) => {
  element.value = value
  element.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('OrchestrationSection models', () => {
  it('saves the chosen model alias together with the presets', async () => {
    const { api } = await render()
    change(modelSelect('coordinator'), 'opus')
    await vi.waitFor(async () => {
      expect(await api.getOrchestrationSettings()).toMatchObject({ presets: { coordinator: 'preset-claude' }, models: { coordinator: 'opus' } })
    })
  })

  it('marks the recommended family for each slot', async () => {
    await render()
    const labels = (slot: string) => [...modelSelect(slot).options].map((option) => option.textContent)
    expect(labels('worker')).toContain('Sonnet（推奨）')
    expect(labels('investigator')).toContain('Opus（推奨）')
  })

  it('clears the model when 指定なし is chosen', async () => {
    const { api } = await render()
    change(modelSelect('coordinator'), 'sonnet')
    await vi.waitFor(async () => expect((await api.getOrchestrationSettings()).models).toEqual({ coordinator: 'sonnet' }))
    change(modelSelect('coordinator'), '')
    await vi.waitFor(async () => expect((await api.getOrchestrationSettings()).models).toEqual({}))
  })

  it('disables the model select and explains it for a non-claude preset', async () => {
    await render()
    change(select('worker'), 'preset-codex')
    await vi.waitFor(() => {
      if (!document.querySelector('[data-testid="model-unsupported-worker"]')) throw new Error('no note')
    })
    expect(modelSelect('worker').disabled).toBe(true)
    expect(document.querySelector('[data-testid="model-unsupported-worker"]')?.textContent).toContain('モデル指定に未対応')
  })

  it('disables the model select while no preset is chosen', async () => {
    await render()
    expect(modelSelect('final_review').disabled).toBe(true)
  })

  it('saves a custom model name entered by hand', async () => {
    const { api } = await render()
    change(modelSelect('coordinator'), '__custom__')
    flushSync()
    change(document.querySelector<HTMLInputElement>('input[aria-label="coordinatorのモデル名"]')!, 'claude-opus-5-5')
    await vi.waitFor(async () => expect((await api.getOrchestrationSettings()).models).toEqual({ coordinator: 'claude-opus-5-5' }))
  })

  it('does not call the API for an invalid custom model name', async () => {
    const { api } = await render()
    change(modelSelect('coordinator'), '__custom__')
    flushSync()
    change(document.querySelector<HTMLInputElement>('input[aria-label="coordinatorのモデル名"]')!, 'opus; ls')
    await vi.waitFor(() => {
      if (!document.querySelector('[data-testid="model-error-coordinator"]')) throw new Error('no error')
    })
    expect((await api.getOrchestrationSettings()).models).toBeUndefined()
  })

  it('reverts the model and shows the error when saving fails', async () => {
    const { server } = await render()
    server.failNext('PUT /api/orchestration/settings', 'internal_error', '保存に失敗')
    change(modelSelect('coordinator'), 'haiku')
    await vi.waitFor(() => {
      if (!document.querySelector('.status.error')) throw new Error('no error')
    })
    expect(modelSelect('coordinator').value).toBe('')
  })
})
