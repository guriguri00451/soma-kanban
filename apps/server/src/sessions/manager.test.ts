import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentPreset, Session } from '@soma-kanban/shared'
import { openStore, type Store } from '../store/index.js'
import {
  SessionManager, SessionNotRunningError, SessionStartError, buildClaudeHooksSettings, seedDefaultPresets,
  type HookTokenIssuer, type PtyFactory, type PtyProcess, type SessionEvent,
} from './index.js'
import { buildAgentRules } from './agent-rules.js'
import { resolveExecutable } from './pty.js'
import { RingBuffer } from './ring-buffer.js'

const WAIT = { timeout: 10_000, interval: 20 }
const SERVER_URL = 'http://127.0.0.1:4317'

class FakeHookTokens implements HookTokenIssuer {
  readonly issued = new Map<string, string>()
  readonly revoked: string[] = []
  issue(sessionId: string): string {
    const token = `hook-${sessionId}`
    this.issued.set(sessionId, token)
    return token
  }
  revoke(sessionId: string): void {
    this.revoked.push(sessionId)
  }
}

let root: string
let store: Store
let manager: SessionManager
let hookTokens: FakeHookTokens
let projectPath: string
let taskId: string

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'soma-sessions-')))
  store = openStore({ home: path.join(root, 'home') })
  projectPath = path.join(root, 'project')
  fs.mkdirSync(projectPath)
  const project = store.projects.create({ name: 'p', path: projectPath, source: 'manual' })
  taskId = store.tasks.create({ projectId: project.id, title: 't' }).id
  hookTokens = new FakeHookTokens()
  manager = new SessionManager({ store, serverUrl: SERVER_URL, hookTokens })
})

afterEach(async () => {
  await manager.shutdown()
  store.close()
  fs.rmSync(root, { recursive: true, force: true })
})

const makePreset = (overrides: Partial<Omit<AgentPreset, 'id'>> = {}): AgentPreset =>
  store.presets.create({ name: 'test', command: process.execPath, args: [], env: {}, ...overrides })

/** `node -e <script>` を起動するプリセット */
const nodePreset = (script: string, extraArgs: string[] = [], env: Record<string, string> = {}) =>
  makePreset({ args: ['-e', script, ...extraArgs], env })

const startNode = (script: string, extraArgs: string[] = [], env: Record<string, string> = {}): Session =>
  manager.start({ taskId, presetId: nodePreset(script, extraArgs, env).id })

/** 起動直後から出力を集める。`start` は同期なので、最初のデータより前に購読できる */
function collect(sessionId: string) {
  let text = ''
  const subscription = manager.subscribe(sessionId, (event) => { if (event.type === 'data') text += event.data })
  return { text: () => subscription.replay + text, unsubscribe: subscription.unsubscribe }
}

const waitForText = (output: { text: () => string }, expected: string) =>
  vi.waitFor(() => { expect(output.text()).toContain(expected) }, WAIT)

const waitForExit = (sessionId: string) =>
  vi.waitFor(() => {
    const session = store.sessions.get(sessionId)
    expect(session?.status).toBe('exited')
    return session!
  }, WAIT)

const KEEP_ALIVE = 'setInterval(() => {}, 1000)'

