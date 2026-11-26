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
const REAL_EVENT_TIMEOUT_MS = 20_000
const REAL_EVENT_TEST_TIMEOUT_MS = 30_000
const MAX_DRAIN_ROUNDS = 20
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
/** マジックナンバー付きの最小の中身。body を変えると別の内容（別ハッシュ）になる */
const png = (body = '') => Buffer.concat([PNG_SIGNATURE, Buffer.from(body)])
const jpeg = (body = '') => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(body)])
const mp4 = (body = '') => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.from(body)])
const webm = (body = '') => Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from(body)])

/** 手動で進めるタイマー。時間ではなく「いま保留中のものを発火する」操作だけを持つ */
class ManualTimers {
  private nextId = 1
  private readonly pending = new Map<number, () => void>()
  readonly set = ((callback: () => void) => {
    const id = this.nextId++
    this.pending.set(id, callback)
    return id
  }) as unknown as typeof setTimeout
  readonly clear = ((id: number | undefined) => { if (id !== undefined) this.pending.delete(id) }) as unknown as typeof clearTimeout

  get size(): number { return this.pending.size }

  /** 保留中のタイマーを一度だけ発火する。発火中に新しく張られたものは次の fire まで残る */
  fire(): void {
    const callbacks = [...this.pending.values()]
    this.pending.clear()
    for (const callback of callbacks) callback()
  }
}

/** fs.watch の代わり。イベントは来ず、走査は rescan() で明示的に行う */
function fakeWatchFs(calls: string[]): typeof fsSync.watch {
  return ((dir: string) => {
    calls.push(dir)
    return { close: () => undefined, on: () => undefined } as unknown as fsSync.FSWatcher
  }) as unknown as typeof fsSync.watch
}

let root: string
let store: Store
let storage: MediaStorage
let timers: ManualTimers
let watchCalls: string[]
let watcher: ReviewWatcher
let workdir: string
let reviewDir: string
let taskId: string
let imported: Media[]

const makeWatcher = (extra: Partial<ConstructorParameters<typeof ReviewWatcher>[0]> = {}) =>
  new ReviewWatcher({
    store, storage, stableMs: STABLE_MS, timers: { set: timers.set, clear: timers.clear }, watchFs: fakeWatchFs(watchCalls), rescanIntervalMs: 0, ...extra,
  })

/** タイマーを 1 回発火して、始まった処理がすべて終わるまで待つ */
async function step(target: ReviewWatcher = watcher): Promise<void> {
  timers.fire()
  await target.whenIdle()
}

/** 変化を検知させる（rescan）。fs.watch の遅れたイベントに頼らない */
async function scan(target: ReviewWatcher = watcher): Promise<void> {
  await target.rescan(taskId)
  await target.whenIdle()
}

/** 保留中のタイマーがなくなるまで進める（書き込み中の再設定を含めて、最終的な状態にする） */
async function drain(target: ReviewWatcher = watcher): Promise<void> {
  for (let round = 0; round < MAX_DRAIN_ROUNDS && timers.size > 0; round++) await step(target)
  expect(timers.size).toBe(0)
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(entries.map((entry) =>
    entry.isDirectory() ? listFiles(path.join(dir, entry.name)) : Promise.resolve([path.join(dir, entry.name)])))
  return nested.flat()
}

/** 何も取り込まれていないことを、Store と media ディレクトリの両方で確認する */
async function expectNothingImported(): Promise<void> {
  await watcher.whenIdle()
  await drain()
  expect(imported).toHaveLength(0)
  expect(store.media.list({ taskId })).toHaveLength(0)
  expect(await listFiles(path.join(store.home, 'media'))).toEqual([])
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'soma-review-'))
  store = openStore({ home: path.join(root, 'home') })
  storage = new MediaStorage(store)
  timers = new ManualTimers()
  watchCalls = []
  workdir = path.join(root, 'project')
  await fs.mkdir(workdir)
  reviewDir = path.join(workdir, '.soma', 'review')
  const project = store.projects.create({ name: 'p', path: workdir, source: 'manual' })
  taskId = store.tasks.create({ projectId: project.id, title: 't' }).id
  watcher = makeWatcher({ maxBytes: 1024 })
  imported = []
  watcher.onMedia((media) => imported.push(media))
})

afterEach(async () => {
  watcher.dispose()
  await watcher.whenIdle()
  store.close()
  await fs.rm(root, { recursive: true, force: true })
})

