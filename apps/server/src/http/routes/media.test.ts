import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { API_PATHS, type Media, type ServerMessage, type Session } from '@soma-kanban/shared'
import { LONG_RUNNING_SCRIPT, createHarness, initRepo, nodePreset, useIsolatedGit, git, type Harness } from './test-harness.js'

beforeAll(useIsolatedGit)

// 1x1 の PNG
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64')
const HEADERS = { 'x-content-type-options': 'nosniff', 'content-security-policy': 'sandbox' }

let h: Harness
let repo: string
let taskId: string
let projectId: string

// 差し戻しで起動したセッションの入力待ち。タイムアウトのテストだけ短くするため、サービスが参照する同じオブジェクトを書き換える
const launchTiming = { quietMs: 150, timeoutMs: 8000 }

beforeEach(async () => {
  Object.assign(launchTiming, { quietMs: 150, timeoutMs: 8000 })
  h = createHarness({ reviewOptions: { watcher: { stableMs: 50, rescanIntervalMs: 200 }, unwatchGraceMs: 100 }, feedbackLaunchTiming: launchTiming })
  repo = initRepo(path.join(h.root, 'proj'))
  projectId = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project.id
  taskId = (await h.call('POST', API_PATHS.tasks, { body: { projectId, title: 't' } })).body.task.id
})
afterEach(async () => { await h.close() })

/** media テーブルとファイルを直接用意する（取り込みの経路を使わない） */
async function seedMedia(): Promise<Media> {
  return h.services.media.save({ taskId, source: 'agent', extension: '.png', content: PNG_BYTES })
}

/** 画像は先にアップロードして ID を渡す（送信に成功すると消えるので、呼ぶたびに新しく上げる） */
async function uploadImage(content: Buffer = PNG_BYTES): Promise<string> {
  const res = await h.call('POST', API_PATHS.annotationImages, { body: content, contentType: 'application/octet-stream' })
  expect(res.status).toBe(201)
  return res.body.imageId
}

const annotationBody = async (mediaId: string, overrides: Record<string, unknown> = {}) => ({
  mediaId,
  renderedImageId: await uploadImage(),
  strokes: [{ tool: 'pen', color: '#f00', width: 3, points: [{ x: 1, y: 2 }] }],
  comment: '見切れてる',
  ...overrides,
})

const startLongSession = async (script = LONG_RUNNING_SCRIPT): Promise<Session> => {
  const presetId = (await h.call('POST', API_PATHS.presets, { body: nodePreset(script) })).body.preset.id
  const res = await h.call('POST', API_PATHS.sessions, { body: { taskId, presetId } })
  expect(res.status).toBe(201)
  return res.body.session
}

