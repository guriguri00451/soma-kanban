import type { AgentPreset, Session } from '@soma-kanban/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import { createFixtures, type MockFixtures } from '../../dev/fixtures'
import { createTestStores, loadAll } from '../../dev/test-harness'
import TaskPane from '../shell/TaskPane.svelte'
import { FakeTerminal } from '../terminal/fake-xterm'
import { createFakeWs, FakeResizeObserver, stubElementSize } from '../terminal/test-support'
import { createRunViewProps as createReactiveProps } from '../flow/run/test-props.svelte'
import { MESSAGE_RUN_NO_PRESET } from '../flow/compose/run-task'

vi.mock('@xterm/xterm', async () => {
  const { FakeTerminal } = await import('../terminal/fake-xterm')
  return { Terminal: FakeTerminal }
})
vi.mock('@xterm/addon-fit', async () => {
  const { FakeFitAddon } = await import('../terminal/fake-xterm')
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
  // jsdom には無い。添付のサムネイルが使う
  Object.assign(URL, { createObjectURL: () => 'blob:attachment', revokeObjectURL: () => {} })
})

afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  localStorage.clear()
  restoreSize()
  vi.unstubAllGlobals()
})

const session = (id: string, taskId: string, partial: Partial<Session> = {}): Session =>
  ({ id, taskId, presetId: 'preset-claude', status: 'waiting', startedAt: BASE_TIME, ...partial }) as Session

async function open(taskId: string, fixtures: MockFixtures = createFixtures()) {
  const harness = createTestStores(fixtures)
  await loadAll(harness.stores)
  const ws = createFakeWs()
  const { stores, api } = harness
  const props = createReactiveProps({ stores, api, ws, projectId: null, taskId: taskId as string | null, onSelectTask: vi.fn() })
  component = mount(TaskPane, { target: document.body, props })
  await settle()
  return { ...harness, ws, props }
}

async function settle(): Promise<void> {
  await tick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  flushSync()
}

/** t-5 を対象に、指定したセッションと一行の状態で開く */
async function render(options: { sessions: Session[]; line?: string; presets?: AgentPreset[]; sessionId?: string | null; permission?: boolean }) {
  const fixtures = createFixtures()
  const harness = await open('t-5', { ...fixtures, sessions: options.sessions, presets: options.presets ?? fixtures.presets })
  if (options.line !== undefined) {
    // 既定は「許可ダイアログの一行で、最初のセッションのもの」。条件を外すテストだけ上書きする
    const sessionId = options.sessionId === null ? undefined : (options.sessionId ?? options.sessions[0]?.id)
    harness.stores.progress.handleMessage({ type: 'task:progress', taskId: 't-5', line: options.line, sessionId, permission: options.permission ?? true })
    await settle()
  }
  return harness
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = async (element: HTMLElement | null) => {
  element!.click()
  await settle()
}
const shown = () => ({
  status: byTestId('task-pane-status')?.textContent,
  prompt: byTestId('task-prompt') !== null,
  run: byTestId('run-task') !== null,
  now: byTestId('task-now') !== null,
  log: byTestId('task-log') !== null,
  approval: byTestId('task-approval') !== null,
  terminal: byTestId('terminal-toggle') !== null,
})
const nothing = { prompt: true, run: false, now: false, log: false, approval: false, terminal: false }

describe('task pane: content per status', () => {
  it.each([
    ['t-1', { ...nothing, status: '未着手', run: true }],
    ['t-6', { ...nothing, status: '実行中', now: true, log: true, terminal: true }],
    ['t-5', { ...nothing, status: '許可待ち', approval: true, terminal: true }],
    ['t-7', { ...nothing, status: 'レビュー待ち', terminal: true }],
    ['t-9', { ...nothing, status: '完了' }],
  ])('shows the parts of %s', async (taskId, expected) => {
    await open(taskId)
    expect(shown()).toEqual(expected)
  })

  it('shows the branch and the attached images', async () => {
    await open('t-5')
    expect(byTestId('task-pane-branch')?.textContent).toBe('task/dark-mode-colors')
    expect(document.querySelectorAll('.thumb')).toHaveLength(5)
  })

  it('keeps the progress lines received while the task is open', async () => {
    const { stores } = await open('t-6')
    for (const line of ['first', 'second']) {
      stores.progress.handleMessage({ type: 'task:progress', taskId: 't-6', line, sessionId: 's-5' })
      await settle()
    }
    expect([...byTestId('task-log')!.querySelectorAll('li')].map((item) => item.textContent)).toEqual(['first', 'second'])
  })
})

describe('task pane: run', () => {
  const startRequests = (server: { requests: string[] }) => server.requests.filter((request) => request === 'POST /api/sessions')

  it('starts one session even when clicked twice', async () => {
    const { server } = await open('t-1')
    byTestId('run-task')!.click()
    byTestId('run-task')!.click()
    await vi.waitFor(() => expect(server.state.sessions.some((entry) => entry.taskId === 't-1')).toBe(true))
    expect(startRequests(server)).toHaveLength(1)
  })

  it('does not start again after switching away and back while the first start is pending', async () => {
    const { server, props } = await open('t-1')
    byTestId('run-task')!.click()
    props.taskId = 't-2'
    flushSync()
    props.taskId = 't-1'
    flushSync()
    byTestId('run-task')!.click()
    await vi.waitFor(() => expect(server.state.sessions.some((entry) => entry.taskId === 't-1')).toBe(true))
    await settle()
    expect(startRequests(server)).toHaveLength(1)
  })

  it('shows the fixed message when there is no preset', async () => {
    await open('t-1', { ...createFixtures(), presets: [] })
    await click(byTestId('run-task'))
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe(MESSAGE_RUN_NO_PRESET))
  })
})

