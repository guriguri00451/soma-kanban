import { execFileSync } from 'node:child_process'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CreateAnnotationRequest } from '@soma-kanban/shared'
import { openStore, type Store } from '../store/index.js'
import { AnnotationImageStore } from './annotation-images.js'
import { FeedbackError, FeedbackService, sanitizeComment, type TaskMovedEvent } from './feedback.js'

const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('rest-of-png')])

let root: string
let workdir: string
let store: Store
let write: ReturnType<typeof vi.fn<(sessionId: string, data: string) => void>>
let service: FeedbackService
let images: AnnotationImageStore
/** アップロード済みの合成画像。送信に成功すると消えるので、テストごとに作る */
let imageId: string
let presetId: string
let projectId: string
let taskId: string
let mediaId: string
let moves: TaskMovedEvent[]

/** started_at が重ならないよう、セッションごとに時計を 1 秒進める（Date だけをフェイクにする） */
function addSession(status: 'running' | 'waiting' | 'exited') {
  vi.setSystemTime(Date.now() + 1000)
  const session = store.sessions.create({ taskId, presetId })
  store.sessions.updateStatus(session.id, status, status === 'exited' ? { exitCode: 0 } : {})
  return session
}

const request = (overrides: Partial<CreateAnnotationRequest> = {}): CreateAnnotationRequest => ({
  mediaId, renderedImageId: imageId, strokes: [], comment: 'ここが違う', ...overrides,
})

const feedbackFiles = async () => fs.readdir(path.join(workdir, '.soma', 'feedback')).catch(() => [] as string[])

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'soma-feedback-'))
  workdir = path.join(root, 'project')
  await fs.mkdir(workdir)
  execFileSync('git', ['init', '-q'], { cwd: workdir })
  store = openStore({ home: path.join(root, 'home') })
  projectId = store.projects.create({ name: 'p', path: workdir, source: 'manual' }).id
  taskId = store.tasks.create({ projectId, title: 't' }).id
  presetId = store.presets.create({ name: 'x', command: 'x', args: [], env: {} }).id
  mediaId = store.media.create({ taskId, kind: 'image', source: 'capture', path: path.join(root, 'm.png') }).id
  images = new AnnotationImageStore(store)
  imageId = await images.save(PNG_BYTES)
  write = vi.fn()
  const unexpectedLaunch = () => { throw new Error('launch must not be used in this test') }
  service = new FeedbackService({
    store,
    images,
    sessions: { write, start: unexpectedLaunch, stop: unexpectedLaunch, subscribe: unexpectedLaunch },
  })
  moves = []
  service.onTaskMoved((event) => moves.push(event))
})

afterEach(async () => {
  vi.useRealTimers()
  store.close()
  await fs.rm(root, { recursive: true, force: true })
})

