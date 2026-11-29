import type { AgentPreset, Session } from '@soma-kanban/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import { createFixtures } from '../../../dev/fixtures'
import { createTestStores, loadAll } from '../../../dev/test-harness'
import { FakeTerminal } from '../../terminal/fake-xterm'
import { createFakeWs, FakeResizeObserver, stubElementSize } from '../../terminal/test-support'
import RunView from './RunView.svelte'
import { createRunViewProps } from './test-props.svelte'

vi.mock('@xterm/xterm', async () => {
  const { FakeTerminal } = await import('../../terminal/fake-xterm')
  return { Terminal: FakeTerminal }
})
vi.mock('@xterm/addon-fit', async () => {
  const { FakeFitAddon } = await import('../../terminal/fake-xterm')
  return { FitAddon: FakeFitAddon }
})

const QUESTION = 'Do you want to make this edit to src/hero.css?'
const BASE_TIME = '2026-01-01T09:00:00.000Z'

let component: ReturnType<typeof mount> | undefined
let restoreSize: () => void

beforeEach(() => {
  FakeTerminal.reset()
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  restoreSize = stubElementSize({ width: 800, height: 400 })
})

afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  restoreSize()
  vi.unstubAllGlobals()
})

const session = (id: string, taskId: string, partial: Partial<Session> = {}): Session =>
  ({ id, taskId, presetId: 'preset-claude', status: 'waiting', startedAt: BASE_TIME, ...partial }) as Session