describe('lifecycle', { timeout: 20_000 }, () => {
  it('delivers output to subscribers and onOutput, and saves exitCode 0 as exited', async () => {
    const outputs: string[] = []
    manager.onOutput((_id, data) => outputs.push(data))
    const session = startNode('console.log("hello-from-child")')
    const output = collect(session.id)

    const exited = await waitForExit(session.id)

    expect(session.status).toBe('running')
    expect(session.pid).toBeGreaterThan(0)
    expect(exited.exitCode).toBe(0)
    expect(output.text()).toContain('hello-from-child')
    expect(outputs.join('')).toContain('hello-from-child')
  })

  it('saves a non-zero exit code', async () => {
    const session = startNode('process.exit(3)')
    expect((await waitForExit(session.id)).exitCode).toBe(3)
  })

  it('notifies status listeners and subscribers when the process exits', async () => {
    const statuses: string[] = []
    manager.onStatus((s) => statuses.push(s.status))
    const events: SessionEvent[] = []
    const session = startNode('setTimeout(() => {}, 300)')
    manager.subscribe(session.id, (event) => events.push(event))

    await waitForExit(session.id)

    expect(statuses).toEqual(['running', 'exited'])
    expect(events.filter((e) => e.type === 'status').map((e) => e.type === 'status' && e.session.status)).toEqual(['exited'])
  })

  it('delivers written input to the child process', async () => {
    const session = startNode(`
      process.stdin.setEncoding('utf8')
      process.stdin.on('data', (d) => { console.log('GOT[' + d.trim() + ']'); process.exit(0) })
    `)
    const output = collect(session.id)
    manager.write(session.id, 'ping-123\n')
    await waitForText(output, 'GOT[ping-123]')
  })

  it('delivers resize to the child process', async () => {
    const session = startNode(`
      process.stdout.on('resize', () => console.log('SIZE=' + process.stdout.columns + 'x' + process.stdout.rows))
      console.log('READY=' + process.stdout.columns + 'x' + process.stdout.rows)
      ${KEEP_ALIVE}
    `)
    const output = collect(session.id)
    await waitForText(output, 'READY=120x30')
    manager.resize(session.id, 100, 40)
    await waitForText(output, 'SIZE=100x40')
  })

  it('stops a running child with SIGHUP and returns the exited session', async () => {
    const session = startNode(`console.log('READY'); ${KEEP_ALIVE}`)
    await waitForText(collect(session.id), 'READY')

    const stopped = await manager.stop(session.id)

    expect(stopped.status).toBe('exited')
    expect(stopped.exitCode).toBe(128 + 1)
  })

  it('escalates to SIGKILL when the child ignores SIGHUP', async () => {
    const session = startNode(`process.on('SIGHUP', () => {}); console.log('READY'); ${KEEP_ALIVE}`)
    await waitForText(collect(session.id), 'READY')

    const stopped = await manager.stop(session.id)

    expect(stopped.exitCode).toBe(128 + 9)
  })

  it('stops every child on shutdown and refuses new sessions afterwards', async () => {
    const first = startNode(`console.log('READY'); ${KEEP_ALIVE}`)
    const second = startNode(`console.log('READY'); ${KEEP_ALIVE}`)
    await waitForText(collect(first.id), 'READY')
    await waitForText(collect(second.id), 'READY')

    await manager.shutdown()

    expect(store.sessions.get(first.id)?.status).toBe('exited')
    expect(store.sessions.get(second.id)?.status).toBe('exited')
    expect(() => startNode('0')).toThrow(SessionStartError)
  })

  it('marks leftover running sessions as orphaned on startup', () => {
    const running = store.sessions.create({ taskId, presetId: makePreset().id })
    store.sessions.updateStatus(running.id, 'running', { pid: 1 })
    const exited = store.sessions.create({ taskId, presetId: makePreset().id })
    store.sessions.updateStatus(exited.id, 'exited', { exitCode: 0 })

    expect(manager.recoverOnStartup()).toBe(1)
    expect(store.sessions.get(running.id)?.status).toBe('orphaned')
    expect(store.sessions.get(exited.id)?.status).toBe('exited')
  })
})

describe('markStatus', { timeout: 20_000 }, () => {
  it('switches between running and waiting and notifies listeners', async () => {
    const statuses: string[] = []
    manager.onStatus((s) => statuses.push(s.status))
    const session = startNode(`console.log('READY'); ${KEEP_ALIVE}`)
    const events: SessionEvent[] = []
    manager.subscribe(session.id, (event) => events.push(event))

    const waiting = manager.markStatus(session.id, 'waiting')

    expect(waiting.status).toBe('waiting')
    expect(store.sessions.get(session.id)?.status).toBe('waiting')
    expect(statuses).toEqual(['running', 'waiting'])
    expect(events).toHaveLength(1)
    expect(() => manager.write(session.id, '')).not.toThrow()
    expect(manager.markStatus(session.id, 'running').status).toBe('running')
  })

  it('rejects an exited or unknown session', async () => {
    const session = startNode('0')
    await waitForExit(session.id)

    expect(() => manager.markStatus(session.id, 'waiting')).toThrow(SessionNotRunningError)
    expect(() => manager.markStatus('nope', 'waiting')).toThrow(SessionNotRunningError)
  })
})