describe('media list and file', () => {
  it('lists media of a task and answers 404 for an unknown task', async () => {
    const media = await seedMedia()
    const res = await h.call('GET', API_PATHS.taskMedia(taskId))
    expect(res.status).toBe(200)
    expect(res.body.media.map((m: Media) => m.id)).toEqual([media.id])
    expect((await h.call('GET', API_PATHS.taskMedia('nope'))).status).toBe(404)
  })

  it('serves the file with nosniff, CSP sandbox and a content type taken from the content', async () => {
    const media = await seedMedia()
    const res = await h.call('GET', API_PATHS.mediaFile(media.id))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(res.headers.get('x-content-type-options')).toBe(HEADERS['x-content-type-options'])
    expect(res.headers.get('content-security-policy')).toBe(HEADERS['content-security-policy'])
  })

  it('answers HEAD with headers only and leaves no file handle open', async () => {
    const media = await seedMedia()
    const openFds = () => fs.readdirSync('/dev/fd').length
    const before = openFds()
    for (let i = 0; i < 50; i++) {
      const res = await h.call('HEAD', API_PATHS.mediaFile(media.id))
      expect(res.status).toBe(200)
      expect(res.headers.get('content-length')).toBe(String(PNG_BYTES.length))
    }
    expect(openFds()).toBeLessThanOrEqual(before)
  })

  it('serves a byte range with 206 and rejects an unsatisfiable one with 416', async () => {
    const media = await seedMedia()
    const partial = await h.call('GET', API_PATHS.mediaFile(media.id), { headers: { Range: 'bytes=0-3' } })
    expect(partial.status).toBe(206)
    expect(partial.headers.get('content-range')).toBe(`bytes 0-3/${PNG_BYTES.length}`)
    expect(partial.headers.get('x-content-type-options')).toBe('nosniff')
    const outOfRange = await h.call('GET', API_PATHS.mediaFile(media.id), { headers: { Range: 'bytes=9999-' } })
    expect(outOfRange.status).toBe(416)
  })

  it('answers 404 for unknown ids, path traversal in the id and a DB path outside the media root', async () => {
    const media = await seedMedia()
    for (const id of ['nope', '..%2F..%2Fetc%2Fpasswd', '%2e%2e', 'a'.repeat(300)]) {
      const res = await h.call('GET', `/api/media/${id}/file`)
      expect(res.status).toBe(404)
      expect(JSON.stringify(res.body)).not.toContain(h.root)
    }
    // DB のパスが media ルートの外（同じ PNG を別の場所に置いて差し替える）なら配信しない
    const outside = path.join(h.root, 'outside.png')
    fs.writeFileSync(outside, PNG_BYTES)
    fs.rmSync(media.path)
    fs.symlinkSync(outside, media.path)
    expect((await h.call('GET', API_PATHS.mediaFile(media.id))).status).toBe(404)
  })

  it('requires authentication', async () => {
    const media = await seedMedia()
    expect((await h.call('GET', API_PATHS.mediaFile(media.id), { token: null })).status).toBe(401)
    expect((await h.call('GET', API_PATHS.taskMedia(taskId), { token: 'wrong' })).status).toBe(401)
    expect((await h.call('POST', API_PATHS.annotations, { token: null, body: {} })).status).toBe(401)
  })
})

describe('annotation image upload', () => {
  const upload = (content: Buffer, token?: string | null) =>
    h.call('POST', API_PATHS.annotationImages, { body: content, contentType: 'application/octet-stream', ...(token !== undefined && { token }) })

  it('stores a png and returns its id', async () => {
    const res = await upload(PNG_BYTES)
    expect(res.status).toBe(201)
    expect(fs.readFileSync(h.services.annotationImages.pathOf(res.body.imageId)!).equals(PNG_BYTES)).toBe(true)
  })

  it('accepts a png over the shared 25MB API limit because images have no size limit', async () => {
    const big = Buffer.concat([PNG_BYTES, Buffer.alloc(26 * 1024 * 1024)])
    const res = await upload(big)
    expect(res.status).toBe(201)
    expect(fs.statSync(h.services.annotationImages.pathOf(res.body.imageId)!).size).toBe(big.length)
  })

  it.each([
    ['non-PNG bytes', Buffer.from('hello world! this is not a png')],
    ['an empty body', Buffer.alloc(0)],
  ])('answers 400 for %s and leaves nothing behind', async (_label, content) => {
    expect((await upload(content)).status).toBe(400)
    const dir = path.join(h.services.store.home, 'annotation-uploads')
    expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([])
  })

  it('answers 401 without a token, before reading the body', async () => {
    expect((await upload(PNG_BYTES, null)).status).toBe(401)
  })
})

