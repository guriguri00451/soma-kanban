import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Media, MediaKind, MediaSource } from '@soma-kanban/shared'
import type { Store } from '../store/index.js'
import { O_NOFOLLOW_ANY } from './safe-open.js'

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
const HEADER_BYTES = 32
const HASH_CHUNK_BYTES = 64 * 1024
const DIR_MODE = 0o700
const FILE_MODE = 0o600

/** 中身（先頭バイト）から種類を判定する。拡張子は信用しない */
export function sniffMediaType(header: Buffer): { kind: MediaKind; contentType: string } | undefined {
  const startsWith = (bytes: number[], offset = 0) => bytes.every((byte, index) => header[offset + index] === byte)
  const ascii = (offset: number, text: string) => header.subarray(offset, offset + text.length).toString('latin1') === text
  if (startsWith([0x89, 0x50, 0x4e, 0x47])) return { kind: 'image', contentType: 'image/png' }
  if (startsWith([0xff, 0xd8, 0xff])) return { kind: 'image', contentType: 'image/jpeg' }
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return { kind: 'image', contentType: 'image/gif' }
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return { kind: 'image', contentType: 'image/webp' }
  if (ascii(4, 'ftyp')) return { kind: 'video', contentType: ascii(8, 'qt  ') ? 'video/quicktime' : 'video/mp4' }
  if (startsWith([0x1a, 0x45, 0xdf, 0xa3])) return { kind: 'video', contentType: 'video/webm' }
  return undefined
}

/** 拡張子と判定した種類が矛盾しないか。mp4 と mov は ftyp のブランド違いなので相互に許す */
export function extensionMatchesContentType(extension: string, contentType: string): boolean {
  const expected = mediaTypeOf(extension)?.contentType
  if (!expected) return false
  if (expected === 'video/mp4' || expected === 'video/quicktime') return contentType === 'video/mp4' || contentType === 'video/quicktime'
  return expected === contentType
}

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
  /**
   * 書き込み後・DB 登録前の最終確認。false を返すか例外を投げると保存を取り消す
   * （Store に media の削除が無く、DB 行を残さないため）。内容の SHA-256 と先頭バイトは書き込み中に計算済み
   */
  verify?: (info: { sha256: string; header: Buffer }) => boolean | Promise<boolean>
}

/**
 * メディアの保存と配信用の解決。
 *
 * 配信（T-010）では、中身がエージェントやゲーム由来で信頼できないため、必ず
 * `X-Content-Type-Options: nosniff` と `Content-Security-Policy: sandbox` を付けること。
 * `Content-Type` は `resolveMediaFile` が返した値（中身から判定した種類）をそのまま使う。
 */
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
      const info = await this.writeExclusive(filePath, input.content, input.maxBytes)
      if (input.verify && !(await input.verify(info))) throw new MediaRejectedError()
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
      // 拡張子ではなく中身で種類を決める（DB には拡張子で保存してあるが、配信時に再確認する）
      const sniffed = sniffMediaType(readHeader(resolved))
      if (!sniffed || !extensionMatchesContentType(path.extname(resolved), sniffed.contentType)) return undefined
      return { path: resolved, contentType: sniffed.contentType }
    } catch {
      // ファイルが消えている等。配信しないだけで十分なので理由は伝えない
      return undefined
    }
  }

  private async writeExclusive(
    filePath: string, content: Buffer | AsyncIterable<Buffer | string>, maxBytes?: number,
  ): Promise<{ sha256: string; header: Buffer }> {
    // 'wx' = O_EXCL: 既存ファイルやシンボリックリンクの先を上書きしない
    const handle = await fsp.open(filePath, 'wx', FILE_MODE)
    const hash = createHash('sha256')
    const headerParts: Buffer[] = []
    let headerBytes = 0
    const write = async (bytes: Buffer) => {
      hash.update(bytes)
      if (headerBytes < HEADER_BYTES) {
        headerParts.push(bytes.subarray(0, HEADER_BYTES - headerBytes))
        headerBytes += headerParts.at(-1)!.length
      }
      await handle.writeFile(bytes)
    }
    try {
      if (Buffer.isBuffer(content)) {
        await write(content)
      } else {
        let written = 0
        // pipeline + FileHandle.createWriteStream は autoClose:false で handle.close() が戻らなくなるため、チャンクを直接書く
        for await (const chunk of content) {
          const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
          written += bytes.length
          if (maxBytes !== undefined && written > maxBytes) throw new MediaTooLargeError(maxBytes)
          await write(bytes)
        }
      }
    } finally {
      await handle.close()
    }
    return { sha256: hash.digest('hex'), header: Buffer.concat(headerParts) }
  }
}

const NO_FOLLOW_READ = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | O_NOFOLLOW_ANY

function readHeader(filePath: string): Buffer {
  // 呼び出し元が realpath 済みのパスを渡す。途中の symlink も拒否して、確認後の差し替えで外を読ませない
  const fd = fs.openSync(filePath, NO_FOLLOW_READ)
  try {
    const buffer = Buffer.alloc(HEADER_BYTES)
    const bytesRead = fs.readSync(fd, buffer, 0, HEADER_BYTES, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    fs.closeSync(fd)
  }
}

/** ファイル全体の SHA-256（既存メディアの重複判定用） */
export async function hashFile(filePath: string): Promise<string> {
  // DB のパスは OS の一時フォルダなど symlink を含みうるので、親ディレクトリだけ実体に直してから、
  // 最終要素と以降の差し替えを O_NOFOLLOW_ANY で拒否して開く
  const realParent = await fsp.realpath(path.dirname(filePath))
  const handle = await fsp.open(path.join(realParent, path.basename(filePath)), NO_FOLLOW_READ)
  try {
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES)
    let position = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
      if (bytesRead === 0) break
      hash.update(buffer.subarray(0, bytesRead))
      position += bytesRead
    }
    return hash.digest('hex')
  } finally {
    await handle.close()
  }
}
