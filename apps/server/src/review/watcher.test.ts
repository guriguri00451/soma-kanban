import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Media } from '@soma-kanban/shared'
import { openStore, type Store } from '../store/index.js'
import { MediaStorage } from './media-storage.js'
import { ReviewWatcher } from './watcher.js'

const STABLE_MS = 500
const WAIT_TIMEOUT_MS = 10_000

let root: string
let store: Store
let storage: MediaStorage
let watcher: ReviewWatcher
let reviewDir: string
let taskId: string
let imported: Media[]

/** 実 I/O の完了を、setImmediate で譲りながら待つ（setTimeout はフェイクにしているため使わない） */
async function until(condition: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`timeout: ${label}`)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

/** 取り込み候補としてタイマーが張られるまで待つ */
const untilArmed = (count = 1) => until(() => vi.getTimerCount() >= count, 'timer armed')

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(STABLE_MS)
  await watcher.whenIdle()
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'soma-review-'))
  store = openStore({ home: path.join(root, 'home') })
  storage = new MediaStorage(store)
  watcher = new ReviewWatcher({ store, storage, stableMs: STABLE_MS, maxBytes: 1024 })
  const project = store.projects.create({ name: 'p', path: path.join(root, 'project'), source: 'manual' })
  taskId = store.tasks.create({ projectId: project.id, title: 't' }).id
  reviewDir = path.join(root, 'project', '.soma', 'review')
  imported = []
  watcher.onMedia((media) => imported.push(media))
})

afterEach(async () => {
  watcher.dispose()
  await watcher.whenIdle()
  vi.useRealTimers()
  store.close()
  await fs.rm(root, { recursive: true, force: true })
})

describe('ReviewWatcher', () => {
  it('imports a png placed in the directory after it stays stable', async () => {
    watcher.watch(taskId, undefined, reviewDir)
    await watcher.whenIdle()
    await fs.writeFile(path.join(reviewDir, 'shot.png'), 'png-bytes')
    await untilArmed()
    await settle()

    expect(imported).toHaveLength(1)
    expect(imported[0]).toMatchObject({ taskId, kind: 'image', source: 'agent' })
    expect(await fs.readFile(imported[0]!.path, 'utf8')).toBe('png-bytes')
    expect(imported[0]!.path.startsWith(path.join(store.home, 'media', taskId) + path.sep)).toBe(true)
    // 元のファイルは消さない
    expect(await fs.readFile(path.join(reviewDir, 'shot.png'), 'utf8')).toBe('png-bytes')
  })

  it('does not import while the file size is still changing, then imports once stable', async () => {
    watcher.watch(taskId, undefined, reviewDir)
    await watcher.whenIdle()
    const file = path.join(reviewDir, 'big.webm')
    await fs.writeFile(file, 'aaa')
    await untilArmed()
    await fs.appendFile(file, 'bbb')

    await settle()
    expect(imported).toHaveLength(0)

    await settle()
    expect(imported).toHaveLength(1)
    expect(await fs.readFile(imported[0]!.path, 'utf8')).toBe('aaabbb')
  })

  it('ignores unsupported extensions and nested directories', async () => {
    await fs.mkdir(path.join(reviewDir, 'sub.png'), { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'notes.txt'), 'x')
    await fs.writeFile(path.join(reviewDir, 'run.sh'), 'x')
    watcher.watch(taskId, undefined, reviewDir)
    await watcher.whenIdle()
    await settle()

    expect(imported).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('imports files that already existed when watching started', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'old.jpg'), 'one')
    await fs.writeFile(path.join(reviewDir, 'old.mp4'), 'two')
    const preset = store.presets.create({ name: 'x', command: 'x', args: [], env: {} })
    const session = store.sessions.create({ taskId, presetId: preset.id })
    watcher.watch(taskId, session.id, reviewDir)
    await untilArmed(2)
    await settle()

    expect(imported.map((m) => m.kind).sort()).toEqual(['image', 'video'])
    expect(imported.every((m) => m.sessionId === session.id)).toBe(true)
  })

  it('does not import the same unchanged file twice, even after rewatching', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    const file = path.join(reviewDir, 'a.png')
    await fs.writeFile(file, 'same')
    watcher.watch(taskId, undefined, reviewDir)
    await untilArmed()
    await settle()
    expect(imported).toHaveLength(1)

    watcher.watch(taskId, undefined, reviewDir)
    await untilArmed()
    await settle()
    expect(imported).toHaveLength(1)
  })

  it('does not import files larger than maxBytes', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'huge.png'), Buffer.alloc(2048))
    watcher.watch(taskId, undefined, reviewDir)
    await untilArmed()
    await settle()

    expect(imported).toHaveLength(0)
    expect(store.media.list({ taskId })).toHaveLength(0)
  })

  it('rejects a symlink pointing outside the review directory', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    const secret = path.join(root, 'secret.png')
    await fs.writeFile(secret, 'secret')
    await fs.symlink(secret, path.join(reviewDir, 'shot.png'))
    watcher.watch(taskId, undefined, reviewDir)
    await watcher.whenIdle()
    await settle()

    expect(imported).toHaveLength(0)
    expect(store.media.list({ taskId })).toHaveLength(0)
  })

  it('rejects a symlink pointing inside the review directory', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.symlink(path.join(reviewDir, 'real.txt'), path.join(reviewDir, 'link.png'))
    await fs.writeFile(path.join(reviewDir, 'real.txt'), 'x')
    watcher.watch(taskId, undefined, reviewDir)
    await watcher.whenIdle()
    await settle()

    expect(imported).toHaveLength(0)
  })

  it('rejects a file swapped for a symlink after it was observed', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    const secret = path.join(root, 'secret.png')
    await fs.writeFile(secret, 'secret')
    const file = path.join(reviewDir, 'swap.png')
    await fs.writeFile(file, 'secret') // 同じサイズ・同じ内容に見せる
    watcher.watch(taskId, undefined, reviewDir)
    await untilArmed()
    await fs.rm(file)
    await fs.symlink(secret, file)
    await settle()

    expect(imported).toHaveLength(0)
  })

  it('does not import after unwatch', async () => {
    watcher.watch(taskId, undefined, reviewDir)
    await watcher.whenIdle()
    await fs.writeFile(path.join(reviewDir, 'late.png'), 'x')
    await untilArmed()
    watcher.unwatch(taskId)
    await settle()

    expect(imported).toHaveLength(0)
  })

  it('does not import after dispose', async () => {
    watcher.watch(taskId, undefined, reviewDir)
    await watcher.whenIdle()
    await fs.writeFile(path.join(reviewDir, 'late.png'), 'x')
    await untilArmed()
    watcher.dispose()
    await settle()

    expect(imported).toHaveLength(0)
  })

  it('keeps working when the review directory disappears', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'gone.png'), 'x')
    watcher.watch(taskId, undefined, reviewDir)
    await untilArmed()
    await fs.rm(reviewDir, { recursive: true })
    await settle()

    expect(imported).toHaveLength(0)
    expect(warn.mock.calls.flat().join(' ')).not.toContain('gone.png')
    warn.mockRestore()
  })
})

