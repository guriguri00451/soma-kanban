import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import {
  ATTACHMENT_MIME_TYPES, MAX_ATTACHMENTS_PER_TASK,
  type AttachmentMime, type TaskAttachment,
} from '@soma-kanban/shared'
import { sniffMediaType } from '../review/media-storage.js'
import type { Store } from '../store/index.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DIR_MODE = 0o700
const FILE_MODE = 0o600
const MAX_FILE_NAME_LENGTH = 200
const SNIFF_BYTES = 32
const EXTENSION_BY_MIME: Readonly<Record<AttachmentMime, string>> = { 'image/png': '.png', 'image/jpeg': '.jpg' }

/** 画像の本体。大きい画像でもメモリに溜めないよう、HTTP 本文はストリームのまま受ける */
export type ImageSource = Buffer | WebReadableStream<Uint8Array>

export class AttachmentRejectedError extends Error {
  constructor(readonly reason: 'unsupported-type' | 'empty') {
    super(`attachment rejected: ${reason}`)
    this.name = 'AttachmentRejectedError'
  }
}

/**
 * タスク添付画像の保存。`media`（エージェント成果物）とはディレクトリも DB も分ける。
 * 配信するときは `X-Content-Type-Options: nosniff` と `Content-Security-Policy: sandbox` を付け、
 * Content-Type は DB の mime（中身から判定済み）を使うこと。
 */
export class AttachmentStorage {
  constructor(private readonly store: Store) {}

  get root(): string {
    return path.join(this.store.home, 'attachments')
  }

  taskDir(taskId: string): string {
    // taskId はパスの一部になるため、Store が発行した UUID の形であることを確認する
    if (!UUID_PATTERN.test(taskId)) throw new RangeError('taskId must be a store-issued UUID')
    return path.join(this.root, taskId)
  }

  async save(input: { taskId: string; fileName: string; content: ImageSource }): Promise<TaskAttachment> {
    const id = randomUUID()
    const dir = this.taskDir(input.taskId)
    await fsp.mkdir(dir, { recursive: true, mode: DIR_MODE })
    // 拡張子は中身を見るまで決まらないので、一時ファイルに書いてから確定名へ rename する。
    // ファイル名はユーザー入力を使わず ID と mime から作る（元のファイル名は DB の表示用だけ）
    const temporary = path.join(dir, `${id}.upload.tmp`)
    const { mime, sizeBytes } = await spoolImage(input.content, temporary)
    const filePath = path.join(dir, `${id}${EXTENSION_BY_MIME[mime]}`)
    try {
      await fsp.rename(temporary, filePath)
    } catch (error) {
      await fsp.rm(temporary, { force: true })
      throw error
    }
    try {
      return this.store.attachments.create({
        id, taskId: input.taskId, fileName: sanitizeFileName(input.fileName), mime, sizeBytes,
      }, MAX_ATTACHMENTS_PER_TASK)
    } catch (error) {
      // 上限超過などで DB に入らなかったファイルを孤児にしない
      await fsp.rm(filePath, { force: true })
      throw error
    }
  }

  /** 表示・受け渡しに使う画像。赤ペンで置き換えていればそちら */
  filePath(attachment: Pick<TaskAttachment, 'id' | 'taskId' | 'mime' | 'edited'>): string {
    return attachment.edited ? this.editedFilePath(attachment.taskId, attachment.id, attachment.edited.mime) : this.originalFilePath(attachment)
  }

  originalFilePath(attachment: Pick<TaskAttachment, 'id' | 'taskId' | 'mime'>): string {
    return path.join(this.taskDir(attachment.taskId), `${attachment.id}${EXTENSION_BY_MIME[attachment.mime]}`)
  }

  private editedFilePath(taskId: string, attachmentId: string, mime: AttachmentMime): string {
    return path.join(this.taskDir(taskId), `${attachmentId}-edited${EXTENSION_BY_MIME[mime]}`)
  }

