import { ApiError } from '../../lib/api/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMediaUrlLoader } from './media-url.svelte'

interface Deferred {
  path: string
  resolve: (blob: Blob) => void
  reject: (error: unknown) => void
}

let pending: Deferred[]
let created: number
const getBlob = vi.fn((path: string) => new Promise<Blob>((resolve, reject) => pending.push({ path, resolve, reject })))
const loader = (options?: Parameters<typeof createMediaUrlLoader>[1]) => createMediaUrlLoader({ getBlob }, options)
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  pending = []
  created = 0
  getBlob.mockClear()
  URL.createObjectURL = vi.fn(() => `blob:mock-${++created}`)
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => vi.useRealTimers())

async function finishAll(): Promise<void> {
  while (pending.length > 0) {
    pending.shift()!.resolve(new Blob(['x']))
    await settle()
  }
}

describe('createMediaUrlLoader', () => {
  it('fetches the same id once through the authenticated getBlob and shares the result', async () => {
    const media = loader()
    const first = media.get('m-1')
    const second = media.get('m-1')
    expect(second).toBe(first)
    expect(getBlob).toHaveBeenCalledTimes(1)
    expect(getBlob).toHaveBeenCalledWith('/api/media/m-1/file')
    await finishAll()
    expect(first.status).toBe('ready')
    expect(first.url).toBe('blob:mock-1')
    media.get('m-1')
    expect(getBlob).toHaveBeenCalledTimes(1)
  })

  it('runs at most 3 fetches at a time and starts the next as one finishes', async () => {
    const media = loader()
    for (const id of ['a', 'b', 'c', 'd', 'e']) media.get(id)
    expect(getBlob).toHaveBeenCalledTimes(3)
    pending.shift()!.resolve(new Blob(['x']))
    await settle()
    expect(getBlob).toHaveBeenCalledTimes(4)
  })

  it('revokes the oldest URL when a 13th item is cached', async () => {
    const media = loader()
    for (let i = 1; i <= 12; i++) media.get(`m-${i}`)
    await finishAll()
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    media.get('m-13')
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-1')
  })

  it('evicts the least recently used item, not the oldest inserted', async () => {
    const media = loader({ maxEntries: 2 })
    media.get('a')
    media.get('b')
    await finishAll()
    media.get('a') // a を最近使った扱いにする
    media.get('c')
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-2') // b
  })

  it('does not evict an item that a component is still holding', async () => {
    const media = loader({ maxEntries: 1 })
    media.hold('a')
    await finishAll()
    media.get('b')
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    media.release('a')
    media.get('c')
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-1')
  })

  it('does not create a URL for a fetch that finishes after eviction', async () => {
    const media = loader({ maxEntries: 1, maxConcurrent: 5 })
    media.get('a')
    media.get('b') // a を追い出す（取得中）
    await finishAll()
    expect(created).toBe(1)
  })

  it('reports a failure with its message and retries on request', async () => {
    const media = loader()
    const entry = media.get('m-1')
    pending.shift()!.reject(new ApiError('not_found', 404, 'メディアが見つかりません'))
    await settle()
    expect(entry.status).toBe('error')
    expect(entry.error).toBe('メディアが見つかりません')
    media.retry('m-1')
    expect(entry.status).toBe('loading')
    expect(getBlob).toHaveBeenCalledTimes(2)
    await finishAll()
    expect(entry.status).toBe('ready')
  })

  it('revokes every URL on dispose and ignores late results', async () => {
    const media = loader()
    media.get('a')
    media.get('b')
    media.get('late')
    pending.shift()!.resolve(new Blob(['x']))
    pending.shift()!.resolve(new Blob(['x']))
    await settle()
    media.dispose()
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
    pending.shift()!.resolve(new Blob(['x']))
    await settle()
    expect(created).toBe(2)
  })
})
