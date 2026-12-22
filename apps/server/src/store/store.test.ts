import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Task } from '@soma-kanban/shared'
import { openStore, type Store } from './index.js'
import { openDatabase } from './db.js'
import { migrations } from './migrations.js'
import { AttachmentLimitError } from './repos.js'

let home: string
let store: Store

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'soma-store-'))
  store = openStore({ home })
})

afterEach(async () => {
  try { store.close() } catch { /* テスト内で閉じ済みの場合 */ }
  await fs.rm(home, { recursive: true, force: true })
})

const seedProject = (name = 'p', p = `/tmp/${name}`) => store.projects.create({ name, path: p, source: 'manual' })
const seedTask = (projectId: string, title: string) => store.tasks.create({ projectId, title })
const orders = (projectId: string, column: string) =>
  store.tasks.list({ projectId }).filter((t) => t.column === column).map((t) => [t.title, t.order])

describe('projects / scanRoots', () => {
  it('creates, finds, lists and deletes a project; unknown id returns undefined', () => {
    const root = store.scanRoots.create({ path: '/code' })
    const project = store.projects.create({ name: 'a', path: '/code/a', source: 'scan', rootId: root.id })
    expect(store.projects.get(project.id)).toEqual(project)
    expect(project.rootId).toBe(root.id)
    expect(store.projects.findByPath('/code/a')?.id).toBe(project.id)
    expect(store.projects.list()).toHaveLength(1)
    expect(store.projects.delete(project.id)).toBe(true)
    expect(store.projects.get(project.id)).toBeUndefined()
    expect(store.projects.findByPath('/code/a')).toBeUndefined()
  })

  it('defaults sharedFiles to .env for a new project', () => {
    expect(seedProject().sharedFiles).toEqual(['.env'])
  })

  it('replaces sharedFiles on update and keeps them when other fields change', () => {
    const project = seedProject()
    store.projects.update(project.id, { sharedFiles: ['.env.local', 'apps/web/.env'] })
    store.projects.update(project.id, { isActive: false })
    expect(store.projects.get(project.id)?.sharedFiles).toEqual(['.env.local', 'apps/web/.env'])
  })

  it('stores an empty sharedFiles list', () => {
    const project = seedProject()
    expect(store.projects.update(project.id, { sharedFiles: [] })?.sharedFiles).toEqual([])
  })

  it('rejects a duplicate project path', () => {
    seedProject('a', '/x')
    expect(() => seedProject('b', '/x')).toThrow()
  })

  it('creates, lists and deletes scan roots and rejects duplicate paths', () => {
    const root = store.scanRoots.create({ path: '/code' })
    expect(store.scanRoots.list()).toEqual([root])
    expect(() => store.scanRoots.create({ path: '/code' })).toThrow()
    expect(store.scanRoots.delete(root.id)).toBe(true)
    expect(store.scanRoots.list()).toEqual([])
  })
})

describe('presets', () => {
  it('round-trips args/env as JSON and supports update and delete', () => {
    const preset = store.presets.create({ name: 'claude', command: 'claude', args: ['--a', 'b c'], env: { K: 'v' } })
    expect(store.presets.get(preset.id)).toEqual(preset)
    const updated = store.presets.update(preset.id, { args: [], env: { X: '1' } })
    expect(updated).toMatchObject({ name: 'claude', args: [], env: { X: '1' } })
    expect(store.presets.list()).toHaveLength(1)
    expect(store.presets.delete(preset.id)).toBe(true)
    expect(store.presets.get(preset.id)).toBeUndefined()
    expect(store.presets.update('missing', { name: 'x' })).toBeUndefined()
  })
})

