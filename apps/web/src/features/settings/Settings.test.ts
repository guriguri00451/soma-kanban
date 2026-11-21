import { afterEach, describe, expect, it } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import { createTestStores, loadAll } from '../../dev/test-harness'
import SettingsDialog from './SettingsDialog.svelte'

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

async function render() {
  const harness = createTestStores()
  await loadAll(harness.stores)
  let closed = 0
  component = mount(SettingsDialog, {
    target: document.body,
    props: { api: harness.api, stores: harness.stores, onClose: () => closed++ },
  })
  flushSync()
  await vi_waitForLists()
  return { ...harness, closedCount: () => closed }
}

// onMount の一覧取得が終わるまで待つ
async function vi_waitForLists() {
  const { vi } = await import('vitest')
  await vi.waitFor(() => {
    if (!document.querySelector('[aria-labelledby="scan-roots-heading"] li')) throw new Error('scan roots not loaded')
    if (!document.querySelector('[aria-label="プリセット一覧"] li')) throw new Error('presets not loaded')
  })
}

function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
const byLabel = <T extends HTMLElement>(label: string) => document.querySelector<T>(`[aria-label="${label}"]`)!
const buttonByText = (text: string) => Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)!
const submitForm = (el: Element) => el.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))

describe('SettingsDialog', () => {
  it('is an accessible modal dialog with named buttons', async () => {
    await render()
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    for (const button of document.querySelectorAll('button')) {
      expect(button.getAttribute('aria-label') || button.textContent?.trim()).toBeTruthy()
    }
  })

  it('closes with the close button', async () => {
    const { closedCount } = await render()
    byLabel<HTMLButtonElement>('設定を閉じる').click()
    expect(closedCount()).toBe(1)
  })

  describe('scan roots', () => {
    it('lists the existing roots', async () => {
      await render()
      expect(document.querySelector('[aria-labelledby="scan-roots-heading"]')!.textContent).toContain('/Users/me/projects')
    })

    it('adds a root and rescans right away', async () => {
      const { server } = await render()
      setValue(byLabel<HTMLInputElement>('スキャン対象のパス'), '/Users/me/other')
      submitForm(byLabel('スキャン対象のパス'))
      await vi_waitFor(() => server.state.scanRoots.some((r) => r.path === '/Users/me/other'))
      await vi_waitFor(() => document.body.textContent!.includes('/Users/me/other'))
    })

    it('does not add an empty path', async () => {
      const { server } = await render()
      submitForm(byLabel('スキャン対象のパス'))
      await tick()
      expect(server.state.scanRoots).toHaveLength(1)
    })

    it('deletes a root', async () => {
      const { server } = await render()
      byLabel<HTMLButtonElement>('スキャン対象を削除: /Users/me/projects').click()
      await vi_waitFor(() => server.state.scanRoots.length === 0)
    })

    it('rescans with the rescan button', async () => {
      const { server } = await render()
      buttonByText('再スキャン').click()
      await vi_waitFor(() => server.requests.includes('POST /api/projects/rescan'))
    })
  })

  describe('projects', () => {
    it('shows registered projects with a source badge', async () => {
      await render()
      const section = document.querySelector('[aria-labelledby="projects-heading"]')!
      expect(section.textContent).toContain('space-shooter')
      expect(section.textContent).toContain('自動検出')
      expect(section.textContent).toContain('手動')
    })

    it('adds a project by path', async () => {
      const { server, stores } = await render()
      setValue(byLabel<HTMLInputElement>('プロジェクトのパス'), '/Users/me/new-game')
      submitForm(byLabel('プロジェクトのパス'))
      await vi_waitFor(() => stores.projects.items.some((p) => p.path === '/Users/me/new-game'))
      expect(server.state.projects.at(-1)).toMatchObject({ source: 'manual', name: 'new-game' })
    })
  })

  describe('presets', () => {
    it('adds a preset with parsed args and env', async () => {
      const { server } = await render()
      buttonByText('＋ プリセットを追加').click()
      await tick()
      const form = document.querySelector<HTMLFormElement>('form.preset-form')!
      const [name, command] = form.querySelectorAll<HTMLInputElement>('input[type="text"]')
      const [args, env] = form.querySelectorAll<HTMLTextAreaElement>('textarea')
      setValue(name!, 'Aider')
      setValue(command!, 'aider')
      setValue(args!, '--model\nsonnet\n')
      setValue(env!, 'TOKEN=a=b\n')
      form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
      await vi_waitFor(() => server.state.presets.some((p) => p.name === 'Aider'))
      expect(server.state.presets.find((p) => p.name === 'Aider')).toMatchObject({
        command: 'aider', args: ['--model', 'sonnet'], env: { TOKEN: 'a=b' },
      })
    })

    it('refuses to save a preset with an empty command', async () => {
      const { server } = await render()
      buttonByText('＋ プリセットを追加').click()
      await tick()
      document.querySelector<HTMLFormElement>('form.preset-form')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
      await tick()
      expect(document.querySelector('form.preset-form [role="alert"]')?.textContent).toContain('コマンド')
      expect(server.state.presets).toHaveLength(3)
    })

    it('shows env errors with the line number and does not save', async () => {
      const { server } = await render()
      buttonByText('＋ プリセットを追加').click()
      await tick()
      const form = document.querySelector<HTMLFormElement>('form.preset-form')!
      const [, command] = form.querySelectorAll<HTMLInputElement>('input[type="text"]')
      setValue(command!, 'x')
      setValue(form.querySelectorAll<HTMLTextAreaElement>('textarea')[1]!, 'A=1\nbroken')
      form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
      await tick()
      expect(form.querySelector('[role="alert"]')?.textContent).toContain('2 行目')
      expect(server.state.presets).toHaveLength(3)
    })

    it('edits an existing preset', async () => {
      const { server } = await render()
      byLabel<HTMLButtonElement>('プリセットを編集: Codex').click()
      await tick()
      const form = document.querySelector<HTMLFormElement>('form.preset-form')!
      expect(form.querySelectorAll<HTMLInputElement>('input[type="text"]')[1]!.value).toBe('codex')
      setValue(form.querySelectorAll<HTMLTextAreaElement>('textarea')[0]!, '--full-auto')
      form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
      await vi_waitFor(() => server.state.presets.find((p) => p.id === 'preset-codex')?.args[0] === '--full-auto')
    })

    it('asks for confirmation before deleting a preset', async () => {
      const { server } = await render()
      byLabel<HTMLButtonElement>('プリセットを削除: Gemini').click()
      await tick()
      expect(server.state.presets).toHaveLength(3)
      byLabel<HTMLButtonElement>('プリセットの削除を確定: Gemini').click()
      await vi_waitFor(() => server.state.presets.length === 2)
    })
  })
})

async function vi_waitFor(condition: () => boolean) {
  const { vi } = await import('vitest')
  await vi.waitFor(() => {
    if (!condition()) throw new Error('condition not met yet')
  })
}