describe('ReviewWatcher', () => {
  it('imports a png placed in the directory after it stays stable', async () => {
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await fs.writeFile(path.join(reviewDir, 'shot.png'), png('png-bytes'))
    await scan()
    await step()

    expect(imported).toHaveLength(1)
    expect(imported[0]).toMatchObject({ taskId, kind: 'image', source: 'agent' })
    expect((await fs.readFile(imported[0]!.path)).equals(png('png-bytes'))).toBe(true)
    expect(imported[0]!.path.startsWith(path.join(store.home, 'media', taskId) + path.sep)).toBe(true)
    // 元のファイルは消さない
    expect((await fs.readFile(path.join(reviewDir, 'shot.png'))).equals(png('png-bytes'))).toBe(true)
  })

  it('does not import while the file is still changing, then imports once stable', async () => {
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    const file = path.join(reviewDir, 'big.webm')
    await fs.writeFile(file, webm('aaa'))
    await scan()
    await fs.appendFile(file, 'bbb') // タイマーが発火するまでの間に書き込みが続く

    await step()
    expect(imported).toHaveLength(0)
    expect(timers.size).toBe(1) // まだ書き込み中として、待ち直している

    await step()
    expect(imported).toHaveLength(1)
    expect((await fs.readFile(imported[0]!.path)).equals(webm('aaabbb'))).toBe(true)
  })

  it('ignores unsupported extensions and nested directories', async () => {
    await fs.mkdir(path.join(reviewDir, 'sub.png'), { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'notes.txt'), 'x')
    await fs.writeFile(path.join(reviewDir, 'run.sh'), 'x')
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()

    expect(timers.size).toBe(0)
    await expectNothingImported()
  })

  it('imports files that already existed when watching started', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'old.jpg'), jpeg('one'))
    await fs.writeFile(path.join(reviewDir, 'old.mp4'), mp4('two'))
    const preset = store.presets.create({ name: 'x', command: 'x', args: [], env: {} })
    const session = store.sessions.create({ taskId, presetId: preset.id })
    watcher.watch(taskId, session.id, workdir)
    await watcher.whenIdle()
    expect(timers.size).toBe(2)
    await step()

    expect(imported.map((m) => m.kind).sort()).toEqual(['image', 'video'])
    expect(imported.every((m) => m.sessionId === session.id)).toBe(true)
  })

  it('does not import the same unchanged file twice, even after rewatching', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'a.png'), png('same'))
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await step()
    expect(imported).toHaveLength(1)

    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await drain()

    expect(imported).toHaveLength(1)
    expect(store.media.list({ taskId })).toHaveLength(1)
  })

  it('does not import files larger than maxBytes', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'huge.png'), png(' '.repeat(2048)))
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()

    await expectNothingImported()
  })

  it('rejects a symlink pointing outside the review directory', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    const secret = path.join(root, 'secret.png')
    await fs.writeFile(secret, png('secret'))
    await fs.symlink(secret, path.join(reviewDir, 'shot.png'))
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()

    await expectNothingImported()
  })

  it('rejects a symlink pointing inside the review directory', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'real.txt'), 'x')
    await fs.symlink(path.join(reviewDir, 'real.txt'), path.join(reviewDir, 'link.png'))
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()

    await expectNothingImported()
  })

  it('rejects a file swapped for a symlink after it was observed', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    const secret = path.join(root, 'secret.png')
    await fs.writeFile(secret, png('secret'))
    const file = path.join(reviewDir, 'swap.png')
    await fs.writeFile(file, png('secret'))
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    expect(timers.size).toBe(1)
    await fs.rm(file)
    await fs.symlink(secret, file)

    await expectNothingImported()
  })

  it('does not import after unwatch', async () => {
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await fs.writeFile(path.join(reviewDir, 'late.png'), png('x'))
    await scan()
    expect(timers.size).toBe(1)
    watcher.unwatch(taskId)

    expect(timers.size).toBe(0)
    await expectNothingImported()
  })

  it('does not import after dispose', async () => {
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await fs.writeFile(path.join(reviewDir, 'late.png'), png('x'))
    await scan()
    watcher.dispose()

    expect(timers.size).toBe(0)
    await expectNothingImported()
  })

  it('keeps working when the review directory disappears', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'gone.png'), png('x'))
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await fs.rm(reviewDir, { recursive: true })

    await expectNothingImported()
    expect(warn.mock.calls.flat().join(' ')).not.toContain('gone.png')
    warn.mockRestore()
  })
})

