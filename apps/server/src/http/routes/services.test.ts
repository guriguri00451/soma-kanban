import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ServerMessage } from '@soma-kanban/shared'
import { LONG_RUNNING_SCRIPT, createHarness, initRepo, nodePreset, useIsolatedGit, type Harness } from './test-harness.js'
import { createEventBus, createServices } from '../../services.js'
import { createAuthContext } from '../security/auth.js'
import { openStore } from '../../store/index.js'

beforeAll(useIsolatedGit)

const notice = (title: string): ServerMessage => ({ type: 'notify', title, body: '', level: 'info' })
const titles = (messages: ServerMessage[]) => messages.map((m) => (m.type === 'notify' ? m.title : m.type))

describe('EventBus', () => {
  it('delivers to every subscriber in order and stops after unsubscribe', () => {
    const bus = createEventBus()
    const first: ServerMessage[] = []
    const second: ServerMessage[] = []
    const stopFirst = bus.subscribe((m) => first.push(m))
    bus.subscribe((m) => second.push(m))
    bus.publish(notice('a'))
    stopFirst()
    bus.publish(notice('b'))
    expect(titles(first)).toEqual(['a'])
    expect(titles(second)).toEqual(['a', 'b'])
  })

  it('keeps delivering to other listeners when one throws', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const bus = createEventBus()
    const received: ServerMessage[] = []
    bus.subscribe(() => { throw new Error('bad listener') })
    bus.subscribe((m) => received.push(m))
    expect(() => bus.publish(notice('a'))).not.toThrow()
    expect(titles(received)).toEqual(['a'])
    vi.restoreAllMocks()
  })

  it('handles a publish from inside a listener without reordering or recursion', () => {
    const bus = createEventBus()
    const early: ServerMessage[] = []
    const late: ServerMessage[] = []
    bus.subscribe((m) => {
      early.push(m)
      if (m.type === 'notify' && m.title === 'outer') bus.publish(notice('inner'))
    })
    bus.subscribe((m) => late.push(m))
    bus.publish(notice('outer'))
    expect(titles(early)).toEqual(['outer', 'inner'])
    expect(titles(late)).toEqual(['outer', 'inner'])
  })

  it('lets a listener unsubscribe itself during delivery', () => {
    const bus = createEventBus()
    const calls: string[] = []
    const stop = bus.subscribe(() => { calls.push('once'); stop() })
    bus.publish(notice('a'))
    bus.publish(notice('b'))
    expect(calls).toEqual(['once'])
  })

  it('treats subscribing the same function twice as two independent subscriptions', () => {
    const bus = createEventBus()
    const listener = vi.fn()
    const stopFirst = bus.subscribe(listener)
    bus.subscribe(listener)
    stopFirst()
    bus.publish(notice('a'))
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('recovers after a throwing listener so later publishes are still delivered', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const bus = createEventBus()
    const received: ServerMessage[] = []
    let shouldThrow = true
    bus.subscribe((m) => { if (shouldThrow) { shouldThrow = false; throw new Error('once') } received.push(m) })
    bus.publish(notice('a'))
    bus.publish(notice('b'))
    expect(titles(received)).toEqual(['b'])
    vi.restoreAllMocks()
  })
})

describe('createServices', () => {
  let h: Harness | undefined
  afterEach(async () => { await h?.close(); h = undefined })

  it('shutdown stops running sessions and Play, closes the store and is idempotent', async () => {
    h = createHarness()
    const repo = initRepo(path.join(h.root, 'site'), { files: { 'index.html': 'x' } })
    const projectId = (await h.call('POST', '/api/projects', { body: { path: repo } })).body.project.id
    const taskId = (await h.call('POST', '/api/tasks', { body: { projectId, title: 't' } })).body.task.id
    const presetId = (await h.call('POST', '/api/presets', { body: nodePreset(LONG_RUNNING_SCRIPT) })).body.preset.id
    const session = (await h.call('POST', '/api/sessions', { body: { taskId, presetId } })).body.session
    await h.call('POST', `/api/tasks/${taskId}/play`)
    await h.waitForEvent((m) => m.type === 'play:state' && m.play.status === 'ready')

    const first = h.services.shutdown()
    expect(h.services.shutdown()).toBe(first)
    await first
    await expect(h.services.shutdown()).resolves.toBeUndefined()

    expect(h.events.some((m) => m.type === 'session:status' && m.session.id === session.id && m.session.status === 'exited')).toBe(true)
    expect(h.services.play.get(taskId).status).toBe('stopped')
    // 閉じた DB へのアクセスは例外になる
    expect(() => h!.services.store.tasks.list()).toThrow()
  })

  it('seeds the default presets and marks leftover running sessions as orphaned on startup', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'soma-services-'))
    try {
      const store = openStore({ home: path.join(root, 'home') })
      const project = store.projects.create({ name: 'p', path: root, source: 'manual' })
      const task = store.tasks.create({ projectId: project.id, title: 't' })
      const preset = store.presets.create({ name: 'x', command: 'x', args: [], env: {} })
      const leftover = store.sessions.create({ taskId: task.id, presetId: preset.id })
      store.sessions.updateStatus(leftover.id, 'running')
      const services = createServices({ store, auth: createAuthContext({ token: 'a'.repeat(64), port: 4317 }), serverUrl: 'http://127.0.0.1:4317', enableMacNotification: false })
      expect(store.sessions.get(leftover.id)?.status).toBe('orphaned')
      // 既に 1 件あるので、既定のプリセットは足されない
      expect(store.presets.list()).toHaveLength(1)
      await services.shutdown()
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('forwards notifier notices to the event bus', async () => {
    h = createHarness()
    h.services.notifier.notify({ title: 'T', body: 'B', level: 'success', taskId: 'x' })
    expect(h.events).toContainEqual({ type: 'notify', title: 'T', body: 'B', level: 'success', taskId: 'x' })
  })
})
