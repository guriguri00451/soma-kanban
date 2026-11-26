import fs from 'node:fs/promises'
import dgram from 'node:dgram'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chromium, type Browser } from 'playwright-core'
import type { Media } from '@soma-kanban/shared'
import { PlayService } from '../play/index.js'
import { openStore, type Store } from '../store/index.js'
import { MediaStorage } from './media-storage.js'
import { CaptureService, CHROMIUM_LAUNCH_OPTIONS, GameFetchLimiter, type ChromiumLauncher } from './capture.js'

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

describe('GameFetchLimiter', () => {
  const MB = 1024 * 1024
  const never = new AbortController().signal

  it('makes a declared-length reservation wait for space and grants it once released', async () => {
    const limiter = new GameFetchLimiter()
    const first = { bytes: 0 }
    const second = { bytes: 0 }
    expect(await limiter.reserveDeclared(first, 100 * MB, never)).toBe(true)
    let isGranted = false
    const waiting = limiter.reserveDeclared(second, 100 * MB, never).then((granted) => { isGranted = granted })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(isGranted).toBe(false)

    limiter.release(first)
    await waiting

    expect(isGranted).toBe(true)
  })

  it('refuses a declared length above the whole budget instead of waiting forever', async () => {
    expect(await new GameFetchLimiter().reserveDeclared({ bytes: 0 }, 129 * MB, never)).toBe(false)
  })

  it('rejects a waiting reservation when its signal aborts', async () => {
    const limiter = new GameFetchLimiter()
    await limiter.reserveDeclared({ bytes: 0 }, 100 * MB, never)
    const controller = new AbortController()
    const waiting = limiter.reserveDeclared({ bytes: 0 }, 100 * MB, controller.signal)
    controller.abort()
    await expect(waiting).rejects.toThrow('timed out')
  })

  it('runs large fulfills one at a time but lets small ones overlap', async () => {
    const limiter = new GameFetchLimiter()
    let running = 0
    let peak = 0
    const task = async () => { running++; peak = Math.max(peak, running); await new Promise((r) => setTimeout(r, 10)); running-- }

    await Promise.all([1, 2, 3].map(() => limiter.fulfillExclusively(9 * MB, task)))
    expect(peak).toBe(1)

    peak = 0
    await Promise.all([1, 2, 3].map(() => limiter.fulfillExclusively(1 * MB, task)))
    expect(peak).toBe(3)
  })
})