describe('replay and logs', { timeout: 20_000 }, () => {
  it('replays past output to a late subscriber without duplicating later output', async () => {
    const session = startNode(`
      console.log('FIRST')
      process.stdin.once('data', () => { console.log('SECOND'); setTimeout(() => process.exit(0), 100) })
    `)
    await waitForText(collect(session.id), 'FIRST')

    const received: string[] = []
    const { replay } = manager.subscribe(session.id, (event) => { if (event.type === 'data') received.push(event.data) })
    manager.write(session.id, 'go\n')
    await waitForExit(session.id)

    const combined = replay + received.join('')
    expect(replay).toContain('FIRST')
    expect(replay).not.toContain('SECOND')
    expect(combined.match(/FIRST/g)).toHaveLength(1)
    expect(combined.match(/SECOND/g)).toHaveLength(1)
  })

  it('drops the oldest output once the ring buffer limit is exceeded', async () => {
    manager = new SessionManager({ store, serverUrl: SERVER_URL, hookTokens, ringBufferBytes: 1024 })
    const session = startNode(`console.log('HEAD' + 'x'.repeat(5000)); console.log('TAIL'); ${KEEP_ALIVE}`)
    await waitForText(collect(session.id), 'TAIL')

    const { replay, unsubscribe } = manager.subscribe(session.id, () => {})
    unsubscribe()

    expect(Buffer.byteLength(replay)).toBeLessThanOrEqual(1024)
    expect(replay).toContain('TAIL')
    expect(replay).not.toContain('HEAD')
  })

  it('asks a running TUI to redraw by nudging the width and restoring it', async () => {
    const session = startNode(`
      console.log('READY')
      process.stdout.on('resize', () => console.log('COLS=' + process.stdout.columns))
      ${KEEP_ALIVE}
    `)
    const output = collect(session.id)
    await waitForText(output, 'READY')
    manager.resize(session.id, 100, 30)
    await waitForText(output, 'COLS=100')

    manager.requestRepaint(session.id)

    await waitForText(output, 'COLS=99')
    await vi.waitFor(() => { expect(output.text().lastIndexOf('COLS=100')).toBeGreaterThan(output.text().indexOf('COLS=99')) }, WAIT)
  })

  it('persists logs in batches and writes the remainder when the process exits', async () => {
    const lines = 3000
    const session = startNode(`for (let i = 0; i < ${lines}; i++) console.log('line-' + String(i).padStart(5, '0') + '-' + 'y'.repeat(50)); console.log('LAST-LINE')`)

    await waitForExit(session.id)

    const logs = store.logs.list(session.id)
    const joined = logs.map((log) => log.chunk).join('')
    expect(joined).toContain('LAST-LINE')
    expect(joined.match(/line-\d{5}-/g)).toHaveLength(lines)
    // 出力ごとに書かず、64KB ごとにまとめている
    expect(logs.length).toBeLessThan(lines / 10)
    expect(logs.length).toBeGreaterThan(1)
  })

  it('writes small output within the flush interval even while the process keeps running', async () => {
    const session = startNode(`console.log('SMALL'); ${KEEP_ALIVE}`)
    await waitForText(collect(session.id), 'SMALL')

    await vi.waitFor(() => {
      expect(store.logs.list(session.id).map((log) => log.chunk).join('')).toContain('SMALL')
    }, WAIT)
  })

  it('rebuilds the replay of an exited session from the stored logs', async () => {
    const session = startNode(`console.log('PAST-OUTPUT')`)
    await waitForExit(session.id)

    const { replay } = manager.subscribe(session.id, () => {})

    expect(replay).toContain('PAST-OUTPUT')
  })

  it('rejects a subscription to an unknown session', () => {
    expect(() => manager.subscribe('nope', () => {})).toThrow(SessionNotRunningError)
  })
})

describe('RingBuffer', () => {
  it('keeps only the newest bytes and never starts in the middle of a multibyte character', () => {
    const ring = new RingBuffer(10)
    ring.append('あいうえお')
    ring.append('abc')

    const text = ring.toString()

    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(10)
    expect(text.endsWith('abc')).toBe(true)
    expect(text).not.toContain('�')
  })

  it('keeps everything below the limit', () => {
    const ring = new RingBuffer(100)
    ring.append('abc')
    ring.append('def')
    expect(ring.toString()).toBe('abcdef')
  })
})

