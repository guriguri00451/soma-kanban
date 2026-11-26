import { API_PATHS } from '@soma-kanban/shared'
import type { ApiClient } from '../../lib/api/client'

export type MediaUrlStatus = 'loading' | 'ready' | 'error'

export const MAX_CACHED_URLS = 12
export const MAX_CONCURRENT_FETCHES = 3

class MediaUrlEntry {
  status = $state<MediaUrlStatus>('loading')
  url = $state<string | undefined>()
  error = $state<string | undefined>()
  /** 表示中の部品が掴んでいる数。0 のものだけが追い出しの対象 */
  holders = 0
}

export interface MediaUrlLoader {
  /** 取得を始める（取得済み・取得中なら何もしない）。最近使った扱いになる */
  get(mediaId: string): MediaUrlEntry
  /** 表示中は追い出されないようにする。使い終わったら release する */
  hold(mediaId: string): MediaUrlEntry
  release(mediaId: string): void
  retry(mediaId: string): void
  /** 全部の blob URL を revoke する。パネルを閉じるときに呼ぶ */
  dispose(): void
}

export interface MediaUrlLoaderOptions {
  maxEntries?: number
  maxConcurrent?: number
}

/**
 * `<img>` / `<video>` の src に API の URL を直接入れると Bearer が付かず 401 になるので、
 * getBlob（Bearer 付き）→ createObjectURL で blob URL にして使う。
 */
export function createMediaUrlLoader(
  api: Pick<ApiClient, 'getBlob'>,
  { maxEntries = MAX_CACHED_URLS, maxConcurrent = MAX_CONCURRENT_FETCHES }: MediaUrlLoaderOptions = {},
): MediaUrlLoader {
  // Map の挿入順を LRU の順（先頭が最古）として使う
  const entries = new Map<string, MediaUrlEntry>()
  const waiting: string[] = []
  let activeFetches = 0
  let isDisposed = false

  function discard(mediaId: string, entry: MediaUrlEntry): void {
    entries.delete(mediaId)
    if (entry.url) URL.revokeObjectURL(entry.url)
    entry.url = undefined
    const queued = waiting.indexOf(mediaId)
    if (queued >= 0) waiting.splice(queued, 1)
  }

  function evictOverflow(keepId: string): void {
    // 全部が表示中なら上限を一時的に超える（表示中の画像を壊すより良い）
    for (const [mediaId, entry] of [...entries]) {
      if (entries.size <= maxEntries) return
      if (mediaId !== keepId && entry.holders === 0) discard(mediaId, entry)
    }
  }

  function touch(mediaId: string, entry: MediaUrlEntry): void {
    entries.delete(mediaId)
    entries.set(mediaId, entry)
  }

  async function fetchOne(mediaId: string): Promise<void> {
    const entry = entries.get(mediaId)
    if (!entry) return
    activeFetches++
    try {
      const blob = await api.getBlob(API_PATHS.mediaFile(encodeURIComponent(mediaId)))
      // 待っている間に追い出された・破棄された場合、URL を作ると誰も revoke しない
      if (isDisposed || entries.get(mediaId) !== entry) return
      entry.url = URL.createObjectURL(blob)
      entry.status = 'ready'
    } catch (error) {
      if (isDisposed || entries.get(mediaId) !== entry) return
      entry.error = error instanceof Error ? error.message : String(error)
      entry.status = 'error'
    } finally {
      activeFetches--
      pump()
    }
  }

  function pump(): void {
    while (!isDisposed && activeFetches < maxConcurrent && waiting.length > 0) {
      const next = waiting.shift()!
      void fetchOne(next)
    }
  }

  function enqueue(mediaId: string): void {
    waiting.push(mediaId)
    pump()
  }

  function get(mediaId: string): MediaUrlEntry {
    const existing = entries.get(mediaId)
    if (existing) {
      touch(mediaId, existing)
      return existing
    }
    const entry = new MediaUrlEntry()
    entries.set(mediaId, entry)
    evictOverflow(mediaId)
    enqueue(mediaId)
    return entry
  }

  return {
    get,
    hold(mediaId) {
      const entry = get(mediaId)
      entry.holders++
      return entry
    },
    release(mediaId) {
      const entry = entries.get(mediaId)
      if (entry && entry.holders > 0) entry.holders--
    },
    retry(mediaId) {
      const entry = entries.get(mediaId)
      if (!entry || entry.status !== 'error') return
      entry.status = 'loading'
      entry.error = undefined
      enqueue(mediaId)
    },
    dispose() {
      isDisposed = true
      for (const [mediaId, entry] of [...entries]) discard(mediaId, entry)
      waiting.length = 0
    },
  }
}

export interface MediaUrlView {
  readonly status: MediaUrlStatus
  readonly url: string | undefined
  readonly error: string | undefined
  retry(): void
}

/** コンポーネントの初期化中に呼ぶ。`getMediaId` が変わると取得し直し、消えるときに掴みを外す */
export function useMediaUrl(loader: MediaUrlLoader, getMediaId: () => string | undefined): MediaUrlView {
  let entry = $state<MediaUrlEntry | undefined>()
  let heldId: string | undefined

  $effect(() => {
    const mediaId = getMediaId()
    if (mediaId === undefined) {
      entry = undefined
      return
    }
    entry = loader.hold(mediaId)
    heldId = mediaId
    return () => loader.release(mediaId)
  })

  return {
    get status() {
      return entry?.status ?? 'loading'
    },
    get url() {
      return entry?.url
    },
    get error() {
      return entry?.error
    },
    retry() {
      if (heldId !== undefined) loader.retry(heldId)
    },
  }
}
