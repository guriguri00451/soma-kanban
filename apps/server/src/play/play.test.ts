import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PlayState, PlayStatus } from '@soma-kanban/shared'
import { openStore, type Store } from '../store/index.js'
import { detectPlayCommand, PlayService, PlayStartError } from './index.js'

const WAIT_TIMEOUT_MS = 15_000

/** PORT を読んで http サーバを立てる最小の dev server。pid / env / 孫プロセスの pid を書き出す */
const SERVER_JS = `
const http = require('node:http'), fs = require('node:fs'), cp = require('node:child_process')
fs.writeFileSync('server.pid', String(process.pid))
fs.writeFileSync('env.json', JSON.stringify(process.env))
const grand = cp.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
fs.writeFileSync('grand.pid', String(grand.pid))
http.createServer((req, res) => res.end('dev-server port=' + process.env.PORT)).listen(Number(process.env.PORT), '127.0.0.1')
`
const IDLE_NODE = `node -e "require('fs').writeFileSync('idle.pid', String(process.pid)); setInterval(() => {}, 1000)"`

const NOOP_INSTALL = { file: process.execPath, args: ['-e', ''] }

let root: string
let store: Store
let service: PlayService
let states: PlayState[]
let counter = 0

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'soma-play-'))
  store = openStore({ home: path.join(root, 'home') })
  service = new PlayService({ store, killGraceMs: 1_000, installCommand: NOOP_INSTALL })
  states = []
  service.onState((state) => states.push(state))
})

afterEach(async () => {
  await service.shutdown()
  store.close()
  await fs.rm(root, { recursive: true, force: true })
  delete process.env.SOMA_TEST_TOKEN
})

async function makeTask(files: Record<string, string>, config?: { command?: string; readyPattern?: string }) {
  const dir = path.join(root, `project-${counter++}`)
  await fs.mkdir(dir, { recursive: true })
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(dir, name), content)
  const project = store.projects.create({ name: path.basename(dir), path: dir, source: 'manual' })
  if (config) store.playConfigs.upsert(project.id, config)
  const task = store.tasks.create({ projectId: project.id, title: 't' })
  return { dir, taskId: task.id }
}

const devProject = (extra: Record<string, string> = {}) =>
  ({ 'package.json': JSON.stringify({ scripts: { dev: 'node server.js' } }), 'server.js': SERVER_JS, ...extra })

function waitForState(taskId: string, status: PlayStatus, since = 0): Promise<PlayState> {
  return new Promise((resolve, reject) => {
    const found = states.slice(since).find((s) => s.taskId === taskId && s.status === status)
    if (found) return resolve(found)
    const timer = setTimeout(() => { off(); reject(new Error(`timeout waiting for ${status}; got ${JSON.stringify(states)}`)) }, WAIT_TIMEOUT_MS)
    const off = service.onState((state) => {
      if (state.taskId === taskId && state.status === status) { clearTimeout(timer); off(); resolve(state) }
    })
  })
}

const readText = async (file: string) => (await fs.readFile(file, 'utf8')).trim()
const readPid = async (dir: string, name: string) => Number(await readText(path.join(dir, name)))
const isAlive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const canConnect = (port: number) => new Promise<boolean>((resolve) => {
  const socket = net.connect({ port, host: '127.0.0.1' })
  socket.once('connect', () => { socket.destroy(); resolve(true) })
  socket.once('error', () => resolve(false))
})

/** fetch は URL を正規化して `..` を消してしまうため、生のパスを送れる http.get を使う */
function rawGet(port: number, rawPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: rawPath }, (res) => {
      let body = ''
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    }).on('error', reject)
  })
}

describe('static project (index.html only)', () => {
  it('becomes ready and serves index.html at the returned url', async () => {
    const { taskId } = await makeTask({ 'index.html': '<h1>hello play</h1>' })
    const starting = await service.start(taskId)
    expect(starting.status).toBe('starting')
    const ready = await waitForState(taskId, 'ready')
    expect(ready.url).toBe(`http://127.0.0.1:${ready.port}/`)
    const response = await fetch(ready.url!)
    expect(await response.text()).toBe('<h1>hello play</h1>')
  })

  it('returns 404 for path traversal and never exposes a file outside the dir', async () => {
    const { dir, taskId } = await makeTask({ 'index.html': 'ok' })
    await fs.writeFile(path.join(path.dirname(dir), 'secret.txt'), 'TOP-SECRET')
    await service.start(taskId)
    const { port } = await waitForState(taskId, 'ready')
    for (const rawPath of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/%00', '/a/..%5c..%5csecret.txt']) {
      const result = await rawGet(port!, rawPath)
      expect(result.status, rawPath).toBe(404)
      expect(result.body, rawPath).not.toContain('TOP-SECRET')
    }
  })

  it('returns 404 for a symlink that points outside the dir', async () => {
    const { dir, taskId } = await makeTask({ 'index.html': 'ok' })
    await fs.writeFile(path.join(root, 'outside.txt'), 'OUTSIDE')
    await fs.symlink(path.join(root, 'outside.txt'), path.join(dir, 'link.txt'))
    await service.start(taskId)
    const { port } = await waitForState(taskId, 'ready')
    expect((await rawGet(port!, '/link.txt')).status).toBe(404)
  })

  it('serves a content type by extension and index.html for subdirectories', async () => {
    const { dir, taskId } = await makeTask({ 'index.html': 'root', 'app.js': 'x' })
    await fs.mkdir(path.join(dir, 'sub'))
    await fs.writeFile(path.join(dir, 'sub', 'index.html'), 'sub-index')
    await service.start(taskId)
    const { url } = await waitForState(taskId, 'ready')
    const js = await fetch(`${url}app.js`)
    expect(js.headers.get('content-type')).toContain('text/javascript')
    expect(await (await fetch(`${url}sub/`)).text()).toBe('sub-index')
  })
})