  /** 赤ペン後の画像で置き換える。元画像は残す。再編集は前の編集後を上書きする */
  async saveEdited(attachmentId: string, content: ImageSource): Promise<TaskAttachment | undefined> {
    const before = this.store.attachments.get(attachmentId)
    if (!before) return undefined
    // 一時ファイル → rename で差し替え、読み手が書きかけの画像を見ないようにする
    const temporary = path.join(this.taskDir(before.taskId), `${before.id}-edited.${randomUUID()}.tmp`)
    const { mime, sizeBytes } = await spoolImage(content, temporary)
    const destination = this.editedFilePath(before.taskId, before.id, mime)
    try {
      await fsp.rename(temporary, destination)
    } catch (error) {
      await fsp.rm(temporary, { force: true })
      throw error
    }
    const after = this.store.attachments.setEdited(attachmentId, { mime, sizeBytes })
    if (!after) {
      // 書いている間に添付が消された。残すと孤児になる
      await fsp.rm(destination, { force: true })
      return undefined
    }
    if (before.edited && before.edited.mime !== mime) await fsp.rm(this.filePath(before), { force: true })
    return after
  }

  /** 元画像に戻す。DB を先に戻すので、途中で失敗しても「編集後のファイルが無いのに編集済み」にはならない */
  async revertEdited(attachmentId: string): Promise<TaskAttachment | undefined> {
    const before = this.store.attachments.get(attachmentId)
    if (!before) return undefined
    const after = this.store.attachments.clearEdited(attachmentId)
    if (before.edited) await fsp.rm(this.filePath(before), { force: true })
    return after
  }

  async remove(attachmentId: string): Promise<boolean> {
    const attachment = this.store.attachments.get(attachmentId)
    if (!attachment) return false
    await fsp.rm(this.originalFilePath(attachment), { force: true })
    if (attachment.edited) await fsp.rm(this.filePath(attachment), { force: true })
    return this.store.attachments.delete(attachmentId)
  }

  /** タスク削除用。DB 行はタスクの CASCADE でも消えるが、ディレクトリは自分で消すしかない */
  async removeAllForTask(taskId: string): Promise<void> {
    await fsp.rm(this.taskDir(taskId), { recursive: true, force: true })
    this.store.attachments.deleteByTask(taskId)
  }
}

/** クライアント申告の Content-Type や拡張子は信用せず、先頭バイトで判定する */
function detectMime(head: Buffer): AttachmentMime {
  if (head.length === 0) throw new AttachmentRejectedError('empty')
  const sniffed = sniffMediaType(head)
  const mime = ATTACHMENT_MIME_TYPES.find((allowed) => allowed === sniffed?.contentType)
  if (!mime) throw new AttachmentRejectedError('unsupported-type')
  return mime
}

/**
 * 本体を一時ファイルへ直接書く。サイズ上限は設けない（人間の決定）が、メモリには溜めない。
 * 先頭だけ見て形式を判定し、画像でなければ残りを読まずに中断して一時ファイルを消す。
 */
async function spoolImage(source: ImageSource, temporary: string): Promise<{ mime: AttachmentMime; sizeBytes: number }> {
  const readable = Buffer.isBuffer(source) ? Readable.from([source]) : Readable.fromWeb(source)
  let head = Buffer.alloc(0)
  let sizeBytes = 0
  let mime: AttachmentMime | undefined
  const sniffer = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      sizeBytes += chunk.length
      if (mime === undefined) {
        head = Buffer.concat([head, chunk.subarray(0, SNIFF_BYTES - head.length)])
        if (head.length >= SNIFF_BYTES) {
          try { mime = detectMime(head) } catch (error) { return callback(error as Error) }
        }
      }
      callback(null, chunk)
    },
    flush(callback) {
      // 32 バイトに満たない本体はここで初めて判定できる
      if (mime === undefined) {
        try { mime = detectMime(head) } catch (error) { return callback(error as Error) }
      }
      callback()
    },
  })
  try {
    await pipeline(readable, sniffer, fs.createWriteStream(temporary, { flags: 'wx', mode: FILE_MODE }))
  } catch (error) {
    await fsp.rm(temporary, { force: true })
    throw error
  }
  return { mime: mime as AttachmentMime, sizeBytes }
}

function sanitizeFileName(fileName: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = path.basename(fileName.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return (cleaned || 'image').slice(0, MAX_FILE_NAME_LENGTH)
}