describe('tasks', () => {
  it('appends new tasks to the end of todo and supports update/delete', () => {
    const project = seedProject()
    const a = seedTask(project.id, 'a')
    const b = store.tasks.create({ projectId: project.id, title: 'b', description: 'd', branch: 'br', worktreePath: '/w' })
    expect([a.order, b.order, b.column, b.manualOverride]).toEqual([0, 1, 'todo', false])
    expect(b).toMatchObject({ description: 'd', branch: 'br', worktreePath: '/w' })
    expect(store.tasks.update(b.id, { title: 'b2' })).toMatchObject({ title: 'b2', branch: 'br' })
    expect(store.tasks.delete(a.id)).toBe(true)
    expect(store.tasks.get(a.id)).toBeUndefined()
    expect(store.tasks.get(b.id)?.order).toBe(0)
  })

  it('filters list by projectId', () => {
    const p1 = seedProject('p1')
    const p2 = seedProject('p2')
    seedTask(p1.id, 'x')
    seedTask(p2.id, 'y')
    expect(store.tasks.list({ projectId: p1.id }).map((t) => t.title)).toEqual(['x'])
    expect(store.tasks.list()).toHaveLength(2)
  })

  describe('parent / child', () => {
    it('stores parentId, role and orchestrationState, and lists children of a parent only', () => {
      const p = seedProject()
      const parent = store.tasks.create({ projectId: p.id, title: 'parent', role: 'coordinator', orchestrationState: 'running' })
      const child = store.tasks.create({ projectId: p.id, title: 'child', parentId: parent.id, role: 'worker', orchestrationState: 'pending' })
      seedTask(p.id, 'unrelated')
      expect(store.tasks.get(child.id)).toMatchObject({ parentId: parent.id, role: 'worker', orchestrationState: 'pending' })
      expect(store.tasks.listChildren(parent.id).map((t) => t.id)).toEqual([child.id])
      expect(store.tasks.listChildren(child.id)).toEqual([])
    })

    it('leaves the three fields absent on an ordinary task', () => {
      const task = seedTask(seedProject().id, 'plain')
      expect(task).not.toHaveProperty('parentId')
      expect(task).not.toHaveProperty('role')
      expect(task).not.toHaveProperty('orchestrationState')
    })

    it('updates orchestrationState, keeps it when omitted, and clears it with null', () => {
      const p = seedProject()
      const parent = store.tasks.create({ projectId: p.id, title: 'parent', role: 'coordinator' })
      const child = store.tasks.create({ projectId: p.id, title: 'c', parentId: parent.id, role: 'worker', orchestrationState: 'running' })
      expect(store.tasks.update(child.id, { orchestrationState: 'blocked' })?.orchestrationState).toBe('blocked')
      expect(store.tasks.update(child.id, { title: 'c2' })).toMatchObject({ title: 'c2', orchestrationState: 'blocked' })
      expect(store.tasks.update(child.id, { orchestrationState: null })).not.toHaveProperty('orchestrationState')
    })

    it('detaches children (keeps them) when the parent is deleted', () => {
      const p = seedProject()
      const parent = store.tasks.create({ projectId: p.id, title: 'parent', role: 'coordinator' })
      const child = store.tasks.create({ projectId: p.id, title: 'c', parentId: parent.id, role: 'worker' })
      store.tasks.delete(parent.id)
      const kept = store.tasks.get(child.id)
      expect(kept).toBeDefined()
      expect(kept).not.toHaveProperty('parentId')
    })

    it('rejects an unknown role, an unknown state and a missing parent', () => {
      const p = seedProject()
      expect(() => store.tasks.create({ projectId: p.id, title: 'x', role: 'boss' as never })).toThrow()
      expect(() => store.tasks.create({ projectId: p.id, title: 'x', orchestrationState: 'zzz' as never })).toThrow()
      expect(() => store.tasks.create({ projectId: p.id, title: 'x', parentId: 'missing' })).toThrow()
    })
  })

  describe('move', () => {
    it('reorders within the same column and keeps orders contiguous from 0', () => {
      const p = seedProject()
      const [a, , c] = ['a', 'b', 'c'].map((t) => seedTask(p.id, t)) as [Task, Task, Task]
      store.tasks.move(a.id, 'todo', 2, { manual: true })
      expect(orders(p.id, 'todo')).toEqual([['b', 0], ['c', 1], ['a', 2]])
      store.tasks.move(c.id, 'todo', 0, { manual: true })
      expect(orders(p.id, 'todo')).toEqual([['c', 0], ['b', 1], ['a', 2]])
    })

    it('moves to another column and renumbers both source and destination', () => {
      const p = seedProject()
      const [a, , c] = ['a', 'b', 'c'].map((t) => seedTask(p.id, t)) as [Task, Task, Task]
      const d = seedTask(p.id, 'd')
      store.tasks.move(d.id, 'review', 0, { manual: true })
      store.tasks.move(a.id, 'review', 0, { manual: true })
      expect(orders(p.id, 'review')).toEqual([['a', 0], ['d', 1]])
      expect(orders(p.id, 'todo')).toEqual([['b', 0], ['c', 1]])
      store.tasks.move(c.id, 'review', 1, { manual: true })
      expect(orders(p.id, 'review')).toEqual([['a', 0], ['c', 1], ['d', 2]])
      expect(orders(p.id, 'todo')).toEqual([['b', 0]])
    })

    it('clamps an out-of-range order to the end of the column', () => {
      const p = seedProject()
      const a = seedTask(p.id, 'a')
      const b = seedTask(p.id, 'b')
      store.tasks.move(a.id, 'done', 99, { manual: false })
      store.tasks.move(b.id, 'done', -5, { manual: false })
      expect(orders(p.id, 'done')).toEqual([['b', 0], ['a', 1]])
    })

    it('sets manualOverride true for manual moves and false for automatic ones', () => {
      const p = seedProject()
      const a = seedTask(p.id, 'a')
      expect(store.tasks.move(a.id, 'in_progress', 0, { manual: true })?.manualOverride).toBe(true)
      expect(store.tasks.move(a.id, 'review', 0, { manual: false })?.manualOverride).toBe(false)
    })

    it('returns undefined for an unknown task', () => {
      expect(store.tasks.move('missing', 'done', 0, { manual: true })).toBeUndefined()
    })
  })
})

