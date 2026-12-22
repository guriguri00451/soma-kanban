import { randomBytes } from 'node:crypto'
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync,
} from 'node:fs'
import path from 'node:path'

export const DEV_RUN_ID_ENV = 'SOMA_KANBAN_DEV_RUN_ID'
export const DEV_AUTH_DIR_NAME = 'dev-auth'
export const DEV_AUTH_STATE_FILE_NAME = 'state.json'
export const MAX_PERSISTED_SESSIONS = 32
export const MAX_STATE_FILE_BYTES = 64 * 1024

const STATE_VERSION = 1
const RUN_ID_PATTERN = /^[0-9a-f]{32}$/
const DIGEST_PATTERN = /^[0-9a-f]{64}$/
const GROUP_OTHER_PERMISSION_BITS = 0o077

export type Warn = (message: string) => void

export interface DevRun { runId: string }

export interface PersistedSession { digest: string; expiresAt: number }

export interface DevAuthState {
  /** この run で初めての起動か（false なら tsx watch の再起動） */
  readonly isFirstLaunchOfRun: boolean
  readonly restoredSessions: readonly PersistedSession[]
  recordSession(digest: string, expiresAt: number): void
}

export interface OpenDevAuthStateOptions {
  home: string
  runId: string
  now?: () => number
  warn?: Warn
}

interface StateFile { version: number; runId: string; sessions: PersistedSession[] }

/**
 * dev（ルートの `npm run dev`）として動いているか。本番では他の環境変数に関わらず必ず null。
 * 「どのオリジンを許すか」とは別の関心なので SOMA_KANBAN_DEV_ORIGINS は見ない
 */
export function resolveDevRun(env: NodeJS.ProcessEnv, warn: Warn = console.warn): DevRun | null {
  const runId = env[DEV_RUN_ID_ENV]
  if (env.NODE_ENV === 'production') {
    if (runId) warn(`${DEV_RUN_ID_ENV} is ignored in production`)
    return null
  }
  if (runId === undefined || !RUN_ID_PATTERN.test(runId)) return null
  return { runId }
}

/**
 * dev の再起動をまたいでセッションを引き継ぐための状態。ディスクにはダイジェストしか置かない。
 * どこで失敗しても例外を外へ出さず、警告して memory-only（毎回 1 回目扱い・保存なし）に落ちる
 */
export function openDevAuthState(options: OpenDevAuthStateOptions): DevAuthState {
  const now = options.now ?? Date.now
  const warn = options.warn ?? console.warn
  const dir = path.join(options.home, DEV_AUTH_DIR_NAME)
  const statePath = path.join(dir, DEV_AUTH_STATE_FILE_NAME)

  const dirProblem = prepareDirectory(dir)
  if (dirProblem !== null) {
    warn(`dev auth persistence disabled (${dirProblem}); sessions will not survive restarts`)
    return { isFirstLaunchOfRun: true, restoredSessions: [], recordSession: () => {} }
  }

  const loaded = readState(statePath, warn)
  const isFirstLaunchOfRun = loaded === null || loaded.runId !== options.runId
  // run ID が違えば、前回の npm run dev のトークンは全部失効させる
  let sessions = isFirstLaunchOfRun ? [] : dropExpired(loaded.sessions, now())

  const persist = (): void => writeState(dir, statePath, { version: STATE_VERSION, runId: options.runId, sessions }, warn)
  // 開く前に書く。書けなかったら次の再起動でもまた開くだけ（今の動きに戻る）
  if (isFirstLaunchOfRun) persist()

  return {
    isFirstLaunchOfRun,
    restoredSessions: [...sessions],
    recordSession(digest, expiresAt) {
      sessions = dropExpired([...sessions, { digest, expiresAt }], now()).slice(-MAX_PERSISTED_SESSIONS)
      persist()
    },
  }
}

function dropExpired(sessions: readonly PersistedSession[], current: number): PersistedSession[] {
  return sessions.filter((session) => session.expiresAt > current)
}

/** 問題があれば理由のコードを返す。chmod で直さないのは、誰かが先に作った場所かもしれないため */
function prepareDirectory(dir: string): string | null {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const stats = lstatSync(dir)
    if (stats.isSymbolicLink()) return 'dir-symlink'
    if (!stats.isDirectory()) return 'dir-not-directory'
    if (stats.uid !== process.getuid?.()) return 'dir-not-owner'
    if ((stats.mode & GROUP_OTHER_PERMISSION_BITS) !== 0) return 'dir-bad-mode'
    return null
  } catch (error) {
    return errorCode(error)
  }
}

function readState(statePath: string, warn: Warn): StateFile | null {
  let fd: number
  try {
    // O_NOFOLLOW: symlink なら ELOOP で失敗させ、リンク先を読まない
    fd = openSync(statePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    const code = errorCode(error)
    if (code !== 'ENOENT') warn(`dev auth state ignored (${code})`)
    return null
  }
  try {
    const problem = checkStateFileStats(fd)
    if (problem !== null) {
      warn(`dev auth state ignored (${problem})`)
      return null
    }
    const parsed = parseState(readFileSync(fd, 'utf8'))
    // 中身は出さない（ダイジェストを含むため）。理由だけ伝える
    if (parsed === null) warn('dev auth state ignored (bad-content)')
    return parsed
  } catch (error) {
    warn(`dev auth state ignored (${errorCode(error)})`)
    return null
  } finally {
    closeSync(fd)
  }
}

function checkStateFileStats(fd: number): string | null {
  const stats = fstatSync(fd)
  if (!stats.isFile()) return 'not-file'
  if (stats.uid !== process.getuid?.()) return 'not-owner'
  if ((stats.mode & GROUP_OTHER_PERMISSION_BITS) !== 0) return 'bad-mode'
  if (stats.size > MAX_STATE_FILE_BYTES) return 'too-large'
  return null
}

function parseState(text: string): StateFile | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const { version, runId, sessions } = value as Record<string, unknown>
  if (version !== STATE_VERSION || typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) return null
  if (!Array.isArray(sessions) || !sessions.every(isPersistedSession)) return null
  return { version, runId, sessions: sessions.slice(-MAX_PERSISTED_SESSIONS) }
}

function isPersistedSession(value: unknown): value is PersistedSession {
  if (typeof value !== 'object' || value === null) return false
  const { digest, expiresAt } = value as Record<string, unknown>
  return typeof digest === 'string' && DIGEST_PATTERN.test(digest)
    && typeof expiresAt === 'number' && Number.isFinite(expiresAt)
}

function writeState(dir: string, statePath: string, state: StateFile, warn: Warn): void {
  const tmpPath = path.join(dir, `${DEV_AUTH_STATE_FILE_NAME}.${randomBytes(8).toString('hex')}.tmp`)
  try {
    // 'wx' = O_EXCL: 既存のファイルや symlink には書かない。rename は置き換え先の symlink を辿らない
    const fd = openSync(tmpPath, 'wx', 0o600)
    try {
      writeSync(fd, JSON.stringify(state))
    } finally {
      closeSync(fd)
    }
    renameSync(tmpPath, statePath)
  } catch (error) {
    warn(`could not save dev auth state (${errorCode(error)}); the browser may open again on restart`)
    removeQuietly(tmpPath)
  }
}

function removeQuietly(filePath: string): void {
  try {
    unlinkSync(filePath)
  } catch {
    // 作る前に失敗した場合は無いのが正常。残っても中身は検証付きで読むので害はない
  }
}

function errorCode(error: unknown): string {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') return error.code
  return 'unknown-error'
}
