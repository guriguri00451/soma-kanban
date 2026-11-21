import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Media, MediaKind, MediaSource } from '@soma-kanban/shared'
import type { Store } from '../store/index.js'

const MEDIA_TYPES: Readonly<Record<string, { kind: MediaKind; contentType: string }>> = {
  '.png': { kind: 'image', contentType: 'image/png' },
  '.jpg': { kind: 'image', contentType: 'image/jpeg' },
  '.jpeg': { kind: 'image', contentType: 'image/jpeg' },
  '.gif': { kind: 'image', contentType: 'image/gif' },
  '.webp': { kind: 'image', contentType: 'image/webp' },
  '.mp4': { kind: 'video', contentType: 'video/mp4' },
  '.webm': { kind: 'video', contentType: 'video/webm' },
  '.mov': { kind: 'video', contentType: 'video/quicktime' },
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DIR_MODE = 0o700
const FILE_MODE = 0o600

export class MediaTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`media exceeds ${maxBytes} bytes`)
    this.name = 'MediaTooLargeError'
  }
}

/** 拡張子（ドット付き・小文字）から種別を引く。未対応なら undefined */
export function mediaTypeOf(extension: string): { kind: MediaKind; contentType: string } | undefined {
  return Object.hasOwn(MEDIA_TYPES, extension.toLowerCase()) ? MEDIA_TYPES[extension.toLowerCase()] : undefined
}

export class MediaRejectedError extends Error {
  constructor() {
    super('media was rejected by the pre-registration check')
    this.name = 'MediaRejectedError'
  }
}

export interface SaveMediaInput {
  taskId: string
  sessionId?: string
  source: MediaSource
  /** ドット付き。対応拡張子のみ。呼び出し側が用意した値で、ファイル名全体は受け取らない */
  extension: string
  content: Buffer | AsyncIterable<Buffer | string>
  /** ストリームの場合の上限。超えたら途中で打ち切って保存を取り消す */
  maxBytes?: number
  /** 書き込み後・DB 登録前の最終確認。false なら保存を取り消す（Store に media の削除が無く、DB 行を残さないため） */
  verify?: () => Promise<boolean>
}

export class MediaStorage {
  constructor(private readonly store: Store) {}

  get mediaRoot(): string {
    return path.join(this.store.home, 'media')
  }

  async save(input: SaveMediaInput): Promise<Media> {
    const type = mediaTypeOf(input.extension)
    if (!type) throw new RangeError(`unsupported media extension: ${input.extension}`)
    // taskId はパスの一部になるため、Store が発行した UUID の形であることを念のため確認する
    if (!UUID_PATTERN.test(input.taskId)) throw new RangeError('taskId must be a store-issued UUID')

    const taskDir = path.join(this.mediaRoot, input.taskId)
    await fsp.mkdir(taskDir, { recursive: true, mode: DIR_MODE })
    // media.create は path を先に要求するため、DB の id より前にファイル名が要る。
    // ファイル名は Store 外で発行した UUID（ユーザー入力は一切使わない）
    const filePath = path.join(taskDir, `${randomUUID()}${input.extension.toLowerCase()}`)

    try {
      await this.writeExclusive(filePath, input.content, input.maxBytes)
      if (input.verify && !(await input.verify())) throw new MediaRejectedError()
      return this.store.media.create({
        taskId: input.taskId,
        ...(input.sessionId !== undefined && { sessionId: input.sessionId }),
        kind: type.kind,
        source: input.source,
        path: filePath,
      })
    } catch (error) {
      await fsp.rm(filePath, { force: true })
      throw error
    }
  }

  /** DB のパスが media ルート配下の通常ファイルであることを realpath で確認してから返す */
  resolveMediaFile(mediaId: string): { path: string; contentType: string } | undefined {
    const media = this.store.media.get(mediaId)
    if (!media) return undefined
    try {
      const root = fs.realpathSync(this.mediaRoot)
      const resolved = fs.realpathSync(media.path)
      if (!resolved.startsWith(root + path.sep)) return undefined
      if (!fs.statSync(resolved).isFile()) return undefined
      const type = mediaTypeOf(path.extname(resolved))
      return type ? { path: resolved, contentType: type.contentType } : undefined
    } catch {
      // ファイルが消えている等。配信しないだけで十分なので理由は伝えない
      return undefined
    }
  }

  private async writeExclusive(filePath: string, content: Buffer | AsyncIterable<Buffer | string>, maxBytes?: number): Promise<void> {
    // 'wx' = O_EXCL: 既存ファイルやシンボリックリンクの先を上書きしない
    const handle = await fsp.open(filePath, 'wx', FILE_MODE)
    try {
      if (Buffer.isBuffer(content)) {
        await handle.writeFile(content)
        return
      }
      let written = 0
      // pipeline + FileHandle.createWriteStream は autoClose:false で handle.close() が戻らなくなるため、チャンクを直接書く
      for await (const chunk of content) {
        const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer)
        written += bytes.length
        if (maxBytes !== undefined && written > maxBytes) throw new MediaTooLargeError(maxBytes)
        await handle.writeFile(bytes)
      }
    } finally {
      await handle.close()
    }
  }
}
