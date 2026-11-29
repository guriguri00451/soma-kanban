import { describe, expect, it, vi } from 'vitest'
import type { Session, Task, TaskColumn } from '@soma-kanban/shared'
import { ApiError, type ApiClient } from '../api/client'
import type { WsClient } from '../api/ws'
import { createStores } from './index'
import { aggregateSessionStatus } from './sessions.svelte'

function setup(apiOverrides: Partial<ApiClient> = {}) {
  const listeners = new Set<(m: Parameters<Parameters<WsClient['on']>[0]>[0]) => void>()
  const ws = { on: (l: (m: never) => void) => (listeners.add(l as never), () => listeners.delete(l as never)) } as unknown as WsClient
  const api = apiOverrides as ApiClient
  const stores = createStores({ api, ws })
  const emit = (message: Parameters<Parameters<WsClient['on']>[0]>[0]) => listeners.forEach((l) => l(message))
  return { stores, emit }
}

const task = (id: string, column: TaskColumn, order: number, projectId = 'p1'): Task => ({
  id, projectId, title: id, description: '', column, order, manualOverride: false, createdAt: '', updatedAt: '',
})
const session = (id: string, status: Session['status'], exitCode?: number, taskId = 't1'): Session =>
  (status === 'exited'
    ? { id, taskId, presetId: 'x', startedAt: '', status, exitCode: exitCode ?? 0 }
    : { id, taskId, presetId: 'x', startedAt: '', status }) as Session

describe('tasks store', () => {
  it('byColumn sorts by order and filters by the selected project', () => {
    const { stores } = setup()
    stores.tasks.items = [task('a', 'todo', 2), task('b', 'todo', 1), task('c', 'todo', 0, 'p2'), task('d', 'done', 0)]

    expect(stores.tasks.byColumn('todo').map((t) => t.id)).toEqual(['c', 'b', 'a'])
    stores.projects.select('p1')
    expect(stores.tasks.byColumn('todo').map((t) => t.id)).toEqual(['b', 'a'])
  })

  it('byColumn hides tasks of inactive projects under "all" but shows them when selected', () => {
    const { stores } = setup()
    stores.projects.items = [
      { id: 'p1', name: 'a', path: '/a', source: 'manual', isActive: true },
      { id: 'p2', name: 'b', path: '/b', source: 'scan', isActive: false },
    ]
    stores.tasks.items = [task('a', 'todo', 0), task('c', 'todo', 1, 'p2')]

    expect(stores.tasks.byColumn('todo').map((t) => t.id)).toEqual(['a'])
    stores.projects.select('p2')
    expect(stores.tasks.byColumn('todo').map((t) => t.id)).toEqual(['c'])
  })

  it('setActive(false) updates the item and clears the selection of that project', async () => {
    const updateProject = vi.fn().mockResolvedValue({ id: 'p1', name: 'a', path: '/a', source: 'manual', isActive: false })
    const { stores } = setup({ updateProject })
    stores.projects.items = [{ id: 'p1', name: 'a', path: '/a', source: 'manual', isActive: true }]
    stores.projects.select('p1')

    await stores.projects.setActive('p1', false)

    expect(stores.projects.activeItems).toEqual([])
    expect(stores.projects.selectedProjectId).toBeNull()
  })

  it('move updates optimistically before the API resolves', async () => {
    let resolve!: (t: Task) => void
    const moveTask = vi.fn(() => new Promise<Task>((r) => (resolve = r)))
    const { stores } = setup({ moveTask })
    stores.tasks.items = [task('a', 'todo', 0)]

    const pending = stores.tasks.move('a', 'review', 3)

    expect(stores.tasks.items[0]).toMatchObject({ column: 'review', order: 3 })
    resolve(task('a', 'review', 3))
    await pending
    expect(stores.tasks.lastError).toBeNull()
  })

  it('move rolls back and sets lastError when the API fails', async () => {
    const failure = new ApiError('conflict', 409, 'nope')
    const { stores } = setup({ moveTask: vi.fn().mockRejectedValue(failure) })
    stores.tasks.items = [task('a', 'todo', 0)]

    await stores.tasks.move('a', 'review', 3)

    expect(stores.tasks.items[0]).toMatchObject({ column: 'todo', order: 0, manualOverride: false })
    expect(stores.tasks.lastError).toBe(failure)
  })

  it('applies task:moved from the websocket', () => {
    const { stores, emit } = setup()
    stores.tasks.items = [task('a', 'todo', 0)]

    emit({ type: 'task:moved', taskId: 'a', column: 'done', order: 1 })

    expect(stores.tasks.items[0]).toMatchObject({ column: 'done', order: 1 })
  })

  it('update replaces the task with the server response', async () => {
    const updated = { ...task('a', 'todo', 0), title: 'renamed' }
    const { stores } = setup({ updateTask: vi.fn().mockResolvedValue(updated) })
    stores.tasks.items = [task('a', 'todo', 0)]

    await stores.tasks.update('a', { title: 'renamed' })

    expect(stores.tasks.items[0]?.title).toBe('renamed')
  })

  it('update keeps the task and records lastError when the API fails', async () => {
    const { stores } = setup({ updateTask: vi.fn().mockRejectedValue(new Error('bad')) })
    stores.tasks.items = [task('a', 'todo', 0)]

    const result = await stores.tasks.update('a', { title: 'x' })

    expect(result).toBeUndefined()
    expect(stores.tasks.items[0]?.title).toBe('a')
    expect(stores.tasks.lastError?.message).toBe('bad')
  })

  it('load stores a non-ApiError failure as an ApiError in lastError', async () => {
    const { stores } = setup({ listTasks: vi.fn().mockRejectedValue(new Error('bad')) })

    await stores.tasks.load()

    expect(stores.tasks.lastError).toBeInstanceOf(ApiError)
    expect(stores.tasks.lastError?.message).toBe('bad')
  })
})