describe('sessions', () => {
  const seedSession = () => {
    const task = seedTask(seedProject().id, 't')
    return store.sessions.create({ taskId: task.id, presetId: 'preset' })
  }

  it('starts in "starting" and tracks pid/exit', () => {
    const session = seedSession()
    expect(session.status).toBe('starting')
    expect(store.sessions.updateStatus(session.id, 'running', { pid: 42 })).toMatchObject({ status: 'running', pid: 42 })
    const exited = store.sessions.updateStatus(session.id, 'exited', { exitCode: 0 })
    expect(exited).toMatchObject({ status: 'exited', exitCode: 0, pid: 42 })
    expect(exited?.endedAt).toBeTypeOf('string')
    expect(store.sessions.list({ taskId: session.taskId })).toHaveLength(1)
    expect(store.sessions.get('missing')).toBeUndefined()
  })

  it('rejects exitCode on a non-exited status', () => {
    const session = seedSession()
    expect(() => store.sessions.updateStatus(session.id, 'running', { exitCode: 1 })).toThrow(/exitCode/)
  })

  it('markRunningAsOrphaned changes only starting/running/waiting sessions and returns the count', () => {
    const task = seedTask(seedProject().id, 't')
    const make = () => store.sessions.create({ taskId: task.id, presetId: 'p' })
    const starting = make()
    const running = make()
    const waiting = make()
    const exited = make()
    store.sessions.updateStatus(running.id, 'running')
    store.sessions.updateStatus(waiting.id, 'waiting')
    store.sessions.updateStatus(exited.id, 'exited', { exitCode: 0 })
    expect(store.sessions.markRunningAsOrphaned()).toBe(3)
    expect([starting, running, waiting].map((s) => store.sessions.get(s.id)?.status)).toEqual(['orphaned', 'orphaned', 'orphaned'])
    expect(store.sessions.get(exited.id)).toMatchObject({ status: 'exited', exitCode: 0 })
    expect(store.sessions.markRunningAsOrphaned()).toBe(0)
  })
})

