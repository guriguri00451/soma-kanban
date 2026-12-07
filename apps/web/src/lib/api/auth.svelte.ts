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
  /**
   * `rejectedToken` を省略すると今のトークン扱い。保存値は「消そうとしているトークンと同じとき」だけ消す。
   * 別タブがすでに新しいトークンを保存していたら、それを消さないため
   */
  clear(options?: { reason?: string; rejectedToken?: string }): void
  /**
   * API が 401 を返したときに、そのリクエストで送ったトークンを渡して呼ぶ。
   * 別タブが新しいトークンを保存したら（同じオリジンの storage イベント）onRecovered で復帰する
   */
  handleUnauthorized(rejectedToken: string | undefined): void
}

export interface AuthSessionOptions {
  fetch?: typeof fetch
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  location?: Pick<Location, 'hash' | 'pathname' | 'search'>
  history?: Pick<History, 'replaceState'>
  /** 案内文の切り替え。既定は import.meta.env.DEV（本番ビルドでは false） */
  isDev?: boolean
  /** storage イベントを購読する対象。既定は globalThis（window） */
  eventTarget?: Pick<EventTarget, 'addEventListener'>
  /** 別タブで認証されたときの復帰。既定は location.reload() */
  onRecovered?: () => void
}

export const SESSION_TOKEN_STORAGE_KEY = 'soma-kanban:session-token'

export const MESSAGE_NO_CODE =
  '起動コードが無い、または期限切れです。`npm start` を実行し直して、表示された URL を開いてください'
export const MESSAGE_NO_CODE_DEV =
  '起動コードが無い、または期限切れです。`npm run dev` のターミナルに出ている最新の URL を開いてください（120 秒で期限切れ。切れていたら `npm run dev` をやり直してください）'
const MESSAGE_STORAGE_UNAVAILABLE = 'localStorage が使えないため、ログイン状態はリロードで失われます'
export const MESSAGE_SERVER_RESTARTED =
  'サーバが再起動しました。新しく開いたタブで認証されると、この画面も自動で戻ります。開かなかったら、`npm start` を実行し直して表示された URL を開いてください'
export const MESSAGE_SERVER_RESTARTED_DEV =
  '開発サーバが新しく起動しました。新しく開いたタブで認証されると、この画面も自動で戻ります。タブが開かなかったら、`npm run dev` のターミナルに出ている URL を開いてください'

// サーバのセッショントークンは 32 バイトの hex。形の違う値（他の用途の書き込み等）で reload しないため
const SESSION_TOKEN_PATTERN = /^[0-9a-f]{64}$/

const isSessionTokenFormat = (value: string | null | undefined): value is string =>
  typeof value === 'string' && SESSION_TOKEN_PATTERN.test(value)

function readLaunchCode(hash: string): string | null {
  const code = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash).get(LAUNCH_CODE_FRAGMENT_KEY)
  return code ? code : null
}

export function createAuthSession(options: AuthSessionOptions = {}): AuthSession {
  // 呼び出し時に globalThis を引く（テストでの差し替えと、import 時に未定義の環境のため）
  const getLocation = () => options.location ?? globalThis.location
  const getHistory = () => options.history ?? globalThis.history
  const isDev = options.isDev ?? import.meta.env.DEV
  const noCodeMessage = isDev ? MESSAGE_NO_CODE_DEV : MESSAGE_NO_CODE
  const restartedMessage = isDev ? MESSAGE_SERVER_RESTARTED_DEV : MESSAGE_SERVER_RESTARTED
  const recover = options.onRecovered ?? (() => globalThis.location.reload())
  const api = createApiClient({
    fetch: options.fetch ?? ((input, init) => globalThis.fetch(input, init)),
  })

  let status = $state<AuthStatus>('checking')
  let message = $state<string | null>(null)
  let token: string | undefined
  // フラグメントは先に消すので、交換がネットワークエラーで失敗したときの再試行用にメモリへ残す
  let pendingCode: string | null = null
  let isListeningForRecovery = false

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

  /** 保存値が `expected` のときだけ消す。別タブが入れた新しいトークンを消さないため */
  function removeStoredIfMatches(expected: string | undefined): void {
    try {
      const storage = getStorage()
      if (!storage) return
      if (expected === undefined || storage.getItem(SESSION_TOKEN_STORAGE_KEY) !== expected) return
      storage.removeItem(SESSION_TOKEN_STORAGE_KEY)
    } catch {
      // 消せないときもメモリ上のトークンは捨てているので、認証状態は壊れない
    }
  }

  // 受け口は同じオリジンの storage イベントだけ。postMessage 等は他オリジン（iframe の Play ページ等）からも届くので使わない
  function listenForRecovery(): void {
    if (isListeningForRecovery) return
    isListeningForRecovery = true
    const target = options.eventTarget ?? globalThis
    target.addEventListener('storage', (event) => {
      const { key, newValue } = event as StorageEvent
      if (key !== SESSION_TOKEN_STORAGE_KEY || !isSessionTokenFormat(newValue)) return
      recover()
    })
  }

  async function exchange(code: string): Promise<void> {
    try {
      token = await api.exchangeCode(code)
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        pendingCode = null
        status = 'unauthenticated'
        message = noCodeMessage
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

  function clear({ reason, rejectedToken = token }: { reason?: string; rejectedToken?: string } = {}): void {
    token = undefined
    pendingCode = null
    removeStoredIfMatches(rejectedToken)
    status = 'unauthenticated'
    message = reason ?? noCodeMessage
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
      message = stored.isStorageAvailable ? noCodeMessage : `${noCodeMessage}（${MESSAGE_STORAGE_UNAVAILABLE}）`
    },
    clear,
    handleUnauthorized(rejectedToken) {
      // 古いトークンで送ったリクエストの 401 が、新しいトークンを持った後に届いた
      if (rejectedToken !== token) return
      clear({ reason: restartedMessage, rejectedToken })
      // 新しいタブの方が先に交換を終えていた（storage イベントはもう来ない）。
      // 消せずに残った 401 のトークン自体は除く（reload を繰り返さないため）
      const stored = loadStored().value
      if (stored !== rejectedToken && isSessionTokenFormat(stored)) {
        recover()
        return
      }
      listenForRecovery()
    },
  }
}