describe('CaptureService without Chromium', () => {
  it('skips (and does not start Play) when shouldStartPlay is false and Play is stopped', async () => {
    const taskId = await makeTask('<h1>hi</h1>')
    const fakeBrowser = { close: async () => undefined } as unknown as Browser
    const { service, warnings } = makeService(async () => fakeBrowser)

    expect(await service.captureTask(taskId, undefined, { shouldStartPlay: false })).toEqual([])
    expect(play.get(taskId).status).toBe('stopped')
    expect(warnings).toEqual([])
  })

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
    const { service } = makeService((options) => { launches++; return chromium.launch(options) })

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
    const { service } = makeService(async (options) => {
      const browser = await chromium.launch(options)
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

/** PORT を読んで待ち受けるゲームのサーバ。/redir・/hop1→/hop2→/redir でリダイレクトを返し、/ok の到達を記録する */
const GAME_SERVER_JS = `
const http = require('node:http'), fs = require('node:fs'), path = require('node:path')
const url = require('node:url')
http.createServer((req, res) => {
  const u = new url.URL(req.url, 'http://127.0.0.1')
  if (u.pathname === '/redir') { res.writeHead(302, { location: u.searchParams.get('to') }); return res.end() }
  if (u.pathname === '/hop1') { res.writeHead(302, { location: '/hop2?to=' + encodeURIComponent(u.searchParams.get('to') || '/ok') }); return res.end() }
  if (u.pathname === '/hop2') { res.writeHead(302, { location: u.searchParams.get('to') }); return res.end() }
  if (u.pathname === '/endless') {
    // Content-Length なしで終わらない応答。クライアントが切ったら closed.log に記録する
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' })
    const timer = setInterval(() => res.write(Buffer.alloc(1024 * 1024)), 1)
    res.on('close', () => { clearInterval(timer); fs.appendFileSync('closed.log', 'x') })
    return
  }
  if (u.pathname === '/big') {
    // 宣言長つきの大きい正常ファイル。最後まで送れたか（クライアントが途中で切っていないか）を記録する
    const size = Number(u.searchParams.get('mb')) * 1024 * 1024
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': size, 'access-control-allow-origin': '*' })
    res.on('close', () => fs.appendFileSync(res.writableFinished ? 'big-done.log' : 'big-aborted.log', 'x'))
    return res.end(Buffer.alloc(size))
  }
  if (u.pathname === '/ok') { fs.appendFileSync('ok.log', 'x'); res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' }); return res.end('ok') }
  res.writeHead(200, { 'content-type': 'text/html' }); res.end(fs.readFileSync('index.html'))
}).listen(Number(process.env.PORT), '127.0.0.1')
`

async function makeGameTask(indexHtml: string): Promise<{ taskId: string; dir: string }> {
  const dir = path.join(root, `game-${counter++}`)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.js' } }))
  await fs.writeFile(path.join(dir, 'server.js'), GAME_SERVER_JS)
  await fs.writeFile(path.join(dir, 'index.html'), indexHtml)
  const project = store.projects.create({ name: path.basename(dir), path: dir, source: 'manual' })
  return { taskId: store.tasks.create({ projectId: project.id, title: 't' }).id, dir }
}

async function startCounter(): Promise<{ hits: () => number; url: string; close: () => Promise<void> }> {
  let count = 0
  const server = http.createServer((_req, res) => { count++; res.writeHead(200, { 'access-control-allow-origin': '*' }); res.end('x') })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  return { hits: () => count, url: `http://127.0.0.1:${port}/`, close: () => new Promise<void>((resolve) => server.close(() => resolve())) }
}

describe.skipIf(!chromiumAvailable)('CaptureService redirect and UDP containment', () => {
  const attempts: Array<[string, (target: string) => string]> = [
    ['fetch via a single redirect', (t) => `fetch('/redir?to=${t}').catch(() => {})`],
    ['fetch via a chain allowed -> allowed -> forbidden', (t) => `fetch('/hop1?to=${t}').catch(() => {})`],
    ['iframe via redirect', (t) => `const f = document.createElement('iframe'); f.src = '/redir?to=${t}'; document.body.append(f)`],
    ['img via redirect', (t) => `const i = new Image(); i.src = '/hop1?to=${t}'; document.body.append(i)`],
    ['top-level navigation via redirect', (t) => `setTimeout(() => location.replace('/redir?to=${t}'), 50)`],
  ]

  it.each(attempts)('never reaches another port: %s', async (_label, script) => {
    const external = await startCounter()
    try {
      const { taskId } = await makeGameTask(`<!doctype html><body><script>${script(encodeURIComponent(external.url))}</script></body>`)
      const { service } = makeService()

      await service.captureTask(taskId)

      expect(external.hits()).toBe(0)
    } finally {
      await external.close()
    }
  }, TEST_TIMEOUT_MS)

  it('still follows redirects that stay on the game origin', async () => {
    const { taskId, dir } = await makeGameTask('<!doctype html><body><script>fetch("/hop1?to=%2Fok")</script></body>')
    const { service } = makeService()

    const result = await service.captureTask(taskId)

    expect(result).toHaveLength(2)
    expect((await fs.readFile(path.join(dir, 'ok.log'), 'utf8')).length).toBeGreaterThan(0)
  }, TEST_TIMEOUT_MS)

  it('aborts an endless chunked response at the size cap without growing the server memory', async () => {
    const MAX_RSS_GROWTH_BYTES = 400 * 1024 * 1024
    const { taskId, dir } = await makeGameTask('<!doctype html><body><script>fetch("/endless").then((r) => r.arrayBuffer()).catch(() => {})</script></body>')
    const { service } = makeService()
    const rssBefore = process.memoryUsage().rss
    let peakRss = rssBefore
    const sampler = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss) }, 20)
    try {
      await service.captureTask(taskId)
    } finally {
      clearInterval(sampler)
    }

    expect(peakRss - rssBefore).toBeLessThan(MAX_RSS_GROWTH_BYTES)
    // 打ち切ったあと、ゲーム側の接続が閉じられている（読み続けていない）
    expect((await fs.readFile(path.join(dir, 'closed.log'), 'utf8').catch(() => '')).length).toBeGreaterThan(0)
  }, TEST_TIMEOUT_MS)

  it('keeps server memory within the total budget when the page fetches 60 endless responses in parallel', async () => {
    const BUDGET_BYTES = 128 * 1024 * 1024
    const MAX_RSS_GROWTH_BYTES = BUDGET_BYTES + 200 * 1024 * 1024
    const { taskId, dir } = await makeGameTask('<!doctype html><body><script>for (let i = 0; i < 60; i++) fetch("/endless?i=" + i).then((r) => r.arrayBuffer()).catch(() => {})</script></body>')
    const { service } = makeService()
    const rssBefore = process.memoryUsage().rss
    let peakRss = rssBefore
    const sampler = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss) }, 20)
    try {
      await service.captureTask(taskId)
    } finally {
      clearInterval(sampler)
    }

    expect(peakRss - rssBefore).toBeLessThan(MAX_RSS_GROWTH_BYTES)
    expect((await fs.readFile(path.join(dir, 'closed.log'), 'utf8').catch(() => '')).length).toBeGreaterThan(0)
  }, TEST_TIMEOUT_MS)

  it('delivers every large declared-length file when 4 x 33MB are loaded in parallel (waits for budget instead of aborting)', async () => {
    const COUNT = 4
    // <img> は load イベントを遅らせるので、撮影は全部の取得が終わるまで待つ
    const images = Array.from({ length: COUNT }, (_, i) => `<img src="/big?mb=33&i=${i}">`).join('')
    const { taskId, dir } = await makeGameTask(`<!doctype html><body>${images}</body>`)
    const { service } = makeService()

    await service.captureTask(taskId)

    expect((await fs.readFile(path.join(dir, 'big-done.log'), 'utf8').catch(() => '')).length).toBe(COUNT)
    expect(await fs.readFile(path.join(dir, 'big-aborted.log'), 'utf8').catch(() => '')).toBe('')
  }, 120_000)

  it('still captures a normal game that loads many small files', async () => {
    const FILE_COUNT = 30
    const { taskId, dir } = await makeGameTask(`<!doctype html><body><script>for (let i = 0; i < ${FILE_COUNT}; i++) fetch("/ok?i=" + i)</script></body>`)
    const { service, warnings } = makeService()

    const result = await service.captureTask(taskId)

    expect(warnings).toEqual([])
    expect(result).toHaveLength(2)
    expect((await fs.readFile(path.join(dir, 'ok.log'), 'utf8')).length).toBe(FILE_COUNT)
  }, TEST_TIMEOUT_MS)

  it('opens no TCP connection to another port from a Worker or SharedWorker', async () => {
    let connections = 0
    const external = net.createServer((socket) => { connections++; socket.destroy() })
    await new Promise<void>((resolve) => external.listen(0, '127.0.0.1', resolve))
    const externalPort = (external.address() as { port: number }).port
    try {
      const { taskId } = await makeGameTask(`<!doctype html><body><script>
        const code = "try { new WebSocket('ws://127.0.0.1:${externalPort}/') } catch {}; try { fetch('http://127.0.0.1:${externalPort}/', { mode: 'no-cors' }) } catch {}"
        const url = URL.createObjectURL(new Blob([code]))
        try { new Worker(url) } catch {}
        try { new SharedWorker(url) } catch {}
      </script></body>`)
      const { service } = makeService()

      await service.captureTask(taskId)

      expect(connections).toBe(0)
    } finally {
      await new Promise<void>((resolve) => external.close(() => resolve()))
    }
  }, TEST_TIMEOUT_MS)

  it('removes the UDP-capable APIs in iframes (about:blank, srcdoc) as well', async () => {
    const { taskId } = await makeGameTask(`<!doctype html><body><script>
      const blank = document.createElement('iframe'); document.body.append(blank)
      const srcdoc = document.createElement('iframe'); srcdoc.srcdoc = '<p>x</p>'; document.body.append(srcdoc)
      srcdoc.addEventListener('load', () => {
        console.log('RESULT' + JSON.stringify([typeof blank.contentWindow.RTCPeerConnection, typeof srcdoc.contentWindow.RTCPeerConnection]))
      })
    </script></body>`)
    let title = ''
    const { service } = makeService((options) => chromium.launch(options).then((browser) => {
      const original = browser.newContext.bind(browser)
      browser.newContext = (async (...args: Parameters<typeof original>) => {
        const context = await original(...args)
        context.on('page', (page) => { page.on('console', (message) => { if (message.text().startsWith('RESULT')) title = message.text().slice('RESULT'.length) }) })
        return context
      }) as typeof browser.newContext
      return browser
    }))

    await service.captureTask(taskId)

    expect(JSON.parse(title)).toEqual(['undefined', 'undefined'])
  }, TEST_TIMEOUT_MS)

  it('delivers no UDP packet from RTCPeerConnection or WebTransport', async () => {
    const udp = dgram.createSocket('udp4')
    let packets = 0
    udp.on('message', () => { packets++ })
    await new Promise<void>((resolve) => udp.bind(0, '127.0.0.1', resolve))
    const port = udp.address().port
    try {
      const { taskId } = await makeGameTask(`<!doctype html><body><script>
        try { const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${port}' }] }); pc.createDataChannel('x'); pc.createOffer().then((o) => pc.setLocalDescription(o)) } catch {}
        try { new WebTransport('https://127.0.0.1:${port}/') } catch {}
      </script></body>`)
      const { service } = makeService()

      await service.captureTask(taskId)

      expect(packets).toBe(0)
    } finally {
      udp.close()
    }
  }, TEST_TIMEOUT_MS)

  it('removes the UDP-capable APIs before the first page script and makes them non-overridable', async () => {
    const { taskId, dir } = await makeGameTask(`<!doctype html><body><script>
      const types = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'WebTransport', 'RTCSessionDescription'].map((n) => typeof window[n])
      try { window.RTCPeerConnection = function () {} } catch {}
      document.title = JSON.stringify([types, typeof window.RTCPeerConnection])
    </script></body>`)
    await fs.writeFile(path.join(dir, 'index.html'), (await fs.readFile(path.join(dir, 'index.html'), 'utf8')))
    let title = ''
    const { service } = makeService((options) => chromium.launch(options).then((browser) => {
      const original = browser.newContext.bind(browser)
      browser.newContext = (async (...args: Parameters<typeof original>) => {
        const context = await original(...args)
        context.on('page', (page) => { page.on('load', () => { void page.title().then((t) => { title = t }) }) })
        return context
      }) as typeof browser.newContext
      return browser
    }))

    await service.captureTask(taskId)

    expect(JSON.parse(title)).toEqual([['undefined', 'undefined', 'undefined', 'undefined', 'undefined'], 'undefined'])
  }, TEST_TIMEOUT_MS)
})