describe('logs', () => {
  it('numbers chunks from 1 per session and filters with afterSeq', () => {
    const task = seedTask(seedProject().id, 't')
    const s1 = store.sessions.create({ taskId: task.id, presetId: 'p' })
    const s2 = store.sessions.create({ taskId: task.id, presetId: 'p' })
    expect(['a', 'b', 'c'].map((c) => store.logs.append(s1.id, c).seq)).toEqual([1, 2, 3])
    expect(store.logs.append(s2.id, 'x').seq).toBe(1)
    expect(store.logs.list(s1.id).map((l) => l.chunk)).toEqual(['a', 'b', 'c'])
    expect(store.logs.list(s1.id, { afterSeq: 1 }).map((l) => l.seq)).toEqual([2, 3])
    expect(store.logs.list(s1.id, { afterSeq: 3 })).toEqual([])
  })

  describe('tail', () => {
    const seedSession = () => store.sessions.create({ taskId: seedTask(seedProject().id, 't').id, presetId: 'p' })

    it('returns only the last maxBytes across chunks, and everything when it fits', () => {
      const session = seedSession()
      for (const chunk of ['abc', 'def', 'ghi']) store.logs.append(session.id, chunk)
      expect(store.logs.tail(session.id, 5)).toBe('efghi')
      expect(store.logs.tail(session.id, 100)).toBe('abcdefghi')
    })

    it('reads across more rows than one page', () => {
      const session = seedSession()
      for (let i = 0; i < 200; i++) store.logs.append(session.id, String(i % 10))
      expect(store.logs.tail(session.id, 150)).toHaveLength(150)
      expect(store.logs.tail(session.id, 1000)).toHaveLength(200)
    })

    it('never starts in the middle of a multibyte character', () => {
      const session = seedSession()
      store.logs.append(session.id, 'あいう')
      const tail = store.logs.tail(session.id, 4)
      expect(tail).toBe('う')
      expect(tail).not.toContain('\uFFFD')
    })

    it('returns an empty string for zero bytes, no logs, or another session', () => {
      const session = seedSession()
      store.logs.append(session.id, 'abc')
      expect(store.logs.tail(session.id, 0)).toBe('')
      expect(store.logs.tail('nope', 10)).toBe('')
    })
  })
})

describe('playConfigs', () => {
  it('returns undefined until upserted, then overwrites', () => {
    const p = seedProject()
    expect(store.playConfigs.get(p.id)).toBeUndefined()
    expect(store.playConfigs.upsert(p.id, { command: 'npm run dev' })).toEqual({ projectId: p.id, command: 'npm run dev' })
    expect(store.playConfigs.upsert(p.id, { readyPattern: 'ready' })).toEqual({ projectId: p.id, readyPattern: 'ready' })
  })
})

describe('media / annotations', () => {
  it('creates media and annotations, round-trips strokes, and marks sent', () => {
    const task = seedTask(seedProject().id, 't')
    const session = store.sessions.create({ taskId: task.id, presetId: 'p' })
    const media = store.media.create({ taskId: task.id, sessionId: session.id, kind: 'image', source: 'capture', path: '/m.png' })
    expect(store.media.get(media.id)).toEqual(media)
    expect(store.media.list({ taskId: task.id })).toEqual([media])
    const strokes = [{ tool: 'pen' as const, color: '#f00', width: 3, points: [{ x: 1, y: 2 }] }]
    const annotation = store.annotations.create({ mediaId: media.id, frameMs: 500, strokes, comment: 'fix', renderedPath: '/r.png' })
    expect(annotation).toMatchObject({ strokes, frameMs: 500 })
    expect(annotation.sentAt).toBeUndefined()
    expect(store.annotations.markSent(annotation.id)?.sentAt).toBeTypeOf('string')
    expect(store.annotations.get('missing')).toBeUndefined()
  })
})

