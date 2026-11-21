import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import type { Media } from '@soma-kanban/shared'
import { PlayService } from '../play/index.js'
import { openStore, type Store } from '../store/index.js'
import { MediaStorage } from './media-storage.js'
import { CaptureService, type ChromiumLauncher } from './capture.js'

const VIDEO_MS = 400
const TEST_TIMEOUT_MS = 60_000

async function probeChromium(): Promise<boolean> {
  try {
    await (await chromium.launch({ headless: true })).close()
    return true
  } catch {
    return false
  }
}
const chromiumAvailable = await probeChromium()

let root: string
let store: Store
let play: PlayService
let storage: MediaStorage
let counter = 0
let services: CaptureService[]

async function makeTask(indexHtml: string): Promise<string> {
  const dir = path.join(root, `project-${counter++}`)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'index.html'), indexHtml)
  const project = store.projects.create({ name: path.basename(dir), path: dir, source: 'manual' })
  return store.tasks.create({ projectId: project.id, title: 't' }).id
}

function makeService(launch?: ChromiumLauncher): { service: CaptureService; warnings: string[]; media: Media[] } {
  const service = new CaptureService({ store, play, storage, videoMs: VIDEO_MS, ...(launch && { launch }) })
  services.push(service)
  const warnings: string[] = []
  const media: Media[] = []
  service.onWarning((message) => warnings.push(message))
  service.onMedia((m) => media.push(m))
  return { service, warnings, media }
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'soma-capture-test-'))
  store = openStore({ home: path.join(root, 'home') })
  play = new PlayService({ store, killGraceMs: 1_000 })
  storage = new MediaStorage(store)
  services = []
})

afterEach(async () => {
  await Promise.all(services.map((s) => s.dispose()))
  await play.shutdown()
  store.close()
  await fs.rm(root, { recursive: true, force: true })
})

describe('CaptureService without Chromium', () => {
  it('returns [] and warns with install instructions when the browser cannot launch', async () => {
    const taskId = await makeTask('<h1>hi</h1>')
    const { service, warnings, media } = makeService(() => Promise.reject(new Error('Executable doesn\'t exist')))

    expect(await service.captureTask(taskId)).toEqual([])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('npx playwright-core install chromium')
    expect(media).toEqual([])
    // ブラウザが無いなら Play も起動しない
    expect(play.get(taskId).status).toBe('stopped')
  })

  it('warns and returns [] when the project cannot be played', async () => {
    const dir = path.join(root, 'empty')
    await fs.mkdir(dir)
    const project = store.projects.create({ name: 'empty', path: dir, source: 'manual' })
    const taskId = store.tasks.create({ projectId: project.id, title: 't' }).id
    const closed: string[] = []
    const fakeBrowser = { close: async () => { closed.push('closed') } } as unknown as Browser
    const { service, warnings } = makeService(async () => fakeBrowser)

    expect(await service.captureTask(taskId)).toEqual([])
    expect(warnings[0]).toContain('Play')
    expect(closed).toEqual(['closed'])
  })
})

describe.skipIf(!chromiumAvailable)('CaptureService with Chromium', () => {
  it('captures a screenshot and a webm video and registers them as media', async () => {
    const taskId = await makeTask('<!doctype html><title>t</title><body style="background:#09f"><h1>hello</h1></body>')
    const { service, warnings, media } = makeService()

    const result = await service.captureTask(taskId)

    expect(warnings).toEqual([])
    expect(result.map((m) => [m.kind, m.source, path.extname(m.path)])).toEqual([
      ['image', 'capture', '.png'],
      ['video', 'capture', '.webm'],
    ])
    expect(media).toEqual(result)
    expect(store.media.list({ taskId })).toHaveLength(2)
    const png = await fs.readFile(result[0]!.path)
    expect(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true)
    expect((await fs.stat(result[1]!.path)).size).toBeGreaterThan(0)
    expect(storage.resolveMediaFile(result[1]!.id)?.contentType).toBe('video/webm')
  }, TEST_TIMEOUT_MS)

  it('blocks requests to any host other than the game server', async () => {
    let externalHits = 0
    const external = http.createServer((_req, res) => { externalHits++; res.end('x') })
    await new Promise<void>((resolve) => external.listen(0, '127.0.0.1', resolve))
    const externalPort = (external.address() as { port: number }).port
    try {
      const taskId = await makeTask(`<!doctype html><body>
        <img src="http://127.0.0.1:${externalPort}/x.png">
        <img src="http://example.invalid/x.png">
        <script>fetch('http://127.0.0.1:${externalPort}/fetch').catch(() => {})</script></body>`)
      const { service } = makeService()

      const result = await service.captureTask(taskId)

      expect(result).toHaveLength(2)
      expect(externalHits).toBe(0)
    } finally {
      await new Promise<void>((resolve) => external.close(() => resolve()))
    }
  }, TEST_TIMEOUT_MS)

  it('runs concurrent captures of the same task only once', async () => {
    const taskId = await makeTask('<h1>once</h1>')
    let launches = 0
    const { service } = makeService(() => { launches++; return chromium.launch({ headless: true }) })

    const [first, second] = await Promise.all([service.captureTask(taskId), service.captureTask(taskId)])

    expect(launches).toBe(1)
    expect(second).toBe(first)
    expect(store.media.list({ taskId })).toHaveLength(2)
  }, TEST_TIMEOUT_MS)

  it('never runs more than one browser at a time across tasks', async () => {
    const taskA = await makeTask('<h1>a</h1>')
    const taskB = await makeTask('<h1>b</h1>')
    let open = 0
    let maxOpen = 0
    const { service } = makeService(async () => {
      const browser = await chromium.launch({ headless: true })
      open++
      maxOpen = Math.max(maxOpen, open)
      browser.on('disconnected', () => { open-- })
      return browser
    })

    await Promise.all([service.captureTask(taskA), service.captureTask(taskB)])

    expect(maxOpen).toBe(1)
    expect(store.media.list({ taskId: taskA })).toHaveLength(2)
    expect(store.media.list({ taskId: taskB })).toHaveLength(2)
  }, TEST_TIMEOUT_MS)

  it('stops a Play it started itself', async () => {
    const taskId = await makeTask('<h1>stop me</h1>')
    const { service } = makeService()

    await service.captureTask(taskId)

    expect(play.get(taskId).status).toBe('stopped')
  }, TEST_TIMEOUT_MS)

  it('leaves a Play the user already started running', async () => {
    const taskId = await makeTask('<h1>keep me</h1>')
    await play.start(taskId)
    const { service } = makeService()

    const result = await service.captureTask(taskId)

    expect(result).toHaveLength(2)
    expect(play.get(taskId).status).toBe('ready')
  }, TEST_TIMEOUT_MS)
})
