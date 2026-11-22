import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Media } from '@soma-kanban/shared'
import { openStore, type Store } from '../store/index.js'
import { MediaStorage } from './media-storage.js'
import { ReviewWatcher } from './watcher.js'

const STABLE_MS = 500
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
/** マジックナンバー付きの最小の中身。body を変えると別の内容（別ハッシュ）になる */
const png = (body = '') => Buffer.concat([PNG_SIGNATURE, Buffer.from(body)])
const jpeg = (body = '') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(body)])
const mp4 = (body = '') => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.from(body)])
const webm = (body = '') => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from(body)])
const WAIT_TIMEOUT_MS = 10_000

let root: string
let store: Store
let storage: MediaStorage
let watcher: ReviewWatcher
let workdir: string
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

/** 遅れて届く fs.watch のイベントでタイマーが張り直されても取りこぼさないよう、タイマーが空になるまで進める */
async function drain(target: ReviewWatcher): Promise<void> {
  for (let round = 0; round < 20; round++) {
    await vi.advanceTimersByTimeAsync(STABLE_MS)
    await target.whenIdle()
    if (vi.getTimerCount() === 0) return
  }
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'soma-review-'))
  store = openStore({ home: path.join(root, 'home') })
  storage = new MediaStorage(store)
  watcher = new ReviewWatcher({ store, storage, stableMs: STABLE_MS, maxBytes: 1024 })
  await fs.mkdir(path.join(root, 'project'))
  const project = store.projects.create({ name: 'p', path: path.join(root, 'project'), source: 'manual' })
  taskId = store.tasks.create({ projectId: project.id, title: 't' }).id
  workdir = path.join(root, 'project')
  reviewDir = path.join(workdir, '.soma', 'review')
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
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await fs.writeFile(path.join(reviewDir, 'shot.png'), png('png-bytes'))
    await untilArmed()
    await settle()

    expect(imported).toHaveLength(1)
    expect(imported[0]).toMatchObject({ taskId, kind: 'image', source: 'agent' })
    expect((await fs.readFile(imported[0]!.path)).equals(png('png-bytes'))).toBe(true)
    expect(imported[0]!.path.startsWith(path.join(store.home, 'media', taskId) + path.sep)).toBe(true)
    // 元のファイルは消さない
    expect(await fs.stat(path.join(reviewDir, 'shot.png'))).toBeDefined()
  })

  it('does not import while the file size is still changing, then imports once stable', async () => {
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    const file = path.join(reviewDir, 'big.webm')
    await fs.writeFile(file, webm('aaa'))
    await untilArmed()
    await fs.appendFile(file, 'bbb')

    await settle()
    expect(imported).toHaveLength(0)

    await settle()
    expect(imported).toHaveLength(1)
    expect((await fs.readFile(imported[0]!.path)).equals(webm('aaabbb'))).toBe(true)
  })

  it('ignores unsupported extensions and nested directories', async () => {
    await fs.mkdir(path.join(reviewDir, 'sub.png'), { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'notes.txt'), 'x')
    await fs.writeFile(path.join(reviewDir, 'run.sh'), 'x')
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await settle()

    expect(imported).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('imports files that already existed when watching started', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'old.jpg'), jpeg('one'))
    await fs.writeFile(path.join(reviewDir, 'old.mp4'), mp4('two'))
    const preset = store.presets.create({ name: 'x', command: 'x', args: [], env: {} })
    const session = store.sessions.create({ taskId, presetId: preset.id })
    watcher.watch(taskId, session.id, workdir)
    await untilArmed(2)
    await settle()

    expect(imported.map((m) => m.kind).sort()).toEqual(['image', 'video'])
    expect(imported.every((m) => m.sessionId === session.id)).toBe(true)
  })

  it('does not import the same unchanged file twice, even after rewatching', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    const file = path.join(reviewDir, 'a.png')
    await fs.writeFile(file, png('same'))
    watcher.watch(taskId, undefined, workdir)
    await untilArmed()
    await settle()
    expect(imported).toHaveLength(1)

    watcher.watch(taskId, undefined, workdir)
    await untilArmed()
    await settle()
    expect(imported).toHaveLength(1)
  })

  it('does not import files larger than maxBytes', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'huge.png'), png(' '.repeat(2048)))
    watcher.watch(taskId, undefined, workdir)
    await untilArmed()
    await settle()

    expect(imported).toHaveLength(0)
    expect(store.media.list({ taskId })).toHaveLength(0)
  })

  it('rejects a symlink pointing outside the review directory', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    const secret = path.join(root, 'secret.png')
    await fs.writeFile(secret, png('secret'))
    await fs.symlink(secret, path.join(reviewDir, 'shot.png'))
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await settle()

    expect(imported).toHaveLength(0)
    expect(store.media.list({ taskId })).toHaveLength(0)
  })

  it('rejects a symlink pointing inside the review directory', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.symlink(path.join(reviewDir, 'real.txt'), path.join(reviewDir, 'link.png'))
    await fs.writeFile(path.join(reviewDir, 'real.txt'), 'x')
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await settle()

    expect(imported).toHaveLength(0)
  })

  it('rejects a file swapped for a symlink after it was observed', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    const secret = path.join(root, 'secret.png')
    await fs.writeFile(secret, png('secret'))
    const file = path.join(reviewDir, 'swap.png')
    await fs.writeFile(file, png('secret')) // 同じサイズ・同じ内容に見せる
    watcher.watch(taskId, undefined, workdir)
    await untilArmed()
    await fs.rm(file)
    await fs.symlink(secret, file)
    await settle()

    expect(imported).toHaveLength(0)
  })

  it('does not import after unwatch', async () => {
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await fs.writeFile(path.join(reviewDir, 'late.png'), png('x'))
    await untilArmed()
    watcher.unwatch(taskId)
    await settle()

    expect(imported).toHaveLength(0)
  })

  it('does not import after dispose', async () => {
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await fs.writeFile(path.join(reviewDir, 'late.png'), png('x'))
    await untilArmed()
    watcher.dispose()
    await settle()

    expect(imported).toHaveLength(0)
  })

  it('keeps working when the review directory disappears', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'gone.png'), png('x'))
    watcher.watch(taskId, undefined, workdir)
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
    return storage.save({ taskId, source: 'capture', extension: '.png', content: png('img') })
  }

  it('returns the real path and content type for a stored file', async () => {
    const media = await saveOne()
    const resolved = storage.resolveMediaFile(media.id)

    expect(resolved?.contentType).toBe('image/png')
    expect(resolved?.path).toBe(await fs.realpath(media.path))
  })

  it('returns undefined when the DB path points outside <home>/media', async () => {
    const outside = path.join(root, 'outside.png')
    await fs.writeFile(outside, png('x'))
    const media = store.media.create({ taskId, kind: 'image', source: 'agent', path: outside })

    expect(storage.resolveMediaFile(media.id)).toBeUndefined()
  })

  it('returns undefined when the DB path uses ../ to leave the media directory', async () => {
    await fs.writeFile(path.join(root, 'home', 'outside.png'), png('x'))
    const sneaky = path.join(store.home, 'media', taskId, '..', '..', 'outside.png')
    const media = store.media.create({ taskId, kind: 'image', source: 'agent', path: sneaky })

    expect(storage.resolveMediaFile(media.id)).toBeUndefined()
  })

  it('returns undefined when a symlink inside the media directory points outside', async () => {
    const outside = path.join(root, 'outside.png')
    await fs.writeFile(outside, png('x'))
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

describe('ReviewWatcher security', () => {
  const outsideDir = () => path.join(root, 'outside')

  async function expectNothingImported(): Promise<void> {
    await watcher.whenIdle()
    await settle()
    expect(imported).toHaveLength(0)
    expect(store.media.list({ taskId })).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  }

  it('does not watch or import through a .soma symlink pointing outside', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await fs.mkdir(path.join(outsideDir(), 'review'), { recursive: true })
    await fs.writeFile(path.join(outsideDir(), 'review', 'leak.png'), png('leak'))
    await fs.symlink(outsideDir(), path.join(workdir, '.soma'))
    watcher.watch(taskId, undefined, workdir)

    await expectNothingImported()
    expect(warn.mock.calls.flat().join(' ')).toContain('symlink')
    warn.mockRestore()
  })

  it('does not watch or import through a .soma/review symlink pointing outside', async () => {
    await fs.mkdir(path.join(workdir, '.soma'))
    await fs.mkdir(outsideDir())
    await fs.writeFile(path.join(outsideDir(), 'leak.png'), png('leak'))
    await fs.symlink(outsideDir(), reviewDir)
    watcher.watch(taskId, undefined, workdir)

    await expectNothingImported()
  })

  it('does not create review/ outside when .soma is a symlink', async () => {
    await fs.mkdir(outsideDir())
    await fs.symlink(outsideDir(), path.join(workdir, '.soma'))
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()

    expect(await fs.readdir(outsideDir())).toEqual([])
  })

  it('rejects a .soma/review symlink that points to a sibling directory with a similar name', async () => {
    // /project/.soma/review-evil は /project/.soma/review の接頭辞一致で配下に見えてしまう
    await fs.mkdir(path.join(workdir, '.soma', 'review-evil'), { recursive: true })
    await fs.writeFile(path.join(workdir, '.soma', 'review-evil', 'leak.png'), png('leak'))
    await fs.symlink(path.join(workdir, '.soma', 'review-evil'), reviewDir)
    watcher.watch(taskId, undefined, workdir)

    await expectNothingImported()
  })

  it('does not import a hard link to a file outside the review directory', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    const secretDir = await fs.mkdtemp(path.join(os.tmpdir(), 'soma-secret-'))
    try {
      const secret = path.join(secretDir, 'id_rsa.png')
      await fs.writeFile(secret, png('secret-key'))
      await fs.link(secret, path.join(reviewDir, 'leak.png'))
      watcher.watch(taskId, undefined, workdir)
      await untilArmed()

      await expectNothingImported()
    } finally {
      await fs.rm(secretDir, { recursive: true, force: true })
    }
  })

  it('imports a file once even when it is touched repeatedly', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    const file = path.join(reviewDir, 'a.png')
    await fs.writeFile(file, png('same'))
    watcher.watch(taskId, undefined, workdir)
    for (let round = 1; round <= 5; round++) {
      await until(() => vi.getTimerCount() >= 1, 'timer armed')
      await settle()
      const time = new Date(Date.now() + round * 10_000)
      await fs.utimes(file, time, time)
      watcher.watch(taskId, undefined, workdir) // 再スキャン（touch の検知と同じ経路）
    }
    await until(() => vi.getTimerCount() >= 1, 'timer armed')
    await settle()

    expect(store.media.list({ taskId })).toHaveLength(1)
  })

  it('imports identical content under a different name only once', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'one.png'), png('dup'))
    await fs.writeFile(path.join(reviewDir, 'two.png'), png('dup'))
    watcher.watch(taskId, undefined, workdir)
    await untilArmed(2)
    await settle()

    expect(store.media.list({ taskId })).toHaveLength(1)
  })

  it('does not import again after a restart when the task already has the same content', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'one.png'), png('persist'))
    watcher.watch(taskId, undefined, workdir)
    await untilArmed()
    await settle()
    watcher.dispose()

    const restarted = new ReviewWatcher({ store, storage, stableMs: STABLE_MS })
    restarted.watch(taskId, undefined, workdir)
    await until(() => vi.getTimerCount() >= 1, 'timer armed')
    await vi.advanceTimersByTimeAsync(STABLE_MS)
    await restarted.whenIdle()
    restarted.dispose()

    expect(store.media.list({ taskId })).toHaveLength(1)
  })

  it('stops importing once the per-task count limit is reached and warns only once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const limited = new ReviewWatcher({ store, storage, stableMs: STABLE_MS, maxCountPerTask: 2 })
    await fs.mkdir(reviewDir, { recursive: true })
    for (const name of ['a', 'b', 'c', 'd']) await fs.writeFile(path.join(reviewDir, `${name}.png`), png(name))
    limited.watch(taskId, undefined, workdir)
    await until(() => vi.getTimerCount() >= 4, 'timers armed')
    await drain(limited)
    limited.dispose()

    expect(store.media.list({ taskId })).toHaveLength(2)
    expect(warn.mock.calls.filter((call) => String(call[0]).includes('limit'))).toHaveLength(1)
    warn.mockRestore()
  })

  it('stops importing once the per-task total size limit is reached', async () => {
    const limited = new ReviewWatcher({ store, storage, stableMs: STABLE_MS, maxTotalBytesPerTask: 30 })
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'a.png'), png('x'.repeat(10))) // 18 bytes
    await fs.writeFile(path.join(reviewDir, 'b.png'), png('y'.repeat(10)))
    limited.watch(taskId, undefined, workdir)
    await until(() => vi.getTimerCount() >= 2, 'timers armed')
    await drain(limited)
    limited.dispose()

    expect(store.media.list({ taskId })).toHaveLength(1)
  })

  it('leaves no watcher or timer when unwatch is called right after watch', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'a.png'), png('a'))
    const watchSpy = vi.spyOn(fsSync, 'watch')
    watcher.watch(taskId, undefined, workdir)
    watcher.unwatch(taskId)
    await watcher.whenIdle()
    await settle()

    expect(watchSpy).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    expect(imported).toHaveLength(0)
    watchSpy.mockRestore()
  })

  it('ignores files whose content does not match their extension', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'html.png'), '<html><script>alert(1)</script></html>')
    await fs.writeFile(path.join(reviewDir, 'wrong.jpg'), png('actually png'))
    await fs.writeFile(path.join(reviewDir, 'noheader.mp4'), 'x')
    watcher.watch(taskId, undefined, workdir)
    await until(() => vi.getTimerCount() >= 3, 'timers armed')
    await settle()

    // fs.watch の遅れたイベントでタイマーが張り直されることがあるため、取り込まれないことだけを確認する
    expect(imported).toHaveLength(0)
    expect(store.media.list({ taskId })).toHaveLength(0)
  })

  it('resolveMediaFile reports the content type of the actual bytes, not the extension', async () => {
    const media = await storage.save({ taskId, source: 'capture', extension: '.png', content: png('real') })
    expect(storage.resolveMediaFile(media.id)?.contentType).toBe('image/png')

    await fs.writeFile(media.path, '<html>not an image</html>')
    expect(storage.resolveMediaFile(media.id)).toBeUndefined()

    await fs.writeFile(media.path, jpeg('now jpeg'))
    expect(storage.resolveMediaFile(media.id)).toBeUndefined() // .png なのに JPEG の中身は拒否
  })
})