describe('scripts.dev project', () => {
  it('becomes ready with PORT passed to the dev server', async () => {
    const { taskId } = await makeTask(devProject())
    await service.start(taskId)
    const ready = await waitForState(taskId, 'ready')
    expect(await (await fetch(ready.url!)).text()).toBe(`dev-server port=${ready.port}`)
  })

  it('adds --host/--port only when the script mentions vite', async () => {
    const vite = await makeTask({ 'package.json': JSON.stringify({ scripts: { dev: 'vite --open' } }) })
    const plain = await makeTask({ 'package.json': JSON.stringify({ scripts: { dev: 'node server.js' } }) })
    expect(detectPlayCommand(vite.dir)).toEqual({
      kind: 'npm-dev', file: 'npm',
      args: ['run', 'dev', '--', '--host', '127.0.0.1', '--port', '{port}', '--strictPort'],
    })
    expect(detectPlayCommand(plain.dir)).toEqual({ kind: 'npm-dev', file: 'npm', args: ['run', 'dev'] })
  })

  it('does not pass SOMA_* variables to the child', async () => {
    process.env.SOMA_TEST_TOKEN = 'leak-me'
    const { dir, taskId } = await makeTask(devProject())
    await service.start(taskId)
    await waitForState(taskId, 'ready')
    const env = JSON.parse(await readText(path.join(dir, 'env.json'))) as Record<string, string>
    expect(Object.keys(env).filter((key) => key.startsWith('SOMA_'))).toEqual([])
    expect(env.HOST).toBe('127.0.0.1')
    expect(env.BROWSER).toBe('none')
  })
})

describe('multiple tasks', () => {
  it('plays two tasks at once on different ports', async () => {
    const a = await makeTask(devProject())
    const b = await makeTask({ 'index.html': 'b' })
    await Promise.all([service.start(a.taskId), service.start(b.taskId)])
    const [readyA, readyB] = await Promise.all([waitForState(a.taskId, 'ready'), waitForState(b.taskId, 'ready')])
    expect(readyA.port).not.toBe(readyB.port)
    expect(await canConnect(readyA.port!)).toBe(true)
    expect(await canConnect(readyB.port!)).toBe(true)
  })
})

describe('PlayConfig', () => {
  it('prefers config.command over scripts.dev and index.html, and replaces {port}', async () => {
    const custom = `require('http').createServer((q, r) => r.end('custom')).listen(Number(process.argv[2]), '127.0.0.1')`
    const { taskId } = await makeTask(
      devProject({ 'index.html': 'static', 'custom.js': custom }),
      { command: 'node custom.js {port}' },
    )
    await service.start(taskId)
    const ready = await waitForState(taskId, 'ready')
    expect(await (await fetch(ready.url!)).text()).toBe('custom')
  })

  it('becomes ready by readyPattern even if nothing listens on the port', async () => {
    const { taskId } = await makeTask({}, {
      command: `node -e "console.log('READY-XYZ'); setInterval(() => {}, 1000)"`,
      readyPattern: 'READY-XYZ',
    })
    await service.start(taskId)
    expect((await waitForState(taskId, 'ready')).status).toBe('ready')
  })

  it('ignores an invalid readyPattern and falls back to TCP detection', async () => {
    const { taskId } = await makeTask(devProject(), { command: 'node server.js', readyPattern: '(' })
    await service.start(taskId)
    expect((await waitForState(taskId, 'ready')).status).toBe('ready')
  })
})

