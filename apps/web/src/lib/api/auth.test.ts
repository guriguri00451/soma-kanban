import { afterEach, describe, expect, it, vi } from 'vitest'
import { API_PATHS } from '@soma-kanban/shared'
import {
  createAuthSession,
  MESSAGE_NO_CODE,
  MESSAGE_NO_CODE_DEV,
  MESSAGE_SERVER_RESTARTED,
  MESSAGE_SERVER_RESTARTED_DEV,
  SESSION_TOKEN_STORAGE_KEY,
} from './auth.svelte'

const SECRET = 'session-token-SECRET'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => void data.set(key, value)),
    removeItem: vi.fn((key: string) => void data.delete(key)),
  }
}

const OLD_TOKEN = 'a'.repeat(64)
const NEW_TOKEN = 'b'.repeat(64)

/** window の代わり。storage イベントを手で発火できる */
function fakeWindow() {
  const listeners: ((event: Event) => void)[] = []
  return {
    addEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
      if (type === 'storage') listeners.push(listener)
    }),
    dispatchStorage(init: { key: string | null; newValue: string | null }) {
      for (const listener of listeners) listener(init as unknown as Event)
    },
  }
}

function setup(
  over: {
    hash?: string
    fetch?: typeof fetch
    storage?: ReturnType<typeof memoryStorage>
    isDev?: boolean
  } = {},
) {
  const calls: string[] = []
  const fetchMock = vi.fn(over.fetch ?? (async () => json({ token: SECRET })))
  const tracked = ((...args: Parameters<typeof fetch>) => {
    calls.push('fetch')
    return fetchMock(...args)
  }) as typeof fetch
  const location = { hash: over.hash ?? '', pathname: '/app', search: '?x=1' }
  // 実ブラウザ同様、replaceState 後はフラグメントが無くなる
  const replaceState = vi.fn(() => {
    calls.push('replaceState')
    location.hash = ''
  })
  const storage = over.storage ?? memoryStorage()
  const eventTarget = fakeWindow()
  const onRecovered = vi.fn()
  const auth = createAuthSession({
    fetch: tracked,
    storage,
    location,
    history: { replaceState },
    // 既存の文言テストは本番の文言で書いてある。dev の文言は個別に isDev: true で確かめる
    isDev: over.isDev ?? false,
    eventTarget,
    onRecovered,
  })
  return { auth, calls, fetchMock, replaceState, storage, eventTarget, onRecovered }
}

