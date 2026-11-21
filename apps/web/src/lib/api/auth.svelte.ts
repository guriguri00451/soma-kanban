import { LAUNCH_CODE_FRAGMENT_KEY } from '@soma-kanban/shared'
import { ApiError, createApiClient } from './client'

export type AuthStatus = 'checking' | 'ready' | 'unauthenticated'

export interface AuthSession {
  readonly status: AuthStatus
  /** unauthenticated のときは原因と次の操作、checking 中は再試行できる失敗の内容が入る */
  readonly message: string | null
  getToken(): string | undefined
  /** 起動時に 1 回。ネットワークエラーで失敗したときは、再度呼べば同じ起動コードで再試行する */
  init(): Promise<void>
  clear(reason?: string): void
}

export interface AuthSessionOptions {
  fetch?: typeof fetch
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  location?: Pick<Location, 'hash' | 'pathname' | 'search'>
  history?: Pick<History, 'replaceState'>
}

export const SESSION_TOKEN_STORAGE_KEY = 'soma-kanban:session-token'

export const MESSAGE_NO_CODE =
  '起動コードが無い、または期限切れです。`npm start` を実行し直して、表示された URL を開いてください'
const MESSAGE_STORAGE_UNAVAILABLE = 'localStorage が使えないため、ログイン状態はリロードで失われます'
export const MESSAGE_SESSION_EXPIRED =
  '認証が切れました。`npm start` を実行し直して、表示された URL を開いてください'

function readLaunchCode(hash: string): string | null {
  const code = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash).get(LAUNCH_CODE_FRAGMENT_KEY)
  return code ? code : null
}

export function createAuthSession(options: AuthSessionOptions = {}): AuthSession {
  // 呼び出し時に globalThis を引く（テストでの差し替えと、import 時に未定義の環境のため）
  const getLocation = () => options.location ?? globalThis.location
  const getHistory = () => options.history ?? globalThis.history
  const api = createApiClient({
    fetch: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
  })

  let status = $state<AuthStatus>('checking')
  let message = $state<string | null>(null)
  let token: string | undefined
  // フラグメントは先に消すので、交換がネットワークエラーで失敗したときの再試行用にメモリへ残す
  let pendingCode: string | null = null

  function getStorage(): AuthSessionOptions['storage'] | undefined {
    try {
      return options.storage ?? globalThis.localStorage
    } catch {
      return undefined
    }
  }

  /** @returns 保存できたか。失敗してもメモリ上のトークンで動き続ける */
  function persist(value: string): boolean {
    try {
      const storage = getStorage()
      if (!storage) return false
      storage.setItem(SESSION_TOKEN_STORAGE_KEY, value)
      return true
    } catch {
      return false
    }
  }

  function loadStored(): { value: string | null; isStorageAvailable: boolean } {
    try {
      const storage = getStorage()
      if (!storage) return { value: null, isStorageAvailable: false }
      return { value: storage.getItem(SESSION_TOKEN_STORAGE_KEY), isStorageAvailable: true }
    } catch {
      return { value: null, isStorageAvailable: false }
    }
  }

  function removeStored(): void {
    try {
      getStorage()?.removeItem(SESSION_TOKEN_STORAGE_KEY)
    } catch {
      // 消せないときもメモリ上のトークンは捨てているので、認証状態は壊れない
    }
  }

  async function exchange(code: string): Promise<void> {
    try {
      token = await api.exchangeCode(code)
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        pendingCode = null
        status = 'unauthenticated'
        message = MESSAGE_NO_CODE
        return
      }
      // 401 以外は一時的な失敗の可能性があるので、unauthenticated にせず再試行できる状態に留める
      const reason = error instanceof Error ? error.message : String(error)
      status = 'checking'
      message = `起動コードの交換に失敗しました。もう一度試してください（${reason}）`
      return
    }
    pendingCode = null
    const isSaved = persist(token)
    status = 'ready'
    message = isSaved ? null : MESSAGE_STORAGE_UNAVAILABLE
  }

  return {
    get status() {
      return status
    },
    get message() {
      return message
    },
    getToken: () => token,
    async init() {
      status = 'checking'
      message = null

      const location = getLocation()
      const code = readLaunchCode(location.hash)
      if (code !== null) {
        // await より前に消す。履歴・セッション復元に起動コードを残さないため
        getHistory().replaceState(null, '', location.pathname + location.search)
        pendingCode = code
      }
      if (pendingCode !== null) {
        await exchange(pendingCode)
        return
      }

      const stored = loadStored()
      if (stored.value) {
        token = stored.value
        status = 'ready'
        return
      }
      status = 'unauthenticated'
      message = stored.isStorageAvailable ? MESSAGE_NO_CODE : `${MESSAGE_NO_CODE}（${MESSAGE_STORAGE_UNAVAILABLE}）`
    },
    clear(reason) {
      token = undefined
      pendingCode = null
      removeStored()
      status = 'unauthenticated'
      message = reason ?? MESSAGE_NO_CODE
    },
  }
}