describe('FeedbackService.send', () => {
  it('writes the png to .soma/feedback/<annotationId>.png and excludes .soma from git', async () => {
    const session = addSession('running')
    const { annotation } = await service.send(request())

    const written = await fs.readFile(annotation.renderedPath)
    expect(written.equals(PNG_BYTES)).toBe(true)
    expect(annotation.renderedPath).toBe(path.join(await fs.realpath(workdir), '.soma', 'feedback', path.basename(annotation.renderedPath)))
    expect(path.basename(annotation.renderedPath)).toMatch(/^[0-9a-f-]{36}\.png$/)
    expect(store.annotations.get(annotation.id)?.renderedPath).toBe(annotation.renderedPath)
    expect(execFileSync('git', ['check-ignore', '.soma/feedback/x.png'], { cwd: workdir }).toString()).toContain('.soma')
    expect(write).toHaveBeenCalledWith(session.id, expect.any(String))
  })

  it('uses the task worktree instead of the project path when one is set', async () => {
    const worktree = path.join(root, 'wt')
    await fs.mkdir(worktree)
    store.tasks.update(taskId, { worktreePath: worktree })
    addSession('running')
    const { annotation } = await service.send(request())

    expect(annotation.renderedPath.startsWith(path.join(await fs.realpath(worktree), '.soma', 'feedback') + path.sep)).toBe(true)
  })

  it.each([
    ['an id that is not a uuid', 'not-a-uuid'],
    ['a path traversal attempt', '../../etc/passwd'],
    ['an empty id', ''],
    ['a well-formed id that was never uploaded', '00000000-0000-4000-8000-000000000000'],
  ])('rejects %s with bad_request and writes nothing', async (_label, renderedImageId) => {
    addSession('running')
    await expect(service.send(request({ renderedImageId }))).rejects.toMatchObject({ code: 'bad_request' })

    expect(await feedbackFiles()).toEqual([])
    expect(write).not.toHaveBeenCalled()
  })

  it('removes the uploaded image once the feedback is delivered', async () => {
    addSession('running')
    await service.send(request())

    expect(fsSync.existsSync(images.pathOf(imageId)!)).toBe(false)
  })

  it('keeps the uploaded image when delivery fails so the user can send again', async () => {
    await expect(service.send(request())).rejects.toMatchObject({ code: 'session_not_running' })

    expect(fsSync.existsSync(images.pathOf(imageId)!)).toBe(true)
  })

  it('writes an image larger than the old 20MB limit', async () => {
    addSession('running')
    const big = Buffer.concat([PNG_BYTES.subarray(0, 8), Buffer.alloc(21 * 1024 * 1024)])
    const bigId = await images.save(big)
    const { annotation } = await service.send(request({ renderedImageId: bigId }))

    expect((await fs.stat(annotation.renderedPath)).size).toBe(big.length)
  })

  it('rejects an invalid frameMs with bad_request', async () => {
    addSession('running')
    await expect(service.send(request({ frameMs: -1 }))).rejects.toMatchObject({ code: 'bad_request' })
  })

  it('throws not_found for an unknown media id', async () => {
    await expect(service.send(request({ mediaId: '00000000-0000-4000-8000-000000000000' })))
      .rejects.toMatchObject({ code: 'not_found' })
  })

  it('throws session_not_running and writes no image or annotation when the task never had a session', async () => {
    const error = await service.send(request()).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(FeedbackError)
    expect(error).toMatchObject({ code: 'session_not_running' })
    expect(await feedbackFiles()).toEqual([])
    expect(write).not.toHaveBeenCalled()
    expect(store.tasks.get(taskId)?.column).toBe('todo')
  })

  it('sends to the newest running or waiting session', async () => {
    addSession('running')
    const newest = addSession('waiting')
    addSession('exited')
    await service.send(request())

    expect(write).toHaveBeenCalledTimes(1)
    expect(write.mock.calls[0]![0]).toBe(newest.id)
  })

  it('marks the annotation as sent, moves the card to the end of in_progress and notifies', async () => {
    const other = store.tasks.create({ projectId, title: 'other' })
    store.tasks.move(other.id, 'in_progress', 0, { manual: true })
    store.tasks.move(taskId, 'review', 0, { manual: true })
    addSession('running')
    const result = await service.send(request())

    expect(store.annotations.get(result.annotation.id)?.sentAt).toBeDefined()
    expect(result.annotation.sentAt).toBeDefined()
    expect(store.tasks.get(taskId)).toMatchObject({ column: 'in_progress', order: 1, manualOverride: false })
    expect(result.taskMoved).toEqual({ taskId, column: 'in_progress', order: 1 })
    expect(moves).toEqual([{ taskId, column: 'in_progress', order: 1 }])
  })

  it('does not move or notify when the task is already in_progress', async () => {
    store.tasks.move(taskId, 'in_progress', 0, { manual: true })
    addSession('running')
    const result = await service.send(request())

    expect(result.taskMoved).toBeUndefined()
    expect(moves).toEqual([])
    expect(store.tasks.get(taskId)?.manualOverride).toBe(true)
  })

  it('refuses a .soma symlink pointing outside and creates nothing outside', async () => {
    const outside = path.join(root, 'outside')
    await fs.mkdir(outside)
    await fs.symlink(outside, path.join(workdir, '.soma'))
    addSession('running')

    await expect(service.send(request())).rejects.toMatchObject({ code: 'bad_request' })
    expect(await fs.readdir(outside)).toEqual([])
    expect(write).not.toHaveBeenCalled()
  })

  it('refuses a .soma/feedback symlink pointing outside and writes nothing outside', async () => {
    const outside = path.join(root, 'outside')
    await fs.mkdir(outside)
    await fs.mkdir(path.join(workdir, '.soma'))
    await fs.symlink(outside, path.join(workdir, '.soma', 'feedback'))
    addSession('running')

    await expect(service.send(request())).rejects.toMatchObject({ code: 'bad_request' })
    expect(await fs.readdir(outside)).toEqual([])
    expect(write).not.toHaveBeenCalled()
  })

  it('wraps an unexpected fs error from preparing the directory without leaking the path', async () => {
    addSession('running')
    const failure = Object.assign(new Error(`EINVAL: invalid argument, realpath '${workdir}'`), { code: 'EINVAL' })
    const spy = vi.spyOn(fs, 'realpath').mockRejectedValue(failure)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const error = await service.send(request()).catch((e: unknown) => e)
    spy.mockRestore()

    expect(error).toBeInstanceOf(FeedbackError)
    expect((error as Error).message).not.toContain(workdir)
    expect(write).not.toHaveBeenCalled()
  })

  it('wraps a non-ELOOP open error (ENOTDIR) in a fixed message without the absolute path', async () => {
    addSession('running')
    const failure = Object.assign(new Error(`ENOTDIR: not a directory, open '${workdir}/.soma/feedback/x.png'`), { code: 'ENOTDIR' })
    const spy = vi.spyOn(fs, 'open').mockRejectedValue(failure)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const error = await service.send(request()).catch((e: unknown) => e)
    spy.mockRestore()

    expect(error).toBeInstanceOf(FeedbackError)
    expect((error as Error).message).not.toContain(workdir)
    expect(write).not.toHaveBeenCalled()
  })

  it('removes the partial png and throws a fixed message when writing fails', async () => {
    addSession('running')
    const realOpen = fs.open.bind(fs)
    const spy = vi.spyOn(fs, 'open').mockImplementation(async (...args: Parameters<typeof fs.open>) => {
      const handle = await realOpen(...args)
      handle.writeFile = async () => {
        await handle.write('partial')
        throw Object.assign(new Error(`ENOSPC: no space left on device, write '${workdir}'`), { code: 'ENOSPC' })
      }
      return handle
    })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const error = await service.send(request()).catch((e: unknown) => e)
    spy.mockRestore()

    expect(error).toBeInstanceOf(FeedbackError)
    expect((error as Error).message).not.toContain(workdir)
    expect(await feedbackFiles()).toEqual([])
  })

  it('never leaves a png outside the worktree while .soma is swapped between a real directory and a symlink', async () => {
    const SWAP_DURATION_MS = 1500
    const outside = path.join(root, 'outside')
    await fs.mkdir(path.join(outside, 'feedback'), { recursive: true })
    addSession('running')
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const soma = path.join(workdir, '.soma')
    const aside = path.join(workdir, '.soma-real')
    await service.send(request()) // .soma/feedback を先に作っておく
    let isSwapping = true
    const swapper = (async () => {
      while (isSwapping) {
        // send() が不在の .soma を作り直すことがあるため、各段の失敗は無視して次の周回で整える
        if (await fs.rename(soma, aside).then(() => false, () => true)) { await fs.rm(aside, { recursive: true, force: true }); continue }
        await fs.symlink(outside, soma).catch(() => undefined)
        await new Promise((resolve) => setImmediate(resolve))
        await fs.rm(soma, { recursive: true, force: true })
        await fs.rename(aside, soma).catch(() => fs.rm(aside, { recursive: true, force: true }))
        await new Promise((resolve) => setImmediate(resolve))
      }
    })()
    try {
      // vi.setSystemTime で Date が止まっているため、経過は実時間（performance.now）で測る
      const start = performance.now()
      while (performance.now() - start < SWAP_DURATION_MS) await service.send(request()).catch(() => undefined)
    } finally {
      isSwapping = false
      await swapper
    }

    expect(await fs.readdir(path.join(outside, 'feedback'))).toEqual([])
  })

  it('removes the png and creates no annotation when writing to the session fails', async () => {
    write.mockImplementation(() => { throw new Error('pty closed at /secret/path') })
    addSession('running')
    const error = await service.send(request()).catch((e: unknown) => e)

    expect(error).toMatchObject({ code: 'session_not_running' })
    expect((error as Error).message).not.toContain('/secret/path')
    expect(await feedbackFiles()).toEqual([])
    expect(store.annotations.get('x')).toBeUndefined()
    expect(store.tasks.get(taskId)?.column).toBe('todo')
  })

  it('writes the png before sending, and records the annotation only after the send succeeded', async () => {
    addSession('running')
    let filesAtSend: string[] = []
    let annotationExistedAtSend = true
    write.mockImplementation(() => {
      filesAtSend = fsSync.readdirSync(path.join(workdir, '.soma', 'feedback'))
      annotationExistedAtSend = store.annotations.get(filesAtSend[0]!.replace('.png', '')) !== undefined
    })
    const { annotation } = await service.send(request())

    expect(filesAtSend).toEqual([path.basename(annotation.renderedPath)])
    expect(annotationExistedAtSend).toBe(false)
  })
})