describe('ReviewWatcher with the real fs.watch', () => {
  it('imports a file placed after watching started, once it is stable', async () => {
    const real = new ReviewWatcher({ store, storage, stableMs: 20, rescanIntervalMs: 100 })
    // イベントを待つ。タイムアウトは失敗時の打ち切りだけで、成功までの待ちには使わない
    const arrived = new Promise<Media>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('media was not imported')), REAL_EVENT_TIMEOUT_MS)
      real.onMedia((media) => { clearTimeout(timer); resolve(media) })
    })
    real.watch(taskId, undefined, workdir)
    await real.whenIdle()
    await fs.writeFile(path.join(reviewDir, 'live.png'), png('live'))

    const media = await arrived
    real.dispose()

    expect((await fs.readFile(media.path)).equals(png('live'))).toBe(true)
  }, REAL_EVENT_TEST_TIMEOUT_MS)
})

describe('ReviewWatcher periodic rescan', () => {
  it('forgets handled files that were removed, so a file put back in the same state is imported again', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    const file = path.join(reviewDir, 'shot.png')
    const fixedTime = new Date('2026-01-01T00:00:00Z')
    await fs.writeFile(file, png('aaaa'))
    await fs.utimes(file, fixedTime, fixedTime)
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await drain()
    expect(imported).toHaveLength(1)

    await fs.rm(file)
    await scan()
    await fs.writeFile(file, png('bbbb')) // 同じサイズ・同じ mtime で中身だけ違う
    await fs.utimes(file, fixedTime, fixedTime)
    await scan()
    await drain()

    expect(imported).toHaveLength(2)
  })

  it('does not start a new rescan while the previous one is still running', async () => {
    const SETTLE_WAIT_MS = 100
    await fs.mkdir(reviewDir, { recursive: true })
    const original = fs.readdir.bind(fs)
    let calls = 0
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const spy = vi.spyOn(fs, 'readdir').mockImplementation((async (...args: Parameters<typeof fs.readdir>) => {
      calls++
      if (calls === 2) await gate // 1 回目は watch 開始時の初回走査。2 回目が最初の定期走査
      return original(...args)
    }) as typeof fs.readdir)
    const periodic = makeWatcher({ rescanIntervalMs: 5 })
    try {
      periodic.watch(taskId, undefined, workdir)
      await new Promise((resolve) => setTimeout(resolve, SETTLE_WAIT_MS))
      const callsWhileBlocked = calls
      release()
      await periodic.whenIdle()

      expect(callsWhileBlocked).toBe(2)
    } finally {
      periodic.dispose()
      release()
      spy.mockRestore()
    }
  })
})

