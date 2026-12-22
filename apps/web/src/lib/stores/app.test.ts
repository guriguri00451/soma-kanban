import { describe, expect, it, vi } from 'vitest'
import { API_PATHS } from '@soma-kanban/shared'
import { SESSION_TOKEN_STORAGE_KEY } from '../api/auth.svelte'
import { createApp } from './index'

const OLD_TOKEN = 'a'.repeat(64)

function memoryStorage(initial: Record<string, string>) {
  const data = new Map(Object.entries(initial))
  return {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => void data.set(key, value)),
    removeItem: vi.fn((key: string) => void data.delete(key)),
  }
}

describe('createApp', () => {
  it('handles a 401 of the WS ticket request only once (via the api, not the ws)', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      expect(input).toBe(API_PATHS.authWsTicket)
      return new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'restarted' } }), { status: 401 })
    })
    const storage = memoryStorage({ [SESSION_TOKEN_STORAGE_KEY]: OLD_TOKEN })
    const app = createApp({
      fetch: fetchMock,
      storage,
      location: { hash: '', pathname: '/', search: '' },
      history: { replaceState: vi.fn() },
      isDev: false,
      eventTarget: { addEventListener: vi.fn() },
      onRecovered: vi.fn(),
    })
    const handleUnauthorized = vi.spyOn(app.auth, 'handleUnauthorized')

    await app.start()
    await vi.waitFor(() => expect(app.auth.status).toBe('unauthenticated'))

    expect(handleUnauthorized).toHaveBeenCalledTimes(1)
    expect(handleUnauthorized).toHaveBeenCalledWith(OLD_TOKEN)
    expect(storage.removeItem).toHaveBeenCalledTimes(1)
  })
})