describe('text sent to the terminal', () => {
  const sentText = async (overrides: Partial<CreateAnnotationRequest> = {}, kind: 'image' | 'video' = 'image') => {
    if (kind === 'video') mediaId = store.media.create({ taskId, kind: 'video', source: 'capture', path: path.join(root, 'v.webm') }).id
    addSession('running')
    const { annotation } = await service.send(request(overrides))
    return { text: write.mock.calls[0]![1], annotation }
  }

  it('has the expected shape with exactly one trailing carriage return', async () => {
    const { text, annotation } = await sentText({ comment: 'ボタンがずれている' })

    expect(text).toBe(`レビュー指摘: ボタンがずれている。画像: .soma/feedback/${path.basename(annotation.renderedPath)} を確認して修正して\r`)
  })

  it('strips ESC, CR, LF, NUL, BEL and C1 controls so the user cannot inject terminal input', async () => {
    const hostile = 'a\x1b[31mred\x1b]0;title\x07\r\nrm -rf /\r\x00b\x9bc\x7fd\te'
    const { text } = await sentText({ comment: hostile })

    // eslint-disable-next-line no-control-regex
    const controls = /[\u0000-\u001f\u007f-\u009f]/g
    expect(text.slice(0, -1).match(controls)).toBeNull()
    expect(text.endsWith('\r')).toBe(true)
    expect(text.split('\r')).toHaveLength(2)
    expect(text).toContain('a[31mred]0;title rm -rf / bcde')
  })

  it('removes bidi controls, zero-width characters and BOM (Unicode Cf)', async () => {
    const hostile = 'a\u202Eevil\u202C\u2066x\u2069\u200Bb\u200D\uFEFFc'
    const { text } = await sentText({ comment: hostile })

    expect(text).toContain('レビュー指摘: aevilxbc。')
    expect(/[\p{Cf}]/u.test(text)).toBe(false)
  })

  it('turns line breaks into single spaces and trims the ends', async () => {
    expect(sanitizeComment('  one\ntwo\r\nthree\rfour  ')).toBe('one two three four')
  })

  it('truncates a long comment to 2000 characters', async () => {
    const { text } = await sentText({ comment: 'あ'.repeat(5000) })

    expect(text).toContain(`${'あ'.repeat(2000)}。`)
    expect(text).not.toContain('あ'.repeat(2001))
  })

  it('does not split a surrogate pair when truncating', () => {
    const result = sanitizeComment('😀'.repeat(2500))

    expect(Array.from(result)).toHaveLength(2000)
  })

  it.each([[''], ['   '], ['\x1b\x07\r\n']])('uses a placeholder for an empty comment (%j)', async (comment) => {
    const { text } = await sentText({ comment })

    expect(text).toContain('レビュー指摘: (コメントなし)。')
  })

  it('appends the video position with one decimal for a video frame', async () => {
    const { text } = await sentText({ frameMs: 2345 }, 'video')

    expect(text).toMatch(/修正して（動画の 2\.3 秒付近）\r$/)
  })

  it('omits the video position for a video without frameMs and for images', async () => {
    const video = await sentText({}, 'video')
    expect(video.text).not.toContain('動画の')
  })

  it('omits the video position for an image even when frameMs is given', async () => {
    const { text } = await sentText({ frameMs: 1000 })

    expect(text).not.toContain('動画の')
  })
})