describe('CaptureService launch options and failure handling', () => {
  it('launches with chromiumSandbox: true and without --no-sandbox, WebRTC UDP and QUIC disabled', async () => {
    const taskId = await makeTask('<h1>x</h1>')
    const received: Array<Parameters<ChromiumLauncher>[0]> = []
    const { service } = makeService(async (options) => { received.push(options); throw new Error('stop here') })

    await service.captureTask(taskId)

    expect(received).toHaveLength(1)
    expect(received[0]!.chromiumSandbox).toBe(true)
    expect(received[0]!.args).not.toContain('--no-sandbox')
    expect(received[0]!.args).toEqual(expect.arrayContaining([
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-quic',
    ]))
    expect(CHROMIUM_LAUNCH_OPTIONS.chromiumSandbox).toBe(true)
  })

  it('does not fall back to --no-sandbox: warns and returns [] when the sandbox is unavailable', async () => {
    const taskId = await makeTask('<h1>x</h1>')
    let launches = 0
    const { service, warnings } = makeService(async () => { launches++; throw new Error('Failed to move to new namespace: sandbox') })

    expect(await service.captureTask(taskId)).toEqual([])
    expect(launches).toBe(1)
    expect(warnings).toEqual(['ブラウザのサンドボックスが使えないため撮影をスキップしました'])
  })

  it('does not leak error messages (paths, URLs) into warnings', async () => {
    const taskId = await makeTask('<h1>x</h1>')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fakeBrowser = {
      newContext: async () => { throw new Error('boom /Users/secret/dir http://127.0.0.1:1/x') },
      close: async () => undefined,
    } as unknown as Browser
    const { service, warnings } = makeService(async () => fakeBrowser)

    expect(await service.captureTask(taskId)).toEqual([])
    expect(warnings).toEqual(['撮影に失敗しました'])
    expect(consoleError.mock.calls.flat().join(' ')).toContain('/Users/secret/dir')
    consoleError.mockRestore()
  })

  it('does not stop a Play that the user restarted during the capture', async () => {
    const taskId = await makeTask('<h1>restart</h1>')
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let restartedPort: number | undefined
    const fakeBrowser = {
      newContext: async () => {
        // 撮影中にユーザーが▶で再起動した状況を作る
        const state = await play.start(taskId)
        restartedPort = state.port
        throw new Error('abort capture')
      },
      close: async () => undefined,
    } as unknown as Browser
    const { service } = makeService(async () => fakeBrowser)

    await service.captureTask(taskId)

    expect(play.get(taskId).status).toBe('ready')
    expect(play.get(taskId).port).toBe(restartedPort)
    vi.restoreAllMocks()
  })
})