describe('AuthSession.init', () => {
  afterEach(() => vi.restoreAllMocks())

  it('removes the fragment before the exchange request, then stores the token and becomes ready', async () => {
    const { auth, calls, replaceState, storage, fetchMock } = setup({ hash: '#code=abc' })

    await auth.init()

    expect(calls).toEqual(['replaceState', 'fetch'])
    expect(replaceState).toHaveBeenCalledWith(null, '', '/app?x=1')
    expect(fetchMock.mock.calls[0]![0]).toBe(API_PATHS.authExchange)
    expect((fetchMock.mock.calls[0]![1] as RequestInit).body).toBe('{"code":"abc"}')
    expect(storage.setItem).toHaveBeenCalledWith(SESSION_TOKEN_STORAGE_KEY, SECRET)
    expect(auth.status).toBe('ready')
    expect(auth.getToken()).toBe(SECRET)
  })

  it('uses the stored token when there is no code', async () => {
    const { auth, fetchMock } = setup({ storage: memoryStorage({ [SESSION_TOKEN_STORAGE_KEY]: 'stored' }) })

    await auth.init()

    expect(auth.status).toBe('ready')
    expect(auth.getToken()).toBe('stored')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('is unauthenticated with guidance when there is neither code nor token', async () => {
    const { auth } = setup()

    await auth.init()

    expect(auth.status).toBe('unauthenticated')
    expect(auth.message).toBe(MESSAGE_NO_CODE)
  })

  it('is unauthenticated and stores nothing when the exchange returns 401', async () => {
    const { auth, storage } = setup({
      hash: '#code=used',
      fetch: async () => json({ error: { code: 'unauthorized', message: 'used' } }, 401),
    })

    await auth.init()

    expect(auth.status).toBe('unauthenticated')
    expect(auth.message).toContain('npm start')
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(auth.getToken()).toBeUndefined()
  })

  it('stays retryable on a network error and reuses the already-removed code', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(json({ token: SECRET }))
    const { auth, replaceState } = setup({ hash: '#code=abc', fetch: fetchMock })

    await auth.init()
    expect(auth.status).not.toBe('unauthenticated')
    expect(auth.message).toContain('Failed to fetch')

    await auth.init()
    expect(auth.status).toBe('ready')
    expect((fetchMock.mock.calls[1]![1] as RequestInit).body).toBe('{"code":"abc"}')
    expect(replaceState).toHaveBeenCalledTimes(1)
  })

  it('works in memory only when localStorage throws, with a one-line notice', async () => {
    const storage = {
      getItem: vi.fn(() => {
        throw new Error('denied')
      }),
      setItem: vi.fn(() => {
        throw new Error('denied')
      }),
      removeItem: vi.fn(() => {
        throw new Error('denied')
      }),
    }
    const { auth } = setup({ hash: '#code=abc', storage })

    await auth.init()
    expect(auth.status).toBe('ready')
    expect(auth.getToken()).toBe(SECRET)
    expect(auth.message).toContain('localStorage')

    expect(() => auth.clear()).not.toThrow()
    expect(auth.status).toBe('unauthenticated')
  })

  it('never puts the token into messages or console output', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    )
    const ready = setup({ hash: '#code=abc' })
    await ready.auth.init()
    ready.auth.clear()
    const failed = setup({ hash: '#code=abc', fetch: async () => json({ token: SECRET }, 500) })
    await failed.auth.init()

    for (const message of [ready.auth.message, failed.auth.message]) expect(message ?? '').not.toContain(SECRET)
    expect(JSON.stringify(spies.map((spy) => spy.mock.calls))).not.toContain(SECRET)
  })
})

describe('AuthSession.clear', () => {
  it('drops the token from memory and storage', async () => {
    const { auth, storage } = setup({ storage: memoryStorage({ [SESSION_TOKEN_STORAGE_KEY]: 'stored' }) })
    await auth.init()

    auth.clear({ reason: 'expired' })

    expect(storage.removeItem).toHaveBeenCalledWith(SESSION_TOKEN_STORAGE_KEY)
    expect(auth.getToken()).toBeUndefined()
    expect(auth.status).toBe('unauthenticated')
    expect(auth.message).toBe('expired')
  })
})