describe('FeedbackService.sendText', () => {
  it('sends the instruction with exactly one trailing carriage return and records it', async () => {
    const session = addSession('running')
    const { instruction } = await service.sendText(taskId, 'ボタンを大きく')

    expect(write.mock.calls).toEqual([[session.id, 'レビュー指摘: ボタンを大きく\r']])
    expect(store.annotations.listSentByTask(taskId)).toEqual([instruction])
    expect(instruction).not.toHaveProperty('mediaId')
  })

  it('works for a task without any media and moves the card to in_progress', async () => {
    const bare = store.tasks.create({ projectId, title: 'no media' }).id
    taskId = bare
    store.tasks.move(bare, 'review', 0, { manual: true })
    addSession('running')
    await service.sendText(bare, '直して')

    expect(store.tasks.get(bare)?.column).toBe('in_progress')
    expect(moves).toHaveLength(1)
  })

  it('strips control and format characters like the image feedback does', async () => {
    addSession('running')
    await service.sendText(taskId, 'a\x1b[31m\r\nrm -rf /\r\x00b\x9bc\x7fd\te\u202E\u200B\uFEFF\u2028f')

    expect(write.mock.calls[0]![1]).toBe('レビュー指摘: a[31m rm -rf / bcde f\r')
  })

  it('truncates to 2000 characters without splitting a surrogate pair', async () => {
    addSession('running')
    await service.sendText(taskId, '😀'.repeat(2500))

    expect(write.mock.calls[0]![1]).toBe(`レビュー指摘: ${'😀'.repeat(2000)}\r`)
  })

  it.each([[''], ['   '], ['\u3000\n'], ['\x1b\x07\r\n'], ['\u200B\uFEFF']])('rejects a blank instruction (%j) without sending or recording', async (comment) => {
    addSession('running')
    await expect(service.sendText(taskId, comment)).rejects.toMatchObject({ code: 'bad_request' })

    expect(write).not.toHaveBeenCalled()
    expect(store.annotations.listSentByTask(taskId)).toEqual([])
  })

  it('throws not_found for an unknown task', async () => {
    await expect(service.sendText('nope', 'x')).rejects.toMatchObject({ code: 'not_found' })
  })

  it('records nothing and leaves the card when writing to the session fails', async () => {
    write.mockImplementation(() => { throw new Error('pty closed at /secret/path') })
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    addSession('running')
    const error = await service.sendText(taskId, 'x').catch((e: unknown) => e)

    expect(error).toMatchObject({ code: 'session_not_running', message: 'セッションへ送信できませんでした' })
    expect(store.annotations.listSentByTask(taskId)).toEqual([])
    expect(store.tasks.get(taskId)?.column).toBe('todo')
  })
})