describe('task pane: switching tasks', () => {
  it('does not carry the terminal or the error over to another task', async () => {
    const { ws, props } = await open('t-5')
    await click(byTestId('terminal-toggle'))
    expect(ws.subscribed).toEqual(['s-2'])

    props.taskId = 't-6'
    await settle()

    expect(byTestId('task-terminal')).toBeNull()
    expect(ws.unsubscribed).toEqual(['s-2'])
  })

  it('closes the editor when another task is selected', async () => {
    const { props } = await open('t-1')
    await click(byTestId('task-edit'))
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())

    props.taskId = 't-2'
    await settle()

    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('reloads the tasks before opening the editor, so a plan written by the server is not lost', async () => {
    const { server } = await open('t-1')
    server.state.tasks.find((task) => task.id === 't-1')!.description = '親が書いた計画'
    await click(byTestId('task-edit'))
    await vi.waitFor(() => expect(document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')?.value).toBe('親が書いた計画'))
  })
})

describe('task pane: prompt inline editing', () => {
  const editor = () => byTestId('task-prompt-editor') as HTMLTextAreaElement | null
  const typeInto = (textarea: HTMLTextAreaElement, value: string) => {
    textarea.value = value
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    flushSync()
  }
  // 編集欄はタスクを取り直してから出るので、出るまで待つ
  const startEditing = async () => {
    await click(byTestId('task-prompt-edit'))
    await vi.waitFor(() => expect(editor()).not.toBeNull())
  }

  it('renders the prompt as markdown', async () => {
    const { server } = await open('t-1')
    server.state.tasks.find((task) => task.id === 't-1')!.description = '## 目的\n- **太字**'
    await startEditing()
    await click(byTestId('task-prompt-save'))
    await vi.waitFor(() => expect(byTestId('task-prompt-view')?.querySelector('h2 + ul strong')?.textContent).toBe('太字'))
  })

  it('saves the edited prompt to the server', async () => {
    const { server } = await open('t-1')
    await startEditing()
    typeInto(editor()!, '新しいプロンプト')
    await click(byTestId('task-prompt-save'))
    await vi.waitFor(() => expect(server.state.tasks.find((task) => task.id === 't-1')!.description).toBe('新しいプロンプト'))
  })

  it('discards the draft on Escape', async () => {
    const { server } = await open('t-1')
    await startEditing()
    typeInto(editor()!, '捨てる下書き')
    editor()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()
    expect({ isEditing: editor() !== null, saved: server.state.tasks.find((task) => task.id === 't-1')!.description }).toEqual({ isEditing: false, saved: '' })
  })

  it('reloads the tasks before editing, so a plan written by the server is not lost', async () => {
    const { server } = await open('t-1')
    server.state.tasks.find((task) => task.id === 't-1')!.description = '親が書いた計画'
    await click(byTestId('task-prompt-edit'))
    await vi.waitFor(() => expect(editor()?.value).toBe('親が書いた計画'))
  })
})

describe('task pane: approval keys', () => {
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

  it('offers no buttons for a codex session even when it is waiting', async () => {
    const { ws } = await render({ sessions: [session('s1', 't-5', { presetId: 'preset-codex' })], line: QUESTION })

    expect(byTestId('approve-button')).toBeNull()
    expect(byTestId('approval-unavailable')).not.toBeNull()
    expect(byTestId('terminal-toggle')).not.toBeNull()
    expect(ws.sent).toEqual([])
  })

  it('offers no buttons when the waiting line is not a permission question', async () => {
    await render({ sessions: [session('s1', 't-5')], line: 'Esc to cancel' })

    expect(byTestId('approve-button')).toBeNull()
    expect(byTestId('approval-unavailable')).not.toBeNull()
  })

  it('offers no buttons when several sessions are alive, since the line cannot be attributed', async () => {
    await render({ sessions: [session('s1', 't-5'), session('s2', 't-5', { status: 'running' })], line: QUESTION })

    expect(byTestId('approve-button')).toBeNull()
  })

  it('offers no buttons when the presets could not be resolved', async () => {
    await render({ sessions: [session('s1', 't-5', { presetId: 'preset-deleted' })], line: QUESTION })

    expect(byTestId('approve-button')).toBeNull()
  })

  it('offers no buttons when the line has no permission mark', async () => {
    await render({ sessions: [session('s1', 't-5')], line: QUESTION, permission: false })

    expect(byTestId('approve-button')).toBeNull()
    expect(byTestId('approval-unavailable')).not.toBeNull()
  })

  it('offers no buttons when the line comes from another session', async () => {
    await render({ sessions: [session('s1', 't-5')], line: QUESTION, sessionId: 's-other' })

    expect(byTestId('approve-button')).toBeNull()
  })

  it('offers no buttons when the line has no sessionId', async () => {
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
})