describe('annotations (feedback)', () => {
  it('writes the instruction to the PTY, records the annotation and moves the card back to in_progress', async () => {
    const outputPath = path.join(h.root, 'stdin.txt')
    const script = `process.stdin.setEncoding('utf8'); process.stdin.on('data', d => require('fs').appendFileSync(${JSON.stringify(outputPath)}, d)); setInterval(() => {}, 1000)`
    await startLongSession(script)
    const media = await seedMedia()
    h.services.store.tasks.move(taskId, 'review', 0, { manual: true })

    const res = await h.call('POST', API_PATHS.annotations, { body: await annotationBody(media.id) })
    expect(res.status).toBe(201)
    expect(res.body.annotation).toMatchObject({ mediaId: media.id, comment: '見切れてる' })
    expect(res.body.annotation.sentAt).toBeTypeOf('string')
    expect(h.services.store.tasks.get(taskId)?.column).toBe('in_progress')
    await h.waitForEvent((m: ServerMessage) => m.type === 'task:moved' && m.taskId === taskId && m.column === 'in_progress')
    await expect.poll(() => (fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8') : '')).toContain('レビュー指摘: 見切れてる')
  })

  it('answers 409 session_not_running when no session is live, without writing a feedback file', async () => {
    const media = await seedMedia()
    const res = await h.call('POST', API_PATHS.annotations, { body: await annotationBody(media.id) })
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('session_not_running')
    expect(fs.existsSync(path.join(repo, '.soma', 'feedback'))).toBe(false)
  })

  describe('when no session is running (restart with the same preset)', () => {
    let received: string
    let marker: string
    let startedFile: string
    let firstInputFile: string

    /** 1 回目は出力して終了、2 回目以降は secondRun を実行する。入力は received に追記する */
    const startFinishedSession = async (secondRun: string): Promise<{ presetId: string; sessionId: string }> => {
      const script = `const fs = require('fs');
        if (!fs.existsSync(${JSON.stringify(marker)})) { fs.writeFileSync(${JSON.stringify(marker)}, '1'); console.log('first-run'); process.exit(0) }
        ${secondRun}`
      const presetId = (await h.call('POST', API_PATHS.presets, { body: nodePreset(script) })).body.preset.id
      const res = await h.call('POST', API_PATHS.sessions, { body: { taskId, presetId } })
      expect(res.status).toBe(201)
      await expect.poll(() => h.services.store.sessions.get(res.body.session.id)?.status).toBe('exited')
      await expect.poll(() => h.services.store.tasks.get(taskId)?.column).toBe('review')
      return { presetId, sessionId: res.body.session.id }
    }
    // 起動時刻と最初の入力の時刻を記録する（準備完了の前に入力が届いていないことの確認用）
    const readingRun = () => `fs.writeFileSync(${JSON.stringify(startedFile)}, String(Date.now())); console.log('ready'); process.stdin.setEncoding('utf8');
      process.stdin.on('data', (d) => { if (!fs.existsSync(${JSON.stringify(firstInputFile)})) fs.writeFileSync(${JSON.stringify(firstInputFile)}, String(Date.now())); fs.appendFileSync(${JSON.stringify(received)}, d) }); setInterval(() => {}, 1000)`
    const sessionCount = () => h.services.store.sessions.list({ taskId }).length
    const columnOfTask = () => h.services.store.tasks.get(taskId)?.column
    const feedbackDirExists = () => fs.existsSync(path.join(repo, '.soma', 'feedback'))
    const feedbackFiles = () => (feedbackDirExists() ? fs.readdirSync(path.join(repo, '.soma', 'feedback')) : [])

    beforeEach(() => {
      received = path.join(h.root, 'received.txt')
      marker = path.join(h.root, 'ran.txt')
      startedFile = path.join(h.root, 'started.txt')
      firstInputFile = path.join(h.root, 'first-input.txt')
    })

    it('starts a new session with the same preset, delivers the text and moves the card to in_progress', async () => {
      const { presetId, sessionId: firstId } = await startFinishedSession(readingRun())
      const media = await seedMedia()

      const res = await h.call('POST', API_PATHS.annotations, { body: await annotationBody(media.id) })
      expect(res.status).toBe(201)
      expect(res.body.startedSessionId).toBeTypeOf('string')
      const sessions = h.services.store.sessions.list({ taskId })
      expect(sessions.map((s) => s.id)).toEqual([firstId, res.body.startedSessionId])
      expect(sessions[1]).toMatchObject({ presetId, status: expect.stringMatching(/running|waiting/) })
      expect(columnOfTask()).toBe('in_progress')
      await expect.poll(() => (fs.existsSync(received) ? fs.readFileSync(received, 'utf8') : '')).toContain('レビュー指摘: 見切れてる')
    })

    it('does not start another session when one is already running', async () => {
      await startLongSession(`const fs = require('fs'); ${readingRun()}`)
      const media = await seedMedia()
      const res = await h.call('POST', API_PATHS.annotations, { body: await annotationBody(media.id) })
      expect(res.status).toBe(201)
      expect(res.body.startedSessionId).toBeUndefined()
      expect(sessionCount()).toBe(1)
    })

    it('starts only one session for concurrent requests and delivers all texts only after it is ready', async () => {
      await startFinishedSession(readingRun())
      const media = await seedMedia()
      const responses = await Promise.all(
        [1, 2, 3].map(async (n) => h.call('POST', API_PATHS.annotations, { body: await annotationBody(media.id, { comment: `指摘${n}` }) })),
      )
      expect(responses.map((r) => r.status)).toEqual([201, 201, 201])
      // 後続は拒否せず同じ起動を待つ。準備完了（出力後の静穏）より前には入力が届かない
      expect(responses.filter((r) => r.body.startedSessionId !== undefined)).toHaveLength(1)
      expect(sessionCount()).toBe(2)
      await expect.poll(() => {
        const text = fs.existsSync(received) ? fs.readFileSync(received, 'utf8') : ''
        return ['指摘1', '指摘2', '指摘3'].every((comment) => text.includes(comment))
      }).toBe(true)
      const delay = Number(fs.readFileSync(firstInputFile, 'utf8')) - Number(fs.readFileSync(startedFile, 'utf8'))
      expect(delay).toBeGreaterThanOrEqual(launchTiming.quietMs - 30)
    })

    it('shares one launch between text-only and image feedback sent concurrently', async () => {
      await startFinishedSession(readingRun())
      const media = await seedMedia()
      const responses = await Promise.all([
        h.call('POST', API_PATHS.taskFeedback(taskId), { body: { comment: '文章の指示' } }),
        h.call('POST', API_PATHS.annotations, { body: await annotationBody(media.id, { comment: '画像の指示' }) }),
      ])
      expect(responses.map((r) => r.status)).toEqual([201, 201])
      expect(responses.filter((r) => r.body.startedSessionId !== undefined)).toHaveLength(1)
      expect(sessionCount()).toBe(2)
      await expect.poll(() => {
        const text = fs.existsSync(received) ? fs.readFileSync(received, 'utf8') : ''
        return ['文章の指示', '画像の指示'].every((comment) => text.includes(comment))
      }).toBe(true)
    })

    it('fails every concurrent request with 409 when the new session exits right away, leaving no png, session or card move', async () => {
      await startFinishedSession("console.log('boom'); process.exit(3)")
      const media = await seedMedia()
      const responses = await Promise.all(
        [1, 2, 3].map(async (n) => h.call('POST', API_PATHS.annotations, { body: await annotationBody(media.id, { comment: `指摘${n}` }) })),
      )
      expect(responses.map((r) => r.status)).toEqual([409, 409, 409])
      expect(new Set(responses.map((r) => r.body.error.message)).size).toBe(1)
      expect(columnOfTask()).toBe('review')
      expect(feedbackFiles()).toEqual([])
      const sessions = h.services.store.sessions.list({ taskId })
      expect(sessions).toHaveLength(2)
      expect(sessions.every((s) => s.status === 'exited')).toBe(true)
    })

    it('leaves the card in review and stops the session when the new session exits right away', async () => {
      await startFinishedSession("console.log('boom'); process.exit(3)")
      const media = await seedMedia()
      const res = await h.call('POST', API_PATHS.annotations, { body: await annotationBody(media.id) })
      expect(res.status).toBe(409)
      expect(res.body.error.code).toBe('session_not_running')
      expect(JSON.stringify(res.body)).not.toContain(h.root)
      expect(columnOfTask()).toBe('review')
      expect(h.services.store.sessions.list({ taskId }).every((s) => s.status === 'exited')).toBe(true)
      expect(feedbackFiles()).toEqual([])
    })

    it('stops the session and leaves the card in review when it never becomes ready', async () => {
      await startFinishedSession('setInterval(() => {}, 1000)')
      launchTiming.timeoutMs = 600
      const media = await seedMedia()
      const res = await h.call('POST', API_PATHS.annotations, { body: await annotationBody(media.id) })
      expect(res.status).toBe(409)
      expect(res.body.error.code).toBe('session_not_running')
      expect(columnOfTask()).toBe('review')
      const newest = h.services.store.sessions.list({ taskId }).at(-1)!
      expect(newest.status).toBe('exited')
      expect(fs.existsSync(received)).toBe(false)
      expect(feedbackFiles()).toEqual([])
    })

    it('refuses without moving the card when the preset of the previous session was deleted', async () => {
      const { presetId } = await startFinishedSession(readingRun())
      h.services.store.presets.delete(presetId)
      const media = await seedMedia()
      const res = await h.call('POST', API_PATHS.annotations, { body: await annotationBody(media.id) })
      expect(res.status).toBe(409)
      expect(sessionCount()).toBe(1)
      expect(columnOfTask()).toBe('review')
      expect(feedbackDirExists()).toBe(false)
    })

    it('refuses without a stack or absolute path when the working directory is gone', async () => {
      await startFinishedSession(readingRun())
      h.services.store.tasks.update(taskId, { worktreePath: path.join(h.root, 'missing-worktree') })
      const media = await seedMedia()
      const res = await h.call('POST', API_PATHS.annotations, { body: await annotationBody(media.id) })
      expect(res.status).toBe(409)
      expect(JSON.stringify(res.body)).not.toContain(h.root)
      expect(sessionCount()).toBe(1)
      expect(columnOfTask()).toBe('review')
    })
  })

  it('answers 404 for an unknown media', async () => {
    const res = await h.call('POST', API_PATHS.annotations, { body: await annotationBody('nope') })
    expect(res.status).toBe(404)
  })

  it.each([
    ['a non-object strokes entry', { strokes: ['x'] }],
    ['an unknown stroke tool', { strokes: [{ tool: 'laser', color: 'red', width: 1, points: [] }] }],
    ['a non-finite point', { strokes: [{ tool: 'pen', color: 'red', width: 1, points: [{ x: 'a', y: 1 }] }] }],
    ['a negative frameMs', { frameMs: -1 }],
    ['a non-string comment', { comment: 5 }],
    ['an image id that is not a uuid', { renderedImageId: 'nope' }],
    ['an image that was never uploaded', { renderedImageId: '00000000-0000-4000-8000-000000000000' }],
    ['an empty image id', { renderedImageId: '' }],
  ])('answers 400 for %s', async (_label, overrides) => {
    const media = await seedMedia()
    await startLongSession()
    const res = await h.call('POST', API_PATHS.annotations, { body: await annotationBody(media.id, overrides) })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('bad_request')
  })

  it('answers 400 for a body that is not JSON or lacks mediaId', async () => {
    expect((await h.call('POST', API_PATHS.annotations, { body: 'not json' })).status).toBe(400)
    expect((await h.call('POST', API_PATHS.annotations, { body: {} })).status).toBe(400)
    expect((await h.call('POST', API_PATHS.annotations, { body: await annotationBody('x'), contentType: 'text/plain' })).status).toBe(400)
  })

  it('does not leak paths or stacks when .soma/feedback is a symlink to the outside', async () => {
    await startLongSession()
    const media = await seedMedia()
    const outside = path.join(h.root, 'outside-dir')
    fs.mkdirSync(outside)
    fs.mkdirSync(path.join(repo, '.soma'), { recursive: true })
    fs.symlinkSync(outside, path.join(repo, '.soma', 'feedback'))
    const res = await h.call('POST', API_PATHS.annotations, { body: await annotationBody(media.id) })
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.body)).not.toContain(h.root)
    expect(fs.readdirSync(outside)).toEqual([])
  })
})