describe('CaptureService timeout', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('closes the browser, warns and lets the next queued capture start when a capture hangs', async () => {
    const taskA = await makeTask('<h1>a</h1>')
    const taskB = await makeTask('<h1>b</h1>')
    const closed: string[] = []
    const launchedFor: string[] = []
    let markHangStarted: () => void = () => undefined
    const hangStarted = new Promise<void>((resolve) => { markHangStarted = resolve })
    const hangingBrowser = {
      newContext: () => { markHangStarted(); return new Promise(() => undefined) },
      close: async () => { closed.push('hang') },
    } as unknown as Browser
    const nextBrowser = {
      newContext: async () => { launchedFor.push('second'); throw new Error('stop') },
      close: async () => { closed.push('second') },
    } as unknown as Browser
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let call = 0
    const { service, warnings } = makeService(async () => (call++ === 0 ? hangingBrowser : nextBrowser))
    const first = service.captureTask(taskA)
    const second = service.captureTask(taskB)
    // ハングする処理が始まったこと（＝撮影全体のタイマーが張られたあと）をイベントで待つ
    await hangStarted

    await vi.advanceTimersByTimeAsync(120_000)

    expect(await first).toEqual([])
    expect(warnings).toContain('撮影がタイムアウトしました')
    expect(closed).toContain('hang')
    await second
    expect(launchedFor).toEqual(['second'])
    vi.restoreAllMocks()
  })
})