describe('aggregateSessionStatus', () => {
  it('returns none without sessions', () => {
    expect(aggregateSessionStatus([])).toBe('none')
  })
  it('prefers running over waiting and failed', () => {
    expect(aggregateSessionStatus([session('1', 'waiting'), session('2', 'running'), session('3', 'exited', 1)])).toBe('running')
  })
  it('returns waiting when none is running', () => {
    expect(aggregateSessionStatus([session('1', 'waiting'), session('2', 'exited', 0)])).toBe('waiting')
  })
  it('returns exited when all exited with code 0', () => {
    expect(aggregateSessionStatus([session('1', 'exited', 0), session('2', 'exited', 0)])).toBe('exited')
  })
  it('returns failed when any exited with a non-zero code', () => {
    expect(aggregateSessionStatus([session('1', 'exited', 0), session('2', 'exited', 2)])).toBe('failed')
  })
})

describe('sessions store', () => {
  it('reflects session:status and scopes by task', () => {
    const { stores, emit } = setup()

    emit({ type: 'session:status', session: session('s1', 'running') })
    emit({ type: 'session:status', session: session('s1', 'waiting') })
    emit({ type: 'session:status', session: session('s2', 'running', undefined, 't2') })

    expect(stores.sessions.forTask('t1')).toHaveLength(1)
    expect(stores.sessions.aggregateStatus('t1')).toBe('waiting')
    expect(stores.sessions.aggregateStatus('t9')).toBe('none')
  })
})

describe('media / play stores', () => {
  it('adds media from media:added without duplicating', () => {
    const { stores, emit } = setup()
    const media = { id: 'm1', taskId: 't1', kind: 'image', source: 'capture', path: 'x', createdAt: '' } as const

    emit({ type: 'media:added', media })
    emit({ type: 'media:added', media })

    expect(stores.media.forTask('t1')).toHaveLength(1)
  })

  it('play stateFor defaults to stopped and follows play:state', () => {
    const { stores, emit } = setup()
    expect(stores.play.stateFor('t1')).toEqual({ taskId: 't1', status: 'stopped' })

    emit({ type: 'play:state', play: { taskId: 't1', status: 'ready', url: 'http://x' } })

    expect(stores.play.stateFor('t1').status).toBe('ready')
  })
})

describe('notifications store', () => {
  const notify = (title: string) => ({ type: 'notify', title, body: '', level: 'info' }) as const

  it('keeps at most 50 items, newest first', () => {
    const { stores, emit } = setup()
    for (let i = 0; i < 51; i++) emit(notify(`n${i}`))

    expect(stores.notifications.items).toHaveLength(50)
    expect(stores.notifications.items[0]?.title).toBe('n50')
  })

  it('counts unread and clears with markAllRead', () => {
    const { stores, emit } = setup()
    emit(notify('a'))
    emit(notify('b'))
    expect(stores.notifications.unreadCount).toBe(2)

    stores.notifications.markAllRead()

    expect(stores.notifications.unreadCount).toBe(0)
  })

  it('calls onNotify listeners, survives a throwing one, and stops after unregister', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { stores, emit } = setup()
    const listener = vi.fn()
    stores.notifications.onNotify(() => {
      throw new Error('boom')
    })
    const off = stores.notifications.onNotify(listener)

    emit(notify('a'))
    off()
    emit(notify('b'))

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener.mock.calls[0]?.[0]).toMatchObject({ title: 'a' })
  })
})

describe('TasksStore task:updated', () => {
  it('replaces the task with the pushed one (e.g. a PR URL that arrived after Done)', () => {
    const { stores, emit } = setup()
    stores.tasks.items = [task('a', 'done', 0)]

    emit({ type: 'task:updated', task: { ...task('a', 'done', 0), prUrl: 'https://github.com/o/r/pull/1' } })

    expect(stores.tasks.items[0]?.prUrl).toBe('https://github.com/o/r/pull/1')
  })
})
