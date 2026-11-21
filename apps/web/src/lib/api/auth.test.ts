import { afterEach, describe, expect, it, vi } from 'vitest'
import { API_PATHS } from '@soma-kanban/shared'
import { createAuthSession, MESSAGE_NO_CODE, SESSION_TOKEN_STORAGE_KEY } from './auth.svelte'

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

function setup(over: { hash?: string; fetch?: typeof fetch; storage?: ReturnType<typeof memoryStorage> } = {}) {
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
  const auth = createAuthSession({
    fetch: tracked,
    storage,
    location,
    history: { replaceState },
  })
  return { auth, calls, fetchMock, replaceState, storage }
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

    auth.clear('expired')

    expect(storage.removeItem).toHaveBeenCalledWith(SESSION_TOKEN_STORAGE_KEY)
    expect(auth.getToken()).toBeUndefined()
    expect(auth.status).toBe('unauthenticated')
    expect(auth.message).toBe('expired')
  })
})