describe('AuthSession.handleUnauthorized', () => {
  async function readyWith(token: string, isDev = false) {
    const ctx = setup({ storage: memoryStorage({ [SESSION_TOKEN_STORAGE_KEY]: token }), isDev })
    await ctx.auth.init()
    return ctx
  }

  it('drops the stored token and shows the restart notice when the stored value is the rejected token', async () => {
    const { auth, storage } = await readyWith(OLD_TOKEN)

    auth.handleUnauthorized(OLD_TOKEN)

    expect(storage.getItem(SESSION_TOKEN_STORAGE_KEY)).toBeNull()
    expect(auth.status).toBe('unauthenticated')
    expect(auth.message).toBe(MESSAGE_SERVER_RESTARTED)
  })

  // 新しいタブが先に交換を終えていた競合の回帰テスト
  it('keeps a newer stored token and recovers at once when another tab already stored it', async () => {
    const { auth, storage, onRecovered } = await readyWith(OLD_TOKEN)
    storage.setItem(SESSION_TOKEN_STORAGE_KEY, NEW_TOKEN)

    auth.handleUnauthorized(OLD_TOKEN)

    expect(storage.getItem(SESSION_TOKEN_STORAGE_KEY)).toBe(NEW_TOKEN)
    expect(onRecovered).toHaveBeenCalledTimes(1)
  })

  it('does not recover at once when the stored value is still the rejected token because removal failed', async () => {
    const storage = memoryStorage({ [SESSION_TOKEN_STORAGE_KEY]: OLD_TOKEN })
    storage.removeItem.mockImplementation(() => {
      throw new Error('denied')
    })
    const { auth, onRecovered } = setup({ storage })
    await auth.init()

    auth.handleUnauthorized(OLD_TOKEN)

    expect(onRecovered).not.toHaveBeenCalled()
  })

  it('recovers on a storage event with the session key and a well-formed token', async () => {
    const { auth, eventTarget, onRecovered } = await readyWith(OLD_TOKEN)
    auth.handleUnauthorized(OLD_TOKEN)

    eventTarget.dispatchStorage({ key: SESSION_TOKEN_STORAGE_KEY, newValue: NEW_TOKEN })

    expect(onRecovered).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['another key', { key: 'other', newValue: NEW_TOKEN }],
    ['a malformed value', { key: SESSION_TOKEN_STORAGE_KEY, newValue: 'not-a-token' }],
    ['an uppercase value', { key: SESSION_TOKEN_STORAGE_KEY, newValue: NEW_TOKEN.toUpperCase() }],
    ['a removal (newValue null)', { key: SESSION_TOKEN_STORAGE_KEY, newValue: null }],
    ['a clear() of the whole storage (key null)', { key: null, newValue: null }],
  ])('ignores a storage event with %s', async (_label, event) => {
    const { auth, eventTarget, onRecovered } = await readyWith(OLD_TOKEN)
    auth.handleUnauthorized(OLD_TOKEN)

    eventTarget.dispatchStorage(event)

    expect(onRecovered).not.toHaveBeenCalled()
  })

  it('subscribes to storage events only once across repeated 401s', async () => {
    const { auth, eventTarget } = await readyWith(OLD_TOKEN)

    auth.handleUnauthorized(OLD_TOKEN)
    auth.handleUnauthorized(undefined)
    auth.handleUnauthorized(undefined)

    expect(eventTarget.addEventListener).toHaveBeenCalledTimes(1)
  })

  it('does not listen for storage events before any 401', async () => {
    const { eventTarget } = await readyWith(OLD_TOKEN)

    expect(eventTarget.addEventListener).not.toHaveBeenCalled()
  })

  it('does nothing for a 401 of a request sent with an older token after a newer one is held', async () => {
    const { auth, storage, onRecovered, eventTarget } = setup({
      hash: '#code=abc',
      fetch: async () => json({ token: NEW_TOKEN }),
    })
    await auth.init()

    auth.handleUnauthorized(OLD_TOKEN)

    expect(auth.status).toBe('ready')
    expect(auth.getToken()).toBe(NEW_TOKEN)
    expect(storage.getItem(SESSION_TOKEN_STORAGE_KEY)).toBe(NEW_TOKEN)
    expect(onRecovered).not.toHaveBeenCalled()
    expect(eventTarget.addEventListener).not.toHaveBeenCalled()
  })
})

describe('AuthSession messages by environment', () => {
  it('uses the dev restart notice on a 401 in dev', async () => {
    const { auth } = setup({ storage: memoryStorage({ [SESSION_TOKEN_STORAGE_KEY]: OLD_TOKEN }), isDev: true })
    await auth.init()

    auth.handleUnauthorized(OLD_TOKEN)

    expect(auth.message).toBe(MESSAGE_SERVER_RESTARTED_DEV)
  })

  it('uses the production restart notice on a 401 in production', async () => {
    const { auth } = setup({ storage: memoryStorage({ [SESSION_TOKEN_STORAGE_KEY]: OLD_TOKEN }), isDev: false })
    await auth.init()

    auth.handleUnauthorized(OLD_TOKEN)

    expect(auth.message).toBe(MESSAGE_SERVER_RESTARTED)
  })

  it('uses the dev no-code notice when there is no code in dev', async () => {
    const { auth } = setup({ isDev: true })

    await auth.init()

    expect(auth.message).toBe(MESSAGE_NO_CODE_DEV)
  })

  it('uses the dev no-code notice when the code has expired in dev', async () => {
    const { auth } = setup({
      hash: '#code=old',
      fetch: async () => json({ error: { code: 'unauthorized', message: 'expired' } }, 401),
      isDev: true,
    })

    await auth.init()

    expect(auth.message).toBe(MESSAGE_NO_CODE_DEV)
  })

  it('keeps the existing production no-code notice', async () => {
    const { auth } = setup({ isDev: false })

    await auth.init()

    expect(auth.message).toBe(
      '起動コードが無い、または期限切れです。`npm start` を実行し直して、表示された URL を開いてください',
    )
  })
})
