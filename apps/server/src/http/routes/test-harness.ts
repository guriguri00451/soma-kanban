import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ServerMessage } from '@soma-kanban/shared'
import { createApp } from '../app.js'
import { createAuthContext, type AuthContext } from '../security/auth.js'
import { createServices, type AppServices, type CreateServicesOptions } from '../../services.js'
import { openStore } from '../../store/index.js'

export const TOKEN = 'a'.repeat(64)
export const PORT = 4317
const ORIGIN = `http://127.0.0.1:${PORT}`
const EVENT_TIMEOUT_MS = 10_000

export interface ApiResult {
  status: number
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any
  headers: Headers
  /** 画像など本文のバイト列そのまま */
  bytes: Buffer
}

export interface RequestOptions {
  /** オブジェクトは JSON にして送る。文字列・Buffer はそのまま送る */
  body?: unknown
  token?: string | null
  contentType?: string | null
  headers?: Record<string, string>
}

export interface Harness {
  root: string
  auth: AuthContext
  services: AppServices
  app: ReturnType<typeof createApp>
  /** 流れた順の全イベント */
  events: ServerMessage[]
  call(method: string, urlPath: string, options?: RequestOptions): Promise<ApiResult>
  /** これまでに流れたものも含めて、条件に合う最初のイベントを待つ（固定待ちは使わない） */
  waitForEvent<T extends ServerMessage>(predicate: (message: ServerMessage) => message is T): Promise<T>
  waitForEvent(predicate: (message: ServerMessage) => boolean): Promise<ServerMessage>
  close(): Promise<void>
}

export function gitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
}

export function useIsolatedGit(): void {
  process.env.GIT_CONFIG_GLOBAL = '/dev/null'
  process.env.GIT_CONFIG_NOSYSTEM = '1'
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
    cwd, encoding: 'utf8', env: gitEnv(),
  }).trim()
}

export function initRepo(dir: string, options: { commit?: boolean; files?: Record<string, string> } = {}): string {
  fs.mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  if (options.commit === false) return dir
  for (const [name, content] of Object.entries(options.files ?? { 'a.txt': 'a\n' })) {
    fs.writeFileSync(path.join(dir, name), content)
  }
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'init')
  return dir
}

export function createHarness(options: Pick<CreateServicesOptions, 'reviewOptions' | 'captureLauncher' | 'feedbackLaunchTiming' | 'autoRunLaunchTiming' | 'orchestrationLaunchTiming' | 'runAgent' | 'githubRunners'> = {}): Harness {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'soma-routes-')))
  const store = openStore({ home: path.join(root, 'home') })
  const auth = createAuthContext({ token: TOKEN, port: PORT })
  const services = createServices({ store, auth, serverUrl: ORIGIN, enableMacNotification: false, ...options })
  const app = createApp({ token: TOKEN, port: PORT, auth, services })
  const events: ServerMessage[] = []
  services.events.subscribe((message) => events.push(message))

  return {
    root, auth, services, app, events,
    async call(method, urlPath, options = {}) {
      const headers: Record<string, string> = { Host: `127.0.0.1:${PORT}`, ...options.headers }
      const token = options.token === undefined ? TOKEN : options.token
      if (token !== null) headers.Authorization = `Bearer ${token}`
      const hasBody = options.body !== undefined && method !== 'GET' && method !== 'HEAD'
      const contentType = options.contentType === undefined ? 'application/json' : options.contentType
      if (hasBody && contentType !== null) headers['Content-Type'] = contentType
      const body = !hasBody ? undefined
        : Buffer.isBuffer(options.body) ? new Uint8Array(options.body)
        : typeof options.body === 'string' ? options.body : JSON.stringify(options.body)
      const res = await app.request(`${ORIGIN}${urlPath}`, { method, headers, body })
      const bytes = Buffer.from(await res.arrayBuffer())
      const text = bytes.toString('utf8')
      let parsed: unknown
      try { parsed = text === '' ? undefined : JSON.parse(text) } catch { parsed = text }
      return { status: res.status, body: parsed, headers: res.headers, bytes }
    },
    waitForEvent(predicate: (message: ServerMessage) => boolean): Promise<ServerMessage> {
      const past = events.find(predicate)
      if (past) return Promise.resolve(past)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          unsubscribe()
          reject(new Error('timed out waiting for an event'))
        }, EVENT_TIMEOUT_MS)
        const unsubscribe = services.events.subscribe((message) => {
          if (!predicate(message)) return
          clearTimeout(timer)
          unsubscribe()
          resolve(message)
        })
      })
    },
    async close() {
      await services.shutdown()
      fs.rmSync(root, { recursive: true, force: true })
    },
  }
}

/** 指定の秒数だけ生きて、起動したことを出力する `node -e` のプリセット引数 */
export const LONG_RUNNING_SCRIPT = "console.log('ready'); setInterval(() => {}, 1000)"
export const QUICK_SCRIPT = "console.log('hello-from-session')"

export const nodePreset = (script: string) => ({
  name: 'node',
  command: process.execPath,
  args: ['-e', script],
  env: {},
})