describe('environment and arguments', { timeout: 20_000 }, () => {
  it('passes SOMA_* variables to the child and does not let the preset override them', async () => {
    const session = startNode(
      `console.log('ENV:' + JSON.stringify({
        id: process.env.SOMA_KANBAN_SESSION_ID, url: process.env.SOMA_KANBAN_URL, token: process.env.SOMA_KANBAN_TOKEN,
        review: process.env.SOMA_REVIEW_DIR, term: process.env.TERM, custom: process.env.CUSTOM_VAR,
      }) + ':END')`,
      [],
      {
        SOMA_KANBAN_SESSION_ID: 'evil-id', SOMA_KANBAN_URL: 'http://evil.example', SOMA_KANBAN_TOKEN: 'evil-token',
        SOMA_REVIEW_DIR: '/evil', TERM: 'dumb', CUSTOM_VAR: 'kept',
      },
    )
    const output = collect(session.id)
    await waitForExit(session.id)

    const json = /ENV:(.*):END/.exec(output.text())?.[1]
    expect(JSON.parse(json!)).toEqual({
      id: session.id, url: SERVER_URL, token: hookTokens.issued.get(session.id),
      review: path.join(projectPath, '.soma', 'review'), term: 'xterm-256color', custom: 'kept',
    })
    expect(fs.statSync(path.join(projectPath, '.soma', 'review')).isDirectory()).toBe(true)
  })

  it('does not pass the parent SOMA_KANBAN_DEV_RUN_ID to the child', async () => {
    const previous = process.env.SOMA_KANBAN_DEV_RUN_ID
    process.env.SOMA_KANBAN_DEV_RUN_ID = 'a'.repeat(32)
    try {
      const session = startNode(`console.log('RUN:' + process.env.SOMA_KANBAN_DEV_RUN_ID + ':END')`)
      const output = collect(session.id)
      await waitForExit(session.id)
      expect(/RUN:(.*):END/.exec(output.text())![1]).toBe('undefined')
    } finally {
      if (previous === undefined) delete process.env.SOMA_KANBAN_DEV_RUN_ID
      else process.env.SOMA_KANBAN_DEV_RUN_ID = previous
    }
  })

  it('passes arguments containing spaces, quotes, semicolons and $() as single arguments without a shell', async () => {
    const hostile = ['a b', `it's "quoted"`, '; echo pwned', '$(echo pwned)', '`echo pwned`', '| cat', '*']
    const session = startNode(`console.log('ARGV:' + JSON.stringify(process.argv.slice(1)) + ':END')`, hostile)
    const output = collect(session.id)
    await waitForExit(session.id)

    const json = /ARGV:(.*):END/.exec(output.text())?.[1]
    expect(JSON.parse(json!)).toEqual(hostile)
  })

  it('runs in the task worktree when it is set, and calls prepareWorkdir with that directory', async () => {
    const worktree = path.join(root, 'worktree')
    fs.mkdirSync(worktree)
    const task = store.tasks.create({ projectId: store.projects.list()[0]!.id, title: 'wt', worktreePath: worktree })
    const prepared: string[] = []
    manager = new SessionManager({ store, serverUrl: SERVER_URL, hookTokens, prepareWorkdir: (cwd) => prepared.push(cwd) })

    const session = manager.start({ taskId: task.id, presetId: nodePreset(`console.log('CWD:' + process.cwd() + ':END')`).id })
    const output = collect(session.id)
    await waitForExit(session.id)

    expect(prepared).toEqual([worktree])
    expect(fs.realpathSync(/CWD:(.*):END/.exec(output.text())![1]!)).toBe(worktree)
  })
})

describe('failures and validation', { timeout: 20_000 }, () => {
  it('returns an exited(127) session with the reason in the replay when the command does not exist', () => {
    const preset = makePreset({ command: 'soma-no-such-command-xyz' })

    const session = manager.start({ taskId, presetId: preset.id })

    expect(session.status).toBe('exited')
    expect(session.exitCode).toBe(127)
    expect(manager.subscribe(session.id, () => {}).replay).toContain('soma-no-such-command-xyz')
    expect(store.logs.list(session.id).map((log) => log.chunk).join('')).toContain('not found')
  })

  it('throws SessionStartError for a missing task, project, preset or cwd', () => {
    const preset = makePreset()
    const missingCwdProject = store.projects.create({ name: 'gone', path: path.join(root, 'gone'), source: 'manual' })
    const missingCwdTask = store.tasks.create({ projectId: missingCwdProject.id, title: 'x' })

    expect(() => manager.start({ taskId: 'nope', presetId: preset.id })).toThrow(SessionStartError)
    expect(() => manager.start({ taskId, presetId: 'nope' })).toThrow(SessionStartError)
    expect(() => manager.start({ taskId: missingCwdTask.id, presetId: preset.id })).toThrow(/working directory/)
    expect(store.sessions.list()).toEqual([])
  })

  it.each([
    ['empty', ''],
    ['blank', '   '],
  ])('throws SessionStartError for a %s command', (_label, command) => {
    const preset = makePreset({ command })
    expect(() => manager.start({ taskId, presetId: preset.id })).toThrow(SessionStartError)
    expect(store.sessions.list()).toEqual([])
  })

  it('throws SessionStartError for a command containing NUL', () => {
    // SQLite は NUL 以降を切り捨てるので、Store を経由せず直接プリセットを返して検証する
    const preset: AgentPreset = { id: 'p', name: 'x', command: `${process.execPath}\0evil`, args: [], env: {} }
    const stubbed = new SessionManager({
      store: { ...store, presets: { ...store.presets, get: () => preset } },
      serverUrl: SERVER_URL, hookTokens,
    })
    expect(() => stubbed.start({ taskId, presetId: 'p' })).toThrow(/NUL/)
  })

  it('throws SessionStartError for NUL in args or env', () => {
    expect(() => manager.start({ taskId, presetId: makePreset({ args: ['a\0b'] }).id })).toThrow(SessionStartError)
    expect(() => manager.start({ taskId, presetId: makePreset({ env: { 'A=B': 'x' } }).id })).toThrow(SessionStartError)
    expect(() => manager.start({ taskId, presetId: makePreset({ env: { A: 'x\0y' } }).id })).toThrow(SessionStartError)
  })

  it('throws RangeError for an out-of-range resize and an oversized write', async () => {
    const session = startNode(`console.log('READY'); ${KEEP_ALIVE}`)
    await waitForText(collect(session.id), 'READY')

    for (const [cols, rows] of [[0, 30], [120, 0], [1001, 30], [120, 1001], [1.5, 30], [Number.NaN, 30]] as const) {
      expect(() => manager.resize(session.id, cols, rows)).toThrow(RangeError)
    }
    expect(() => manager.write(session.id, 'x'.repeat(1024 * 1024 + 1))).toThrow(RangeError)
    expect(() => manager.write(session.id, 123 as unknown as string)).toThrow(TypeError)
    expect(() => manager.resize(session.id, 1, 1000)).not.toThrow()
  })

  it('throws SessionNotRunningError for unknown or exited sessions', async () => {
    const session = startNode('0')
    await waitForExit(session.id)

    for (const id of ['nope', session.id]) {
      expect(() => manager.write(id, 'x')).toThrow(SessionNotRunningError)
      expect(() => manager.resize(id, 80, 24)).toThrow(SessionNotRunningError)
      await expect(manager.stop(id)).rejects.toBeInstanceOf(SessionNotRunningError)
    }
  })
})

