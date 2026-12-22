import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { createTestStores, loadAll } from '../../dev/test-harness'
import GithubSection from './GithubSection.svelte'

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

async function render() {
  const harness = createTestStores()
  await loadAll(harness.stores)
  component = mount(GithubSection, { target: document.body, props: { api: harness.api, stores: harness.stores } })
  flushSync()
  await vi.waitFor(() => {
    if (!document.querySelector('input[type="checkbox"]') || document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled) throw new Error('not loaded')
  })
  return harness
}

const checkbox = (index: number) => document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[index]!
const textInputs = () => document.querySelectorAll<HTMLInputElement>('input[type="text"]')

describe('GithubSection', () => {
  it('starts with every integration OFF', async () => {
    await render()
    expect(checkbox(0).checked).toBe(false)
    expect(checkbox(1).checked).toBe(false)
  })

  it('saves the toggles, base branch and labels for the selected project', async () => {
    const { api, stores } = await render()
    const projectId = stores.projects.items[0]!.id
    checkbox(0).click()
    checkbox(1).click()
    textInputs()[0]!.value = 'develop'
    textInputs()[0]!.dispatchEvent(new Event('input', { bubbles: true }))
    textInputs()[1]!.value = 'kanban, auto'
    textInputs()[1]!.dispatchEvent(new Event('input', { bubbles: true }))
    flushSync()

    document.querySelector<HTMLFormElement>('form')!.requestSubmit()

    await vi.waitFor(async () => {
      expect(await api.getGithubSettings(projectId)).toEqual({
        isIssueEnabled: true, isPrEnabled: true, baseBranch: 'develop', labels: ['kanban', 'auto'],
      })
    })
  })

  it('shows the save error', async () => {
    const { server } = await render()
    server.failNext('PUT /api/projects/', 'bad_request', 'baseBranch が不正です')
    document.querySelector<HTMLFormElement>('form')!.requestSubmit()
    await vi.waitFor(() => {
      if (!document.querySelector('.status.error')?.textContent?.includes('baseBranch')) throw new Error('no error')
    })
  })
})