describe('text-only feedback', () => {
  const post = (comment: unknown, options: Record<string, unknown> = {}) =>
    h.call('POST', API_PATHS.taskFeedback(taskId), { body: { comment }, ...options })

  it('sends to the PTY for a task without media and shows up in the history', async () => {
    await startLongSession()
    const res = await post('余白を詰めて')

    expect(res.status).toBe(201)
    expect(res.body.instruction).toMatchObject({ comment: '余白を詰めて' })
    expect((await h.call('GET', API_PATHS.taskAnnotations(taskId))).body.annotations).toEqual([res.body.instruction])
  })

  it.each([['blank', '  \n '], ['too long', 'a'.repeat(10_001)], ['NUL', 'a\0b'], ['not a string', 1]])(
    'answers 400 for a %s comment', async (_label, comment) => {
      expect((await post(comment)).status).toBe(400)
    })

  it('answers 409 when there is no session to restart', async () => {
    const res = await post('x')
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('session_not_running')
  })

  it('answers 404 for an unknown task and 401 without a token', async () => {
    expect((await h.call('POST', API_PATHS.taskFeedback('nope'), { body: { comment: 'x' } })).status).toBe(404)
    expect((await post('x', { token: null })).status).toBe(401)
  })
})

describe('annotation history', () => {
  const sendTo = async (mediaId: string, comment: string, overrides: Record<string, unknown> = {}) =>
    expect((await h.call('POST', API_PATHS.annotations, { body: await annotationBody(mediaId, { comment, ...overrides }) })).status).toBe(201)

  it('lists only the sent annotations of the task, oldest first, without server paths', async () => {
    await startLongSession()
    const media = await seedMedia()
    await sendTo(media.id, '一回目')
    await sendTo(media.id, '二回目', { frameMs: 1500 })
    // 送信前（sent_at なし）の行は履歴に出さない
    h.services.store.annotations.create({ mediaId: media.id, strokes: [], comment: '未送信', renderedPath: '/secret/x.png' })

    const res = await h.call('GET', API_PATHS.taskAnnotations(taskId))

    expect(res.status).toBe(200)
    expect(res.body.annotations).toEqual([
      { id: expect.any(String), mediaId: media.id, comment: '一回目', sentAt: expect.any(String) },
      { id: expect.any(String), mediaId: media.id, frameMs: 1500, comment: '二回目', sentAt: expect.any(String) },
    ])
  })

  it('does not include annotations of another task', async () => {
    await startLongSession()
    await sendTo((await seedMedia()).id, '指摘')
    const otherId = (await h.call('POST', API_PATHS.tasks, { body: { projectId, title: 'other' } })).body.task.id

    expect((await h.call('GET', API_PATHS.taskAnnotations(otherId))).body.annotations).toEqual([])
  })

  it('answers 404 for an unknown task', async () => {
    expect((await h.call('GET', API_PATHS.taskAnnotations('nope'))).status).toBe(404)
  })

  it('requires authentication', async () => {
    expect((await h.call('GET', API_PATHS.taskAnnotations(taskId), { token: null })).status).toBe(401)
  })
})

