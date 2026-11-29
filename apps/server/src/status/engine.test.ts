import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session, SessionStatus, TaskColumn } from '@soma-kanban/shared'
import { openStore, type Store } from '../store/index.js'
import { StatusEngine, type SessionSource } from './index.js'
import type { Notice } from './notifier.js'

const IDLE_MS = 1000

let home: string
let store: Store
let engine: StatusEngine
let notices: Notice[]
let outputListeners: Set<(id: string, data: string) => void>
let statusListeners: Set<(s: Session) => void>
let projectId: string

const emitStatus = (id: string) => statusListeners.forEach((l) => l(store.sessions.get(id)!))
const source: SessionSource = {
  onOutput(l) { outputListeners.add(l); return () => void outputListeners.delete(l) },
  onStatus(l) { statusListeners.add(l); return () => void statusListeners.delete(l) },
  markStatus(id, status) {
    store.sessions.updateStatus(id, status)
    emitStatus(id)
    return store.sessions.get(id)!
  },
}

const output = (id: string, data: string) => outputListeners.forEach((l) => l(id, data))
/** 実装を経由せず、PTY 側の状態変化（起動完了・終了）を再現する */
const transition = (id: string, status: SessionStatus, exitCode?: number) => {
  store.sessions.updateStatus(id, status, exitCode === undefined ? {} : { exitCode })
  emitStatus(id)
}
const statusOf = (id: string) => store.sessions.get(id)!.status
const newTask = (title = 'タスクA', column: TaskColumn = 'todo') => {
  const task = store.tasks.create({ projectId, title })
  return column === 'todo' ? task : store.tasks.move(task.id, column, 0, { manual: false })!
}
const newSession = (taskId: string, status: SessionStatus = 'running') => {
  const session = store.sessions.create({ taskId, presetId: 'preset' })
  if (status !== 'starting') store.sessions.updateStatus(session.id, status)
  statusListeners.forEach((l) => l(store.sessions.get(session.id)!))
  return session.id
}
const columnOf = (taskId: string) => store.tasks.get(taskId)!.column

beforeEach(async () => {
  vi.useFakeTimers()
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'soma-status-'))
  store = openStore({ home })
  projectId = store.projects.create({ name: 'p', path: '/tmp/p', source: 'manual' }).id
  notices = []
  outputListeners = new Set()
  statusListeners = new Set()
  engine = new StatusEngine({ store, sessions: source, notifier: { notify: (n) => notices.push(n) }, idleMs: IDLE_MS })
  engine.start()
})

afterEach(async () => {
  engine.stop()
  vi.useRealTimers()
  try { store.close() } catch { /* 閉じ済み */ }
  await fs.rm(home, { recursive: true, force: true })
})

describe('heuristic', () => {
  it('becomes waiting after idleMs when the tail looks like a prompt', () => {
    const id = newSession(newTask().id)
    output(id, 'Continue? (y/n) ')
    vi.advanceTimersByTime(IDLE_MS)
    expect(statusOf(id)).toBe('waiting')
  })

  it('stays running when the tail does not look like a prompt', () => {
    const id = newSession(newTask().id)
    output(id, 'compiling module 3 of 10')
    vi.advanceTimersByTime(IDLE_MS * 10)
    expect(statusOf(id)).toBe('running')
  })

  it('does not become waiting before idleMs elapses', () => {
    const id = newSession(newTask().id)
    output(id, '$ ')
    vi.advanceTimersByTime(IDLE_MS - 1)
    expect(statusOf(id)).toBe('running')
  })

  it('returns to running when output resumes', () => {
    const id = newSession(newTask().id)
    output(id, '> ')
    vi.advanceTimersByTime(IDLE_MS)
    output(id, 'working...')
    expect(statusOf(id)).toBe('running')
  })

  it('detects a prompt wrapped in ANSI colors and cursor moves', () => {
    const id = newSession(newTask().id)
    output(id, 'log line\r\n\x1b[1;32m❯\x1b[0m \x1b[?25h\x1b[3G\x1b]0;title\x07')
    vi.advanceTimersByTime(IDLE_MS)
    expect(statusOf(id)).toBe('waiting')
  })

  it('keeps only the last 4KB so huge output still judges by the tail', () => {
    const id = newSession(newTask().id)
    output(id, 'x\n'.repeat(100_000) + 'Proceed [Y/n]')
    vi.advanceTimersByTime(IDLE_MS)
    expect(statusOf(id)).toBe('waiting')
  })
})

