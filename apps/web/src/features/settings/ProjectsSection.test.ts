import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, unmount } from 'svelte'
import { createTestStores } from '../../dev/test-harness'
import ProjectsSection from './ProjectsSection.svelte'

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

async function render() {
  const harness = createTestStores()
  await harness.stores.projects.load()
  component = mount(ProjectsSection, { target: document.body, props: { api: harness.api, stores: harness.stores } })
  flushSync()
  return harness
}

const PROJECT_NAME = 'space-shooter'
const sharedList = () => document.querySelector(`[aria-label="${PROJECT_NAME} の共有するファイル"]`)
const sharedPaths = () => Array.from(sharedList()?.querySelectorAll('code') ?? []).map((el) => el.textContent)
const pathInput = () => document.querySelector<HTMLInputElement>(`[aria-label="${PROJECT_NAME} に共有するファイルのパス"]`)!

function submitPath(value: string): void {
  pathInput().value = value
  pathInput().dispatchEvent(new Event('input', { bubbles: true }))
  pathInput().closest('form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
}

describe('ProjectsSection shared files', () => {
  it('shows .env as the default shared file with the explanation', async () => {
    await render()
    expect(sharedPaths()).toEqual(['.env'])
    expect(document.body.textContent).toContain('worktree を消しても元のファイルは残ります')
  })

  it('adds a shared file and saves it through the API', async () => {
    const { server } = await render()
    submitPath('apps/web/.env.local')
    await vi.waitFor(() => expect(sharedPaths()).toEqual(['.env', 'apps/web/.env.local']))
    expect(server.state.projects.find((p) => p.name === PROJECT_NAME)?.sharedFiles).toEqual(['.env', 'apps/web/.env.local'])
    expect(pathInput().value).toBe('')
  })

  it('removes a shared file', async () => {
    const { server } = await render()
    document.querySelector<HTMLButtonElement>('[aria-label=".env を共有から外す"]')!.click()
    await vi.waitFor(() => expect(server.state.projects.find((p) => p.name === PROJECT_NAME)?.sharedFiles).toEqual([]))
    flushSync()
    expect(sharedList()).toBeNull()
  })

  it.each(['../outside/.env', '/etc/hosts', '.git/config', '.env'])('refuses %j without calling the API', async (value) => {
    const { server } = await render()
    const requestCount = server.requests.length
    submitPath(value)
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull())
    expect(server.requests.length).toBe(requestCount)
    expect(sharedPaths()).toEqual(['.env'])
    expect(pathInput().value).toBe(value)
  })
})