describe('MediaStorage.resolveMediaFile', () => {
  async function saveOne(): Promise<Media> {
    return storage.save({ taskId, source: 'capture', extension: '.png', content: Buffer.from('img') })
  }

  it('returns the real path and content type for a stored file', async () => {
    const media = await saveOne()
    const resolved = storage.resolveMediaFile(media.id)

    expect(resolved?.contentType).toBe('image/png')
    expect(resolved?.path).toBe(await fs.realpath(media.path))
  })

  it('returns undefined when the DB path points outside <home>/media', async () => {
    const outside = path.join(root, 'outside.png')
    await fs.writeFile(outside, 'x')
    const media = store.media.create({ taskId, kind: 'image', source: 'agent', path: outside })

    expect(storage.resolveMediaFile(media.id)).toBeUndefined()
  })

  it('returns undefined when the DB path uses ../ to leave the media directory', async () => {
    await fs.writeFile(path.join(root, 'home', 'outside.png'), 'x')
    const sneaky = path.join(store.home, 'media', taskId, '..', '..', 'outside.png')
    const media = store.media.create({ taskId, kind: 'image', source: 'agent', path: sneaky })

    expect(storage.resolveMediaFile(media.id)).toBeUndefined()
  })

  it('returns undefined when a symlink inside the media directory points outside', async () => {
    const outside = path.join(root, 'outside.png')
    await fs.writeFile(outside, 'x')
    await fs.mkdir(path.join(store.home, 'media', taskId), { recursive: true })
    const link = path.join(store.home, 'media', taskId, 'link.png')
    await fs.symlink(outside, link)
    const media = store.media.create({ taskId, kind: 'image', source: 'agent', path: link })

    expect(storage.resolveMediaFile(media.id)).toBeUndefined()
  })

  it('returns undefined for an unknown media id', () => {
    expect(storage.resolveMediaFile('00000000-0000-4000-8000-000000000000')).toBeUndefined()
  })
})