describe('hook driven', () => {
  it('does not change status on idle once a hook was received', () => {
    const id = newSession(newTask().id)
    output(id, '$ ')
    engine.handleHook('notification', id)
    store.sessions.updateStatus(id, 'running')
    vi.advanceTimersByTime(IDLE_MS * 5)
    expect(statusOf(id)).toBe('running')
  })

  it('stop hook makes the session waiting', () => {
    const id = newSession(newTask().id)
    engine.handleHook('stop', id)
    expect(statusOf(id)).toBe('waiting')
  })

  it('does not return to running on output', () => {
    const id = newSession(newTask().id)
    engine.handleHook('stop', id)
    output(id, 'redraw')
    expect(statusOf(id)).toBe('waiting')
  })

  it('returns to running on user input', () => {
    const id = newSession(newTask().id)
    engine.handleHook('stop', id)
    engine.noteUserInput(id)
    expect(statusOf(id)).toBe('running')
  })

  it('clears a pending idle timer when the first hook arrives', () => {
    const id = newSession(newTask().id)
    output(id, '$ ')
    expect(vi.getTimerCount()).toBe(1)
    engine.handleHook('notification', id)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('timers cleanup', () => {
  it('leaves no timers after stop()', () => {
    const id = newSession(newTask().id)
    output(id, '$ ')
    engine.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('removes the timer when the session exits', () => {
    const id = newSession(newTask().id)
    output(id, '$ ')
    transition(id, 'exited', 0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('removes the timer when the session becomes orphaned', () => {
    const id = newSession(newTask().id)
    output(id, '$ ')
    transition(id, 'orphaned')
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('auto move', () => {
  it.each(['todo', 'review', 'done'] as const)('moves from %s to in_progress when running', (from) => {
    const task = newTask('t', from)
    newSession(task.id)
    expect(columnOf(task.id)).toBe('in_progress')
  })

  it('moves to review when all sessions exit with 0', () => {
    const task = newTask()
    const a = newSession(task.id)
    const b = newSession(task.id)
    transition(a, 'exited', 0)
    expect(columnOf(task.id)).toBe('in_progress')
    transition(b, 'exited', 0)
    expect(columnOf(task.id)).toBe('review')
  })

  it('moves in_progress to review when the session becomes waiting', () => {
    const task = newTask('t', 'in_progress')
    const id = newSession(task.id)
    transition(id, 'waiting')
    expect(columnOf(task.id)).toBe('review')
  })

  it('stays in_progress while another session is still running', () => {
    const task = newTask('t', 'in_progress')
    const a = newSession(task.id)
    newSession(task.id)
    transition(a, 'waiting')
    expect(columnOf(task.id)).toBe('in_progress')
  })

  it('does not pull a done task into review on waiting', () => {
    const task = newTask('t', 'in_progress')
    const id = newSession(task.id)
    store.tasks.move(task.id, 'done', 0, { manual: false })
    transition(id, 'waiting')
    expect(columnOf(task.id)).toBe('done')
  })

  it('returns to in_progress when the user answers and it runs again', () => {
    const task = newTask('t', 'in_progress')
    const id = newSession(task.id)
    transition(id, 'waiting')
    transition(id, 'running')
    expect(columnOf(task.id)).toBe('in_progress')
  })

  it('does not move on failed', () => {
    const task = newTask()
    const id = newSession(task.id)
    transition(id, 'exited', 1)
    expect(columnOf(task.id)).toBe('in_progress')
  })

  it('does nothing when already in the target column', () => {
    const task = newTask('t', 'in_progress')
    const moved = vi.fn()
    engine.onTaskMoved(moved)
    newSession(task.id)
    expect(moved).not.toHaveBeenCalled()
  })

  it('appends to the end of the destination column and notifies listeners', () => {
    newTask('first', 'in_progress')
    newTask('second', 'in_progress')
    const task = newTask('third')
    const moved = vi.fn()
    engine.onTaskMoved(moved)
    newSession(task.id)
    expect(moved).toHaveBeenCalledWith({ taskId: task.id, column: 'in_progress', order: 2 })
  })

  it('stops notifying after the listener is removed', () => {
    const task = newTask()
    const moved = vi.fn()
    engine.onTaskMoved(moved)()
    newSession(task.id)
    expect(moved).not.toHaveBeenCalled()
  })
})

describe('manual override', () => {
  it('skips the next aggregate change, then moves on the one after', () => {
    const task = newTask('t', 'done')
    store.tasks.move(task.id, 'todo', 0, { manual: true })
    const id = newSession(task.id)
    expect(columnOf(task.id)).toBe('todo')
    expect(store.tasks.get(task.id)!.manualOverride).toBe(false)
    transition(id, 'exited', 0)
    expect(columnOf(task.id)).toBe('review')
  })
})

describe('notifications', () => {
  it('notifies a warning when a session becomes waiting', () => {
    const task = newTask('ログイン実装')
    const id = newSession(task.id)
    transition(id, 'waiting')
    expect(notices).toEqual([{ title: '入力待ち', body: 'ログイン実装', level: 'warning', taskId: task.id }])
  })

  it('notifies success when all sessions exit normally', () => {
    const task = newTask('t')
    const id = newSession(task.id)
    transition(id, 'exited', 0)
    expect(notices.map((n) => [n.title, n.level])).toEqual([['完了', 'success']])
  })

  it('notifies error on abnormal exit', () => {
    const id = newSession(newTask('t').id)
    transition(id, 'exited', 2)
    expect(notices.map((n) => [n.title, n.level])).toEqual([['エラー終了', 'error']])
  })

  it('suppresses a duplicate waiting notice within 3 seconds, allows it afterwards', () => {
    const id = newSession(newTask().id)
    transition(id, 'waiting')
    transition(id, 'running')
    vi.advanceTimersByTime(2999)
    transition(id, 'waiting')
    expect(notices).toHaveLength(1)
    transition(id, 'running')
    vi.advanceTimersByTime(1)
    transition(id, 'waiting')
    expect(notices).toHaveLength(2)
  })
})

describe('progress', () => {
  let lines: Array<{ taskId: string; line: string; sessionId?: string; permission?: boolean }>
  beforeEach(() => {
    lines = []
    engine.onTaskProgress((e) => lines.push(e))
  })

  it('publishes the sanitized last line of the output', () => {
    const task = newTask()
    const id = newSession(task.id)
    output(id, 'start\r\n\x1b[32mcompiling module 3\x1b[0m\r\n')
    expect(lines).toEqual([{ taskId: task.id, line: 'compiling module 3', sessionId: id }])
  })

  it('throttles to one publish per second and keeps the latest', () => {
    const task = newTask()
    const id = newSession(task.id)
    output(id, 'one\n')
    output(id, 'two\n')
    output(id, 'three\n')
    expect(lines.map((l) => l.line)).toEqual(['one'])
    vi.advanceTimersByTime(1000)
    expect(lines.map((l) => l.line)).toEqual(['one', 'three'])
  })

  it('also reports for hook-driven sessions', () => {
    const task = newTask()
    const id = newSession(task.id)
    engine.handleHook('notification', id)
    store.sessions.updateStatus(id, 'running')
    output(id, 'reading files\n')
    expect(lines.at(-1)).toEqual({ taskId: task.id, line: 'reading files', sessionId: id })
  })

  it('shows the dialog question when the session becomes waiting', () => {
    const task = newTask()
    const id = newSession(task.id)
    output(id, 'Do you want to edit src/a.ts?\n❯ 1. Yes\n  2. No\nEsc to cancel\n')
    engine.handleHook('notification', id)
    vi.advanceTimersByTime(1000)
    expect(lines.at(-1)).toEqual({ taskId: task.id, line: 'Do you want to edit src/a.ts?', sessionId: id, permission: true })
  })

  it('does not mark permission when only a reply sentence ends with a question mark', () => {
    const task = newTask()
    const id = newSession(task.id)
    output(id, 'Do you want to proceed with the refactor?\nI will wait for your answer.\n')
    engine.handleHook('notification', id)
    vi.advanceTimersByTime(1000)
    expect(lines.at(-1)).toEqual({ taskId: task.id, line: 'Do you want to proceed with the refactor?', sessionId: id })
  })

  it('publishes an empty line when the session exits', () => {
    const task = newTask()
    const id = newSession(task.id)
    output(id, 'working\n')
    transition(id, 'exited', 0)
    expect(lines.at(-1)).toEqual({ taskId: task.id, line: '' })
  })

  it('does not publish an empty line for a task that never reported', () => {
    const task = newTask()
    const id = newSession(task.id)
    transition(id, 'exited', 0)
    expect(lines).toEqual([])
  })
})