describe('dependency install', () => {
  const installer = (script: string) => ({ file: process.execPath, args: ['-e', script] })

  it('installs before starting the dev server when node_modules is missing', async () => {
    service = new PlayService({ store, killGraceMs: 1_000, installCommand: installer("require('fs').writeFileSync('installed.txt', 'x')") })
    states = []
    service.onState((state) => states.push(state))
    const { dir, taskId } = await makeTask(devProject())
    await service.start(taskId)
    await waitForState(taskId, 'ready')
    expect(await readText(path.join(dir, 'installed.txt'))).toBe('x')
  })

  it('skips the install when node_modules exists', async () => {
    service = new PlayService({ store, killGraceMs: 1_000, installCommand: installer("require('fs').writeFileSync('installed.txt', 'x')") })
    states = []
    service.onState((state) => states.push(state))
    const { dir, taskId } = await makeTask(devProject())
    await fs.mkdir(path.join(dir, 'node_modules'))
    await service.start(taskId)
    await waitForState(taskId, 'ready')
    await expect(fs.access(path.join(dir, 'installed.txt'))).rejects.toThrow()
  })

  it('reports failed with the install output and never starts the dev server when install fails', async () => {
    service = new PlayService({ store, killGraceMs: 1_000, installCommand: installer("console.error('boom'); process.exit(1)") })
    states = []
    service.onState((state) => states.push(state))
    const { dir, taskId } = await makeTask(devProject())
    await service.start(taskId)
    await waitForState(taskId, 'failed')
    expect(service.getOutput(taskId)).toContain('boom')
    await expect(fs.access(path.join(dir, 'server.pid'))).rejects.toThrow()
  })
})

describe('failures', () => {
  it('reports failed with output when the command exits right away', async () => {
    const { taskId } = await makeTask({}, { command: 'echo boom-output; exit 3' })
    await service.start(taskId)
    await waitForState(taskId, 'failed')
    expect(service.get(taskId).status).toBe('failed')
    expect(service.getOutput(taskId)).toContain('boom-output')
  })

  it('fails on readyTimeoutMs and leaves no child behind', async () => {
    service = new PlayService({ store, readyTimeoutMs: 400, killGraceMs: 1_000 })
    service.onState((state) => states.push(state))
    const { dir, taskId } = await makeTask({}, { command: IDLE_NODE })
    await service.start(taskId)
    await waitForState(taskId, 'failed')
    expect(isAlive(await readPid(dir, 'idle.pid'))).toBe(false)
  })

  it('reports failed when the child is killed from outside after ready', async () => {
    const { dir, taskId } = await makeTask(devProject())
    await service.start(taskId)
    await waitForState(taskId, 'ready')
    process.kill(await readPid(dir, 'server.pid'), 'SIGKILL')
    await waitForState(taskId, 'failed')
    expect(isAlive(await readPid(dir, 'grand.pid'))).toBe(false)
  })

  it('throws PlayStartError for an undetectable project and a missing directory', async () => {
    const empty = await makeTask({})
    await expect(service.start(empty.taskId)).rejects.toBeInstanceOf(PlayStartError)
    await expect(service.start(empty.taskId)).rejects.toThrow('実行コマンドを判定できません')

    const project = store.projects.create({ name: 'gone', path: path.join(root, 'does-not-exist'), source: 'manual' })
    const task = store.tasks.create({ projectId: project.id, title: 'gone' })
    await expect(service.start(task.id)).rejects.toBeInstanceOf(PlayStartError)
  })
})

describe('stop / restart / shutdown', () => {
  it('stop kills the process group including grandchildren and closes the port', async () => {
    const { dir, taskId } = await makeTask(devProject())
    await service.start(taskId)
    const { port } = await waitForState(taskId, 'ready')
    const serverPid = await readPid(dir, 'server.pid')
    const grandPid = await readPid(dir, 'grand.pid')
    expect((await service.stop(taskId)).status).toBe('stopped')
    expect(isAlive(serverPid)).toBe(false)
    expect(isAlive(grandPid)).toBe(false)
    expect(await canConnect(port!)).toBe(false)
    expect(service.get(taskId)).toEqual({ taskId, status: 'stopped' })
  })

  it('restarts on a second start and leaves no old process', async () => {
    const { dir, taskId } = await makeTask(devProject())
    await service.start(taskId)
    const first = await waitForState(taskId, 'ready')
    const oldServer = await readPid(dir, 'server.pid')
    const oldGrand = await readPid(dir, 'grand.pid')
    const mark = states.length
    await service.start(taskId)
    const second = await waitForState(taskId, 'ready', mark)
    expect(isAlive(oldServer)).toBe(false)
    expect(isAlive(oldGrand)).toBe(false)
    expect(await canConnect(first.port!)).toBe(false)
    expect(await canConnect(second.port!)).toBe(true)
  })

  it('shutdown stops everything and refuses later starts', async () => {
    const a = await makeTask(devProject())
    const b = await makeTask({ 'index.html': 'b' })
    await service.start(a.taskId)
    await service.start(b.taskId)
    const [readyA, readyB] = await Promise.all([waitForState(a.taskId, 'ready'), waitForState(b.taskId, 'ready')])
    const grandPid = await readPid(a.dir, 'grand.pid')
    await service.shutdown()
    expect(isAlive(grandPid)).toBe(false)
    expect(await canConnect(readyA.port!)).toBe(false)
    expect(await canConnect(readyB.port!)).toBe(false)
    expect((await service.start(a.taskId)).status).toBe('stopped')
    expect(await canConnect(readyA.port!)).toBe(false)
  })
})