/** 他のタスクのセッションが混ざらないよう、対象タスクのセッションだけを持つ状態で描画する */
async function render(options: { sessions: Session[]; line?: string; presets?: AgentPreset[]; sessionId?: string | null; permission?: boolean }) {
  const fixtures = createFixtures()
  const harness = createTestStores({ ...fixtures, sessions: options.sessions, presets: options.presets ?? fixtures.presets })
  await loadAll(harness.stores)
  if (options.line !== undefined) {
    // 既定は「許可ダイアログの一行で、最初のセッションのもの」。条件を外すテストだけ上書きする
    const sessionId = options.sessionId === null ? undefined : (options.sessionId ?? options.sessions[0]?.id)
    harness.stores.progress.handleMessage({ type: 'task:progress', taskId: 't-5', line: options.line, sessionId, permission: options.permission ?? true })
  }
  const ws = createFakeWs()
  component = mount(RunView, { target: document.body, props: { taskId: 't-5', stores: harness.stores, ws, api: harness.api } })
  await tick()
  await vi.waitFor(() => harness.api.listPresets())
  await tick()
  flushSync()
  return { ...harness, ws }
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = async (element: HTMLElement | null) => {
  element!.click()
  await tick()
}

describe('RunView', () => {
  it('shows the progress line big and the running status without approval buttons', async () => {
    await render({ sessions: [session('s1', 't-5', { status: 'running' })], line: 'editing src/a.ts' })

    expect(byTestId('run-line')?.textContent?.trim()).toBe('editing src/a.ts')
    expect(byTestId('run-status')?.textContent).toContain('実行中')
    expect(byTestId('run-approval')).toBeNull()
  })

  it('does not show approve or deny buttons unless the session is waiting', async () => {
    for (const status of ['running', 'starting'] as const) {
      await render({ sessions: [session('s1', 't-5', { status })], line: QUESTION })
      expect(byTestId('approve-button')).toBeNull()
      expect(byTestId('deny-button')).toBeNull()
      unmount(component!)
      document.body.innerHTML = ''
    }
    component = undefined
  })

  it('does not show approval buttons for an exited session and says it is finished', async () => {
    await render({ sessions: [session('s1', 't-5', { status: 'exited', exitCode: 0 })], line: QUESTION })

    expect(byTestId('approve-button')).toBeNull()
    expect(byTestId('run-status')?.textContent).toContain('終了')
  })

  it('shows the failed state for a non-zero exit', async () => {
    await render({ sessions: [session('s1', 't-5', { status: 'exited', exitCode: 1 })] })

    expect(byTestId('run-status')?.textContent).toContain('エラー')
    expect(byTestId('run-line')?.textContent?.trim()).toBe('失敗しました')
  })

  it('sends exactly "1" to the waiting session when approve is clicked', async () => {
    const { ws } = await render({ sessions: [session('s1', 't-5')], line: QUESTION })

    await click(byTestId('approve-button'))

    expect(ws.sent).toEqual([{ type: 'pty:input', sessionId: 's1', data: '1' }])
  })

  it('sends exactly Esc to the waiting session when deny is clicked', async () => {
    const { ws } = await render({ sessions: [session('s1', 't-5')], line: QUESTION })

    await click(byTestId('deny-button'))

    expect(ws.sent).toEqual([{ type: 'pty:input', sessionId: 's1', data: '\x1b' }])
  })

  it('hides the approval buttons once the session stops waiting', async () => {
    const { stores } = await render({ sessions: [session('s1', 't-5')], line: QUESTION })
    stores.sessions.handleMessage({ type: 'session:status', session: session('s1', 't-5', { status: 'running' }) })
    await tick()

    expect(byTestId('approve-button')).toBeNull()
  })

  it('offers only "open details" for a codex session even when it is waiting', async () => {
    const { ws } = await render({ sessions: [session('s1', 't-5', { presetId: 'preset-codex' })], line: QUESTION })

    expect(byTestId('approve-button')).toBeNull()
    expect(byTestId('approval-unavailable')).not.toBeNull()
    expect(byTestId('detail-toggle')).not.toBeNull()
    expect(ws.sent).toEqual([])
  })

  it('offers only "open details" when the waiting line is not a permission question', async () => {
    await render({ sessions: [session('s1', 't-5')], line: 'Esc to cancel' })

    expect(byTestId('approve-button')).toBeNull()
    expect(byTestId('approval-unavailable')).not.toBeNull()
  })

  it('offers only "open details" when several sessions are alive, since the line cannot be attributed', async () => {
    await render({ sessions: [session('s1', 't-5'), session('s2', 't-5', { status: 'running' })], line: QUESTION })

    expect(byTestId('approve-button')).toBeNull()
  })

  it('offers only "open details" when the presets could not be resolved', async () => {
    await render({ sessions: [session('s1', 't-5', { presetId: 'preset-deleted' })], line: QUESTION })

    expect(byTestId('approve-button')).toBeNull()
  })

  it('offers only "open details" when the line has no permission mark', async () => {
    await render({ sessions: [session('s1', 't-5')], line: QUESTION, permission: false })

    expect(byTestId('approve-button')).toBeNull()
    expect(byTestId('approval-unavailable')).not.toBeNull()
  })

  it('offers only "open details" when the line comes from another session', async () => {
    await render({ sessions: [session('s1', 't-5')], line: QUESTION, sessionId: 's-other' })

    expect(byTestId('approve-button')).toBeNull()
  })

  it('offers only "open details" when the line has no sessionId', async () => {
    await render({ sessions: [session('s1', 't-5')], line: QUESTION, sessionId: null })

    expect(byTestId('approve-button')).toBeNull()
  })

  it('does not send when the session is no longer waiting at click time', async () => {
    const { stores, ws } = await render({ sessions: [session('s1', 't-5')], line: QUESTION })
    const button = byTestId('approve-button')!
    // 再描画より前にクリックが届く状況を作る: store だけ先に running にして、ボタンはまだ DOM に残す
    stores.sessions.handleMessage({ type: 'session:status', session: session('s1', 't-5', { status: 'running' }) })
    button.click()
    await tick()

    expect(ws.sent).toEqual([])
  })

  it('sends only once on a double click and disables both buttons', async () => {
    const { ws } = await render({ sessions: [session('s1', 't-5')], line: QUESTION })
    const approve = byTestId('approve-button')!
    approve.click()
    approve.click()
    await tick()
    byTestId('deny-button')!.click()
    await tick()

    expect(ws.sent).toEqual([{ type: 'pty:input', sessionId: 's1', data: '1' }])
    expect((approve as HTMLButtonElement).disabled).toBe(true)
    expect((byTestId('deny-button') as HTMLButtonElement).disabled).toBe(true)
  })

  it('does not send to another task session after the taskId changes', async () => {
    const fixtures = createFixtures()
    const harness = createTestStores({ ...fixtures, sessions: [session('s1', 't-5'), session('s9', 't-9')] })
    await loadAll(harness.stores)
    harness.stores.progress.handleMessage({ type: 'task:progress', taskId: 't-5', line: QUESTION, sessionId: 's1', permission: true })
    const ws = createFakeWs()
    const props = createRunViewProps({ taskId: 't-5' as string | null, stores: harness.stores, ws, api: harness.api })
    component = mount(RunView, { target: document.body, props })
    await tick()
    await vi.waitFor(() => harness.api.listPresets())
    await tick()
    flushSync()
    const staleApprove = byTestId('approve-button')
    props.taskId = 't-9'
    await tick()
    staleApprove?.click()
    await tick()

    expect(ws.sent).toEqual([])
  })

  it('opens the terminal for the session from the details button', async () => {
    const { ws } = await render({ sessions: [session('s1', 't-5')], line: QUESTION })
    expect(byTestId('run-terminal')).toBeNull()

    await click(byTestId('detail-toggle'))

    expect(byTestId('run-terminal')).not.toBeNull()
    expect(ws.subscribed).toContain('s1')
  })

  it('falls back to a status sentence when there is no progress line', async () => {
    await render({ sessions: [session('s1', 't-5', { status: 'running' })] })

    expect(byTestId('run-line')?.textContent?.trim()).toBe('作業を進めています…')
  })

  it('shows the not-started message when the task has no session', async () => {
    await render({ sessions: [] })

    expect(byTestId('run-line')?.textContent?.trim()).toBe('まだ実行されていません')
    expect(byTestId('detail-toggle')).toBeNull()
  })
})