describe('ReviewWatcher security', () => {
  const outsideDir = () => path.join(root, 'outside')

  it('never copies an outside file while .soma is swapped between a real directory and a symlink', async () => {
    const FILE_COUNT = 600
    const outsideReview = path.join(outsideDir(), 'review')
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.mkdir(outsideReview, { recursive: true })
    for (let index = 0; index < FILE_COUNT; index++) {
      const name = `shot-${index}.png`
      await fs.writeFile(path.join(reviewDir, name), png(`inside-${index}`))
      await fs.writeFile(path.join(outsideReview, name), png(`OUTSIDE-SECRET-${index}`))
    }
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()

    // .soma を「実ディレクトリ」と「外への symlink」に入れ替え続ける。取り込みがパスを解決し直す実装だと、外のファイルが読まれる
    const soma = path.join(workdir, '.soma')
    const aside = path.join(workdir, '.soma-real')
    let isSwapping = true
    const swapper = (async () => {
      while (isSwapping) {
        await fs.rename(soma, aside)
        await fs.symlink(path.join(root, 'outside'), soma)
        // 外を指している時間を少し持たせて、取り込み側の open がこの間に当たるようにする
        await new Promise((resolve) => setImmediate(resolve))
        await fs.rm(soma)
        await fs.rename(aside, soma)
        await new Promise((resolve) => setImmediate(resolve))
      }
    })()
    try {
      for (let round = 0; round < MAX_DRAIN_ROUNDS * 3 && timers.size + (round === 0 ? 1 : 0) > 0; round++) {
        await scan()
        await step()
      }
    } finally {
      isSwapping = false
      await swapper
    }

    const copies = await Promise.all(store.media.list({ taskId }).map((media) => fs.readFile(media.path)))
    expect(copies.some((content) => content.includes('OUTSIDE-SECRET'))).toBe(false)
  })

  it('does not watch or import through a .soma symlink pointing outside', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await fs.mkdir(path.join(outsideDir(), 'review'), { recursive: true })
    await fs.writeFile(path.join(outsideDir(), 'review', 'leak.png'), png('leak'))
    await fs.symlink(outsideDir(), path.join(workdir, '.soma'))
    watcher.watch(taskId, undefined, workdir)

    await expectNothingImported()
    expect(watchCalls).toEqual([])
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
    expect(watchCalls).toEqual([])
  })

  it('does not create review/ outside when .soma is a symlink', async () => {
    await fs.mkdir(outsideDir())
    await fs.symlink(outsideDir(), path.join(workdir, '.soma'))
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()

    expect(await fs.readdir(outsideDir())).toEqual([])
  })

  it('rejects a .soma/review symlink that points to a sibling directory with a similar name', async () => {
    // review-evil は review と接頭辞が一致するため、startsWith だけの比較だと配下に見えてしまう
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
      const secretBytes = png('secret-key-material')
      await fs.writeFile(secret, secretBytes)
      await fs.link(secret, path.join(reviewDir, 'leak.png'))
      watcher.watch(taskId, undefined, workdir)
      await watcher.whenIdle()
      expect(timers.size).toBe(1) // 検知はされている。拒否されるのは取り込みの段階

      await expectNothingImported()
      for (const file of await listFiles(store.home)) {
        if (file.endsWith('.sqlite') || file.includes('.db')) continue
        expect((await fs.readFile(file)).includes(Buffer.from('secret-key-material'))).toBe(false)
      }
    } finally {
      await fs.rm(secretDir, { recursive: true, force: true })
    }
  })

  it('imports a file once even when it is touched repeatedly', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    const file = path.join(reviewDir, 'a.png')
    await fs.writeFile(file, png('same'))
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await step()
    for (let round = 1; round <= 5; round++) {
      const time = new Date(Date.now() + round * 10_000)
      await fs.utimes(file, time, time)
      await scan()
      await drain()
    }

    expect(store.media.list({ taskId })).toHaveLength(1)
    expect(imported).toHaveLength(1)
  })

  it('imports identical content under a different name only once', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'one.png'), png('dup'))
    await fs.writeFile(path.join(reviewDir, 'two.png'), png('dup'))
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await drain()

    expect(store.media.list({ taskId })).toHaveLength(1)
    expect(await listFiles(path.join(store.home, 'media'))).toHaveLength(1)
  })

  it('does not import again after a restart when the task already has the same content', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'one.png'), png('persist'))
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    await drain()
    watcher.dispose()

    const restarted = makeWatcher()
    restarted.watch(taskId, undefined, workdir)
    await restarted.whenIdle()
    await drain(restarted)
    restarted.dispose()

    expect(store.media.list({ taskId })).toHaveLength(1)
  })

  it('stops importing once the per-task count limit is reached and warns only once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const limited = makeWatcher({ maxCountPerTask: 2 })
    await fs.mkdir(reviewDir, { recursive: true })
    for (const name of ['a', 'b', 'c', 'd']) await fs.writeFile(path.join(reviewDir, `${name}.png`), png(name))
    limited.watch(taskId, undefined, workdir)
    await limited.whenIdle()
    await drain(limited)
    limited.dispose()

    expect(store.media.list({ taskId })).toHaveLength(2)
    expect(warn.mock.calls.filter((call) => String(call[0]).includes('limit'))).toHaveLength(1)
    warn.mockRestore()
  })

  it('stops importing once the per-task total size limit is reached', async () => {
    const limited = makeWatcher({ maxTotalBytesPerTask: 30 })
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'a.png'), png('x'.repeat(10))) // 18 bytes
    await fs.writeFile(path.join(reviewDir, 'b.png'), png('y'.repeat(10)))
    limited.watch(taskId, undefined, workdir)
    await limited.whenIdle()
    await drain(limited)
    limited.dispose()

    expect(store.media.list({ taskId })).toHaveLength(1)
  })

  it('leaves no watcher or timer when unwatch is called right after watch', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'a.png'), png('a'))
    watcher.watch(taskId, undefined, workdir)
    watcher.unwatch(taskId)
    await watcher.whenIdle()

    expect(watchCalls).toEqual([])
    expect(timers.size).toBe(0)
    await expectNothingImported()
  })

  it('ignores files whose content does not match their extension', async () => {
    await fs.mkdir(reviewDir, { recursive: true })
    await fs.writeFile(path.join(reviewDir, 'html.png'), '<html><script>alert(1)</script></html>')
    await fs.writeFile(path.join(reviewDir, 'wrong.jpg'), png('actually png'))
    await fs.writeFile(path.join(reviewDir, 'noheader.mp4'), 'x')
    watcher.watch(taskId, undefined, workdir)
    await watcher.whenIdle()
    expect(timers.size).toBe(3)

    await expectNothingImported()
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