describe('review lifecycle wiring', () => {
  it('imports a file the agent drops into SOMA_REVIEW_DIR and publishes media:added', async () => {
    const script = `require('fs').writeFileSync(require('path').join(process.env.SOMA_REVIEW_DIR, 'x.png'), Buffer.from('${PNG_BASE64}', 'base64')); setInterval(() => {}, 1000)`
    await startLongSession(script)
    const added = await h.waitForEvent((m): m is Extract<ServerMessage, { type: 'media:added' }> => m.type === 'media:added')
    expect(added.media).toMatchObject({ taskId, source: 'agent', kind: 'image' })
    expect((await h.call('GET', API_PATHS.taskMedia(taskId))).body.media).toHaveLength(1)
  })

  it('excludes .soma/ from git for a task that runs in the project directory', async () => {
    await startLongSession()
    await expect.poll(() => git(repo, 'status', '--porcelain')).not.toContain('.soma')
    expect(fs.existsSync(path.join(repo, '.soma', 'review'))).toBe(true)
  })

  it('refuses to start when .soma is a symlink to the outside, creating nothing there', async () => {
    const outside = path.join(h.root, 'outside-dir')
    fs.mkdirSync(outside)
    fs.symlinkSync(outside, path.join(repo, '.soma'))
    const presetId = (await h.call('POST', API_PATHS.presets, { body: nodePreset(LONG_RUNNING_SCRIPT) })).body.preset.id
    const res = await h.call('POST', API_PATHS.sessions, { body: { taskId, presetId } })
    expect(res.status).toBe(400)
    expect(fs.readdirSync(outside)).toEqual([])
  })

  it('skips the capture without starting Play when Play is not running at session end', async () => {
    let launches = 0
    await h.close()
    h = createHarness({ captureLauncher: async () => { launches++; throw new Error('no chromium') } })
    repo = initRepo(path.join(h.root, 'proj'))
    projectId = (await h.call('POST', API_PATHS.projects, { body: { path: repo } })).body.project.id
    taskId = (await h.call('POST', API_PATHS.tasks, { body: { projectId, title: 't' } })).body.task.id
    const session = await startLongSession()
    await h.call('POST', API_PATHS.sessionStop(session.id))
    expect(launches).toBe(0)
    expect(h.services.play.get(taskId).status).toBe('stopped')
  })
})
