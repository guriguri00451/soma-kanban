import type { Task } from '@soma-kanban/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import { createFixtures, addOrchestrationFixtures } from '../../dev/fixtures'
import { createTestStores, loadAll } from '../../dev/test-harness'
import BattleScreen from './BattleScreen.svelte'

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  vi.useRealTimers()
})

async function render(fixtures = addOrchestrationFixtures(createFixtures()), projectId = 'p-site') {
  const harness = createTestStores(fixtures)
  await loadAll(harness.stores)
  harness.stores.projects.select(projectId)
  const handlers = { onFight: vi.fn(), onInspect: vi.fn(), onReview: vi.fn(), onPlay: vi.fn(), onSummon: vi.fn(), onFlee: vi.fn() }
  component = mount(BattleScreen, { target: document.body, props: { stores: harness.stores, ...handlers } })
  flushSync()
  return { ...harness, handlers }
}

const button = (text: string) => Array.from(document.querySelectorAll('button')).find((entry) => entry.textContent?.includes(text))!
const enemy = (taskId: string) => document.querySelector<HTMLButtonElement>(`[data-testid="enemy-${taskId}"]`)!
const click = async (element: Element) => {
  ;(element as HTMLElement).click()
  await tick()
}

describe('BattleScreen', () => {
  it('has a tab for each project and no "all" tab', async () => {
    await render()
    const tabs = Array.from(document.querySelectorAll('[role="tab"]')).map((tab) => tab.textContent?.trim())
    expect(tabs).toEqual(['space-shooter', 'portfolio-site', 'godot-platformer'])
  })

  it('shows the live tasks of the project as enemies and pages after six', async () => {
    await render()
    // p-site: 親 1 + 子 3（done 除く）+ t-2 / t-5 / t-7 = 7 体
    expect(document.querySelectorAll('[data-testid^="enemy-"]')).toHaveLength(6)
    expect(document.querySelector('[data-testid="pager-label"]')?.textContent).toContain('ほかに 1 体')
    await click(button('つぎ'))
    expect(document.querySelectorAll('[data-testid^="enemy-"]')).toHaveLength(1)
  })

  it('draws the parent task as the boss', async () => {
    await render()
    expect(enemy('t-parent').dataset.boss).toBe('true')
    expect(enemy('t-child-1').dataset.boss).toBeUndefined()
  })

  it('sets the HP bar from the column', async () => {
    await render()
    expect(document.querySelector('[data-testid="hp-t-child-3"]')?.getAttribute('aria-valuenow')).toBe('15')
    expect(document.querySelector('[data-testid="hp-t-2"]')?.getAttribute('aria-valuenow')).toBe('100')
  })

  it('moves done tasks to the defeated log', async () => {
    await render()
    expect(document.querySelector('[data-testid="enemy-t-child-4"]')).toBeNull()
    expect(document.querySelector('[data-testid="defeated-log"]')?.textContent).toContain('ナビゲーションをマージ可能にする')
  })

  it('shows sessions as party members in their state', async () => {
    await render()
    expect(document.querySelector('[data-testid="hero-s-c1"]')?.getAttribute('data-state')).toBe('fighting')
    expect(document.querySelector('[data-testid="hero-s-c2"]')?.getAttribute('data-state')).toBe('waiting')
    expect(document.querySelector('[data-testid="hero-s-3"]')?.getAttribute('data-state')).toBe('victory')
  })

  it('asks for a target instead of running a command without a selection', async () => {
    const { handlers } = await render()
    await click(button('たたかう'))
    expect(handlers.onFight).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(document.querySelector('[data-testid="battle-message"]')?.textContent).toContain('えらんでね'))
  })

  it('runs each command against the selected enemy', async () => {
    const { handlers } = await render()
    await click(enemy('t-2'))
    expect(enemy('t-2').getAttribute('aria-pressed')).toBe('true')

    await click(button('たたかう'))
    expect(handlers.onFight).toHaveBeenCalledWith('t-2')
    await click(button('しらべる'))
    expect(handlers.onInspect).toHaveBeenCalledWith('t-2')
    await click(button('どうぐ'))
    await click(button('レビュー'))
    expect(handlers.onReview).toHaveBeenCalledWith('t-2')
    await click(button('どうぐ'))
    await click(button('プレイ'))
    expect(handlers.onPlay).toHaveBeenCalledWith('t-2')
  })

  it('summons a new task and flees without needing a target', async () => {
    const { handlers } = await render()
    await click(button('しょうかん'))
    expect(handlers.onSummon).toHaveBeenCalled()
    await click(button('にげる'))
    expect(handlers.onFlee).toHaveBeenCalled()
  })

  it('switches the battlefield with the tabs and drops the selection', async () => {
    await render()
    await click(enemy('t-2'))
    await click(button('space-shooter'))
    expect(document.querySelector('[data-testid="enemy-t-2"]')).toBeNull()
    expect(document.querySelector('[data-testid="enemy-t-1"]')).not.toBeNull()
  })

  it('announces a column move in the message window', async () => {
    vi.useFakeTimers()
    const { stores } = await render()
    const target = stores.tasks.items.find((entry): entry is Task => entry.id === 't-2')!
    stores.tasks.items = stores.tasks.items.map((entry) => (entry.id === target.id ? { ...entry, column: 'done' } : entry))
    await tick()
    // 押し流されないよう、メッセージを全部読み終わるまで時間を進める
    await vi.advanceTimersByTimeAsync(20_000)
    expect(document.querySelector('[data-testid="battle-message-current"]')?.textContent).toContain('Fix the hero section on mobileを たおした！')
  })
})