describe('persistence and cascade', () => {
  it('keeps data after close and reopen with the same home', () => {
    const project = seedProject()
    store.close()
    store = openStore({ home })
    expect(store.projects.get(project.id)).toEqual(project)
  })

  it('creates home with mode 0700 and exposes it', async () => {
    const nested = path.join(home, 'nested')
    const other = openStore({ home: nested })
    try {
      expect(other.home).toBe(nested)
      expect((await fs.stat(nested)).mode & 0o777).toBe(0o700)
    } finally {
      other.close()
    }
  })

  it('deleting a project removes its tasks, sessions, logs, media and annotations', () => {
    const project = seedProject()
    const task = seedTask(project.id, 't')
    const session = store.sessions.create({ taskId: task.id, presetId: 'p' })
    store.logs.append(session.id, 'x')
    const media = store.media.create({ taskId: task.id, kind: 'image', source: 'agent', path: '/m' })
    const annotation = store.annotations.create({ mediaId: media.id, strokes: [], comment: '', renderedPath: '/r' })
    store.playConfigs.upsert(project.id, { command: 'c' })
    store.projects.delete(project.id)
    expect(store.tasks.get(task.id)).toBeUndefined()
    expect(store.sessions.get(session.id)).toBeUndefined()
    expect(store.logs.list(session.id)).toEqual([])
    expect(store.media.get(media.id)).toBeUndefined()
    expect(store.annotations.get(annotation.id)).toBeUndefined()
    expect(store.playConfigs.get(project.id)).toBeUndefined()
  })
})

describe('attachments', () => {
  const input = (taskId: string, id = crypto.randomUUID()) => ({ id, taskId, fileName: 'a.png', mime: 'image/png' as const, sizeBytes: 10 })

  it('creates, gets, lists in creation order and deletes an attachment', () => {
    const task = seedTask(seedProject().id, 't')
    const first = store.attachments.create(input(task.id), 5)
    const second = store.attachments.create(input(task.id), 5)
    expect(store.attachments.get(first.id)).toEqual(first)
    expect(store.attachments.list(task.id).map((a) => a.id)).toEqual([first.id, second.id])
    expect(store.attachments.delete(first.id)).toBe(true)
    expect(store.attachments.delete(first.id)).toBe(false)
    expect(store.attachments.list(task.id)).toHaveLength(1)
  })

  it('rejects an attachment beyond the per-task limit and leaves the count unchanged', () => {
    const task = seedTask(seedProject().id, 't')
    store.attachments.create(input(task.id), 1)
    expect(() => store.attachments.create(input(task.id), 1)).toThrow(AttachmentLimitError)
    expect(store.attachments.list(task.id)).toHaveLength(1)
  })

  it('counts the limit per task, not globally', () => {
    const project = seedProject()
    const a = seedTask(project.id, 'a')
    const b = seedTask(project.id, 'b')
    store.attachments.create(input(a.id), 1)
    expect(() => store.attachments.create(input(b.id), 1)).not.toThrow()
  })

  it('rejects a mime type outside png/jpeg', () => {
    const task = seedTask(seedProject().id, 't')
    expect(() => store.attachments.create({ ...input(task.id), mime: 'image/gif' as never }, 5)).toThrow()
  })

  it('removes rows when the task is deleted', () => {
    const task = seedTask(seedProject().id, 't')
    const attachment = store.attachments.create(input(task.id), 5)
    store.tasks.delete(task.id)
    expect(store.attachments.get(attachment.id)).toBeUndefined()
  })
})

describe('attachment edits', () => {
  it('keeps the revision counting up across a revert so workdir copy names never repeat', () => {
    const task = store.tasks.create({ projectId: store.projects.create({ name: 'p', path: '/tmp/p', source: 'manual' }).id, title: 't' })
    const attachment = store.attachments.create({ id: 'a1', taskId: task.id, fileName: 'a.png', mime: 'image/png', sizeBytes: 1 }, 5)
    store.attachments.setEdited(attachment.id, { mime: 'image/png', sizeBytes: 2 })
    expect(store.attachments.clearEdited(attachment.id)?.edited).toBeUndefined()
    expect(store.attachments.setEdited(attachment.id, { mime: 'image/png', sizeBytes: 3 })?.edited?.revision).toBe(2)
  })
})