describe('Claude Code hooks', { timeout: 20_000 }, () => {
  function fakeFactory() {
    const calls: Array<{ command: string; args: string[] }> = []
    const factory: PtyFactory = (command, args) => {
      calls.push({ command, args })
      let exitListener: Parameters<PtyProcess['onExit']>[0] = () => {}
      const pty: PtyProcess = {
        pid: 4242, onData: () => {}, onExit: (listener) => { exitListener = listener },
        write: () => {}, resize: () => {}, kill: () => exitListener({ exitCode: 0, signal: 1 }),
      }
      return pty
    }
    return { calls, factory }
  }

  it('prepends --settings only for the claude preset', async () => {
    const { calls, factory } = fakeFactory()
    manager = new SessionManager({ store, serverUrl: SERVER_URL, hookTokens, ptyFactory: factory })
    const claude = makePreset({ command: '/opt/bin/claude', args: ['--model', 'x'] })
    const codex = makePreset({ command: 'codex', args: ['--flag'] })
    const claudeLike = makePreset({ command: 'claude-wrapper', args: ['--flag'] })

    manager.start({ taskId, presetId: claude.id })
    manager.start({ taskId, presetId: codex.id })
    manager.start({ taskId, presetId: claudeLike.id })

    expect(calls[0]!.args.slice(0, 1)).toEqual(['--settings'])
    expect(calls[0]!.args.slice(2)).toEqual(['--append-system-prompt', buildAgentRules(store.home, undefined), '--model', 'x'])
    expect(JSON.parse(calls[0]!.args[1]!)).toEqual(JSON.parse(buildClaudeHooksSettings()))
    expect(calls[1]!.args).toEqual(['--flag'])
    expect(calls[2]!.args).toEqual(['--flag'])
    await manager.shutdown()
  })

  it('builds parseable settings with Stop and Notification command hooks', () => {
    const settings = JSON.parse(buildClaudeHooksSettings())

    for (const [event, route] of [['Stop', '/api/hooks/stop'], ['Notification', '/api/hooks/notification']] as const) {
      const hook = settings.hooks[event][0].hooks[0]
      expect(hook.type).toBe('command')
      expect(hook.command).toContain(`"$SOMA_KANBAN_URL${route}"`)
      expect(hook.command).toContain('-m 1')
      expect(hook.command.endsWith('|| true')).toBe(true)
      expect(hook.command).toContain('-o /dev/null')
      // トークンは設定として標準入力から渡す。`-H` の引数に出すと ps で見えてしまう
      expect(hook.command).toContain('-K -')
      expect(hook.command).not.toMatch(/-H\s+"Authorization/)
    }
  })

  const hookCommand = (event: 'Stop' | 'Notification') => JSON.parse(buildClaudeHooksSettings()).hooks[event][0].hooks[0].command as string
  const runHook = (command: string, env: Record<string, string>) =>
    // 親の環境を引き継がない: PATH だけ渡して curl / sh を見つけさせる
    spawnSync('sh', ['-c', command], { env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8', timeout: 5000 })

  it('exits 0 and does nothing when the session id is empty or the server is down', () => {
    expect(runHook(hookCommand('Stop'), { SOMA_KANBAN_URL: 'http://127.0.0.1:1', SOMA_KANBAN_TOKEN: 't' }).status).toBe(0)
    expect(runHook(hookCommand('Stop'), { SOMA_KANBAN_SESSION_ID: 's', SOMA_KANBAN_URL: 'http://127.0.0.1:1', SOMA_KANBAN_TOKEN: 't' }).status).toBe(0)
  })

  /** hook を実際に sh で実行する。spawnSync だと同一プロセスのサーバが応答できずデッドロックするので非同期 */
  const runHookAsync = (command: string, env: Record<string, string>) =>
    new Promise<{ status: number | null; stdout: string }>((resolve) => {
      const child = spawn('sh', ['-c', command], { env: { PATH: process.env.PATH ?? '', ...env } })
      let stdout = ''
      child.stdout.on('data', (chunk) => { stdout += chunk })
      child.on('exit', (status) => resolve({ status, stdout }))
    })

  it('posts the session id with the bearer token to the hook endpoint and prints nothing', async () => {
    const requests: Array<{ url?: string; method?: string; auth?: string; body: string }> = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => { body += chunk })
      req.on('end', () => {
        requests.push({ url: req.url, method: req.method, auth: req.headers.authorization, body })
        // Claude Code が Stop hook の標準出力の JSON を解釈するので、応答が漏れていないことを確認する
        res.end('{"decision":"block","reason":"injected"}')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    try {
      const result = await runHookAsync(hookCommand('Notification'), {
        SOMA_KANBAN_SESSION_ID: 'sess-1', SOMA_KANBAN_URL: `http://127.0.0.1:${port}`, SOMA_KANBAN_TOKEN: 'tok-1',
      })
      expect(result.status).toBe(0)
      expect(result.stdout).toBe('')
      expect(requests).toEqual([
        { url: '/api/hooks/notification', method: 'POST', auth: 'Bearer tok-1', body: '{"sessionId":"sess-1"}' },
      ])
    } finally {
      server.close()
    }
  })

  it('never interprets environment values as shell code or curl config', async () => {
    const pwnedByUrl = path.join(root, 'pwned-url')
    const pwnedByToken = path.join(root, 'pwned-token')
    const pwnedBySession = path.join(root, 'pwned-session')
    const results = await Promise.all(['Stop', 'Notification'].map((event) => runHookAsync(hookCommand(event as 'Stop'), {
      SOMA_KANBAN_SESSION_ID: `s";touch ${pwnedBySession};"`,
      SOMA_KANBAN_URL: `http://127.0.0.1:1;touch ${pwnedByUrl}`,
      // 設定行を増やして別の URL へ送らせる試み
      SOMA_KANBAN_TOKEN: `x$(touch ${pwnedByToken})"\nurl = "http://127.0.0.1:1/evil`,
    })))

    expect(results.map((r) => r.status)).toEqual([0, 0])
    for (const file of [pwnedByUrl, pwnedByToken, pwnedBySession]) expect(fs.existsSync(file)).toBe(false)
  })
})

describe('seedDefaultPresets', () => {
  it('creates Claude Code, Codex and Gemini only when there are no presets', () => {
    expect(seedDefaultPresets(store)).toBe(3)
    expect(store.presets.list().map((p) => p.command).sort()).toEqual(['claude', 'codex', 'gemini'])
    expect(store.presets.list().every((p) => p.args.length === 0 && Object.keys(p.env).length === 0)).toBe(true)

    expect(seedDefaultPresets(store)).toBe(0)
    expect(store.presets.list()).toHaveLength(3)
  })

  it('does nothing when a preset already exists', () => {
    makePreset()
    expect(seedDefaultPresets(store)).toBe(0)
    expect(store.presets.list()).toHaveLength(1)
  })
})

describe('process group cleanup', { timeout: 30_000 }, () => {
  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
      throw error
    }
  }
  const readPid = (file: string) => vi.waitFor(() => {
    const pid = Number(fs.readFileSync(file, 'utf8').trim())
    expect(pid).toBeGreaterThan(0)
    return pid
  }, WAIT)

  /** SIGHUP を無視する孫を作り、親は SIGHUP ですぐ死ぬ（onExit が先に来るケース） */
  const startWithHupIgnoringGrandchild = (pidFile: string, ignoreWith: 'nohup' | 'trap') => {
    const inner = ignoreWith === 'trap'
      ? `trap "" HUP; echo $$ > "$0"; exec sleep 60`
      : `echo $$ > "$0"; exec sleep 60`
    const launcher = ignoreWith === 'nohup' ? `nohup sh -c '${inner}' "$0"` : `sh -c '${inner}' "$0"`
    const script = `${launcher} >/dev/null 2>&1 & echo READY; exec sleep 60`
    const preset = makePreset({ command: '/bin/sh', args: ['-c', script, pidFile] })
    return manager.start({ taskId, presetId: preset.id })
  }

  it.each(['nohup', 'trap'] as const)('stop kills a SIGHUP-ignoring descendant (%s)', async (ignoreWith) => {
    const pidFile = path.join(root, 'grandchild.pid')
    const session = startWithHupIgnoringGrandchild(pidFile, ignoreWith)
    const grandchild = await readPid(pidFile)
    expect(isAlive(grandchild)).toBe(true)

    await manager.stop(session.id)

    await vi.waitFor(() => { expect(isAlive(grandchild)).toBe(false) }, WAIT)
  })

  it('shutdown kills a SIGHUP-ignoring descendant', async () => {
    const pidFile = path.join(root, 'grandchild.pid')
    startWithHupIgnoringGrandchild(pidFile, 'nohup')
    const grandchild = await readPid(pidFile)

    await manager.shutdown()

    await vi.waitFor(() => { expect(isAlive(grandchild)).toBe(false) }, WAIT)
  })
})

describe('hook tokens', { timeout: 20_000 }, () => {
  it('revokes the token when the process exits on its own', async () => {
    const session = startNode('0')
    await waitForExit(session.id)
    expect(hookTokens.revoked).toEqual([session.id])
  })

  it('revokes the token when the session is stopped and on shutdown', async () => {
    const stopped = startNode(`console.log('READY'); ${KEEP_ALIVE}`)
    const shutDown = startNode(`console.log('READY'); ${KEEP_ALIVE}`)
    await waitForText(collect(stopped.id), 'READY')
    await waitForText(collect(shutDown.id), 'READY')

    await manager.stop(stopped.id)
    expect(hookTokens.revoked).toEqual([stopped.id])
    await manager.shutdown()
    expect(hookTokens.revoked).toEqual([stopped.id, shutDown.id])
  })

  it('revokes the token when the start fails', () => {
    const session = manager.start({ taskId, presetId: makePreset({ command: 'soma-no-such-command-xyz' }).id })
    expect(session.status).toBe('exited')
    expect(hookTokens.revoked).toEqual([session.id])
  })

  it('revokes tokens of sessions orphaned on startup', () => {
    const running = store.sessions.create({ taskId, presetId: makePreset().id })
    store.sessions.updateStatus(running.id, 'running', { pid: 1 })
    const exited = store.sessions.create({ taskId, presetId: makePreset().id })
    store.sessions.updateStatus(exited.id, 'exited', { exitCode: 0 })

    manager.recoverOnStartup()

    expect(hookTokens.revoked).toEqual([running.id])
  })

  it('never hands the child anything but the issued token', async () => {
    const session = startNode(`console.log('TOKEN:' + process.env.SOMA_KANBAN_TOKEN + ':END')`, [], { SOMA_KANBAN_TOKEN: 'master' })
    const output = collect(session.id)
    await waitForExit(session.id)
    expect(/TOKEN:(.*):END/.exec(output.text())![1]).toBe(`hook-${session.id}`)
  })
})

describe('log size limit', { timeout: 20_000 }, () => {
  it('stops saving past the limit and records a single notice', async () => {
    manager = new SessionManager({ store, serverUrl: SERVER_URL, hookTokens, logLimitBytes: 100 * 1024 })
    const session = startNode(`for (let i = 0; i < 3000; i++) console.log('x'.repeat(100)); console.log('LAST-LINE')`)
    await waitForExit(session.id)

    const joined = store.logs.list(session.id).map((log) => log.chunk).join('')
    const notice = '[ログが上限(16MB)に達したため、以降は保存されません]'
    expect(Buffer.byteLength(joined)).toBeLessThan(100 * 1024 + 1024)
    expect(joined.split(notice)).toHaveLength(2)
    expect(joined.endsWith(`${notice}\r\n`)).toBe(true)
    expect(joined).not.toContain('LAST-LINE')
  })

  it('keeps logging normally below the limit', async () => {
    const session = startNode(`console.log('SMALL-OUTPUT')`)
    await waitForExit(session.id)
    const joined = store.logs.list(session.id).map((log) => log.chunk).join('')
    expect(joined).toContain('SMALL-OUTPUT')
    expect(joined).not.toContain('上限')
  })
})

describe('command resolution', () => {
  let bin: string

  beforeEach(() => {
    bin = path.join(root, 'bin')
    fs.mkdirSync(bin)
  })
  const makeExecutable = (dir: string, name: string) => {
    const file = path.join(dir, name)
    fs.writeFileSync(file, '#!/bin/sh\n')
    fs.chmodSync(file, 0o755)
    return file
  }

  it('ignores relative PATH entries so a same-named file in the cwd is not chosen', () => {
    makeExecutable(projectPath, 'localcmd')
    for (const pathValue of ['.', '', `.${path.delimiter}`, `bin${path.delimiter}.`]) {
      expect(() => resolveExecutable('localcmd', { PATH: pathValue }, projectPath)).toThrow(/not found/)
    }
  })

  it('uses absolute PATH entries even when relative ones come first', () => {
    const expected = makeExecutable(bin, 'abscmd')
    makeExecutable(projectPath, 'abscmd')
    expect(resolveExecutable('abscmd', { PATH: `.${path.delimiter}${bin}` }, projectPath)).toBe(expected)
  })

  it('resolves a command containing a slash against the cwd without consulting PATH', () => {
    const expected = makeExecutable(projectPath, 'rel')
    expect(resolveExecutable('./rel', { PATH: '' }, projectPath)).toBe(expected)
    expect(resolveExecutable(expected, { PATH: '' }, '/')).toBe(expected)
  })

  it('exits with 127 when only the cwd has the command and PATH is relative', () => {
    makeExecutable(projectPath, 'localcmd')
    const preset = makePreset({ command: 'localcmd', env: { PATH: '.' } })
    expect(manager.start({ taskId, presetId: preset.id }).exitCode).toBe(127)
  })
})

describe('model override', { timeout: 20_000 }, () => {
  function capture() {
    const calls: Array<{ command: string; args: string[] }> = []
    const factory: PtyFactory = (command, args) => {
      calls.push({ command, args })
      let exitListener: Parameters<PtyProcess['onExit']>[0] = () => {}
      return {
        pid: 1, onData: () => {}, onExit: (listener) => { exitListener = listener },
        write: () => {}, resize: () => {}, kill: () => exitListener({ exitCode: 0, signal: 1 }),
      }
    }
    return { calls, factory }
  }
  // --settings と --append-system-prompt の後ろがプリセットの引数
  const userArgs = (args: string[]) => args.slice(4)

  it('appends --model for a claude preset without one', async () => {
    const { calls, factory } = capture()
    manager = new SessionManager({ store, serverUrl: SERVER_URL, hookTokens, ptyFactory: factory })
    manager.start({ taskId, presetId: makePreset({ command: 'claude', args: ['--verbose'] }).id, model: 'opus' })
    expect(userArgs(calls[0]!.args)).toEqual(['--verbose', '--model', 'opus'])
    await manager.shutdown()
  })

  it.each([
    ['separate form', ['--model', 'old', '--verbose']],
    ['equals form', ['--model=old', '--verbose']],
  ])('replaces an existing --model (%s)', async (_name, args) => {
    const { calls, factory } = capture()
    manager = new SessionManager({ store, serverUrl: SERVER_URL, hookTokens, ptyFactory: factory })
    manager.start({ taskId, presetId: makePreset({ command: 'claude', args }).id, model: 'sonnet' })
    expect(userArgs(calls[0]!.args)).toEqual(['--verbose', '--model', 'sonnet'])
    await manager.shutdown()
  })

  it('does not add --model for a non-claude preset', async () => {
    const { calls, factory } = capture()
    manager = new SessionManager({ store, serverUrl: SERVER_URL, hookTokens, ptyFactory: factory })
    manager.start({ taskId, presetId: makePreset({ command: 'codex', args: ['--flag'] }).id, model: 'opus' })
    expect(calls[0]!.args).toEqual(['--flag'])
    await manager.shutdown()
  })

  it.each(['opus; rm -rf /', '--x', 'a b', '', 'a'.repeat(65), '$(id)'])('rejects the invalid model %j with a fixed message and starts nothing', async (model) => {
    const { calls, factory } = capture()
    manager = new SessionManager({ store, serverUrl: SERVER_URL, hookTokens, ptyFactory: factory })
    const presetId = makePreset({ command: 'claude' }).id
    expect(() => manager.start({ taskId, presetId, model })).toThrow('model name is invalid')
    expect(calls).toEqual([])
    await manager.shutdown()
  })
})