describe('migrations', () => {
  it('creates the task_attachments table on a fresh database', () => {
    store.close()
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
    const raw = new DatabaseSync(path.join(home, 'kanban.db'))
    const columns = (raw.prepare("PRAGMA table_info('task_attachments')").all() as Array<{ name: string }>).map((c) => c.name)
    const version = (raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version
    raw.close()
    expect(columns).toEqual([
      'id', 'task_id', 'file_name', 'mime', 'size_bytes', 'created_at', 'edited_mime', 'edited_size_bytes', 'edited_at', 'edited_revision',
    ])
    expect(version).toBeGreaterThanOrEqual(3)
  })

  it('upgrades a v2 database to the latest schema keeping existing tasks as ordinary tasks', () => {
    store.close()
    const upgradeHome = path.join(home, 'upgrade')
    const v2 = openDatabase(upgradeHome, migrations.filter((m) => m.version <= 2))
    v2.exec(`INSERT INTO projects (id, name, path, source) VALUES ('p', 'p', '/p', 'manual');
      INSERT INTO tasks (id, project_id, title, column_name, position, created_at, updated_at)
      VALUES ('t', 'p', 'old', 'todo', 0, 'x', 'x')`)
    v2.close()
    const upgraded = openStore({ home: upgradeHome })
    try {
      const task = upgraded.tasks.get('t')
      expect(task).toMatchObject({ id: 't', title: 'old' })
      expect(task).not.toHaveProperty('parentId')
      expect(task).not.toHaveProperty('role')
    } finally {
      upgraded.close()
    }
    store = openStore({ home })
  })

  it('upgrades a v6 database keeping sent annotations and lists them with new text instructions', () => {
    store.close()
    const upgradeHome = path.join(home, 'upgrade-v6')
    const v6 = openDatabase(upgradeHome, migrations.filter((m) => m.version <= 6))
    v6.exec(`INSERT INTO projects (id, name, path, source) VALUES ('p', 'p', '/p', 'manual');
      INSERT INTO tasks (id, project_id, title, column_name, position, created_at, updated_at)
      VALUES ('t', 'p', 'old', 'review', 0, 'x', 'x');
      INSERT INTO media (id, task_id, kind, source, path, created_at) VALUES ('m', 't', 'image', 'agent', '/m.png', 'x');
      INSERT INTO annotations (id, media_id, strokes, comment, rendered_path, sent_at)
      VALUES ('a', 'm', '[]', 'old comment', '/r.png', '2026-01-01T00:00:00.000Z')`)
    v6.close()
    const upgraded = openStore({ home: upgradeHome })
    try {
      const added = upgraded.annotations.createSentInstruction('t', 'new comment')
      expect(upgraded.annotations.listSentByTask('t')).toEqual([
        { id: 'a', mediaId: 'm', comment: 'old comment', sentAt: '2026-01-01T00:00:00.000Z' },
        added,
      ])
      upgraded.tasks.delete('t')
      expect(upgraded.annotations.listSentByTask('t')).toEqual([])
    } finally {
      upgraded.close()
    }
    store = openStore({ home })
  })

  it('upgrades a v7 database giving existing projects the default shared files', () => {
    store.close()
    const upgradeHome = path.join(home, 'upgrade-v7')
    const v7 = openDatabase(upgradeHome, migrations.filter((m) => m.version <= 7))
    v7.exec(`INSERT INTO projects (id, name, path, source) VALUES ('p', 'p', '/p', 'manual')`)
    v7.close()
    const upgraded = openStore({ home: upgradeHome })
    try {
      expect(upgraded.projects.get('p')?.sharedFiles).toEqual(['.env'])
    } finally {
      upgraded.close()
    }
    store = openStore({ home })
  })

  it('fails with a clear message when the database is newer than the code', () => {
    store.close()
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
    const raw = new DatabaseSync(path.join(home, 'kanban.db'))
    raw.exec('PRAGMA user_version = 9999')
    raw.close()
    expect(() => openStore({ home })).toThrow(/version 9999 is newer than this app supports/)
  })
})
