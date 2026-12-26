import { randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { spoolToFile, type ImageSource } from '../attachments/spool.js'
import type { Store } from '../store/index.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const DIR_MODE = 0o700
/** 送られなかった（失敗・中断した）画像の置き場の掃除。送信は数分以内に続くので、1 時間あれば十分 */
const STALE_AFTER_MS = 60 * 60 * 1000

export class AnnotationImageRejectedError extends Error {
  constructor(readonly reason: 'empty' | 'not-png') {
    super(`annotation image rejected: ${reason}`)
    this.name = 'AnnotationImageRejectedError'
  }
}

function detectPng(head: Buffer): void {
  if (head.length === 0) throw new AnnotationImageRejectedError('empty')
  if (head.length < PNG_SIGNATURE.length || !head.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new AnnotationImageRejectedError('not-png')
  }
}

/**
 * 差し戻しの合成済み PNG の一時置き場。画像は JSON（base64）に載せず、先に生バイナリで受けて ID だけを差し戻しに渡す。
 * こうするとサイズの上限もメモリへの全読みも要らない。ファイル名はサーバ発行の UUID だけ（ユーザー入力は使わない）
 */
export class AnnotationImageStore {
  constructor(private readonly store: Store) {}

  private get dir(): string {
    return path.join(this.store.home, 'annotation-uploads')
  }

  /** ID の形が正しいときだけパスを返す。存在の確認は呼び出し側 */
  pathOf(imageId: string): string | undefined {
    return UUID_PATTERN.test(imageId) ? path.join(this.dir, `${imageId}.png`) : undefined
  }

  async save(source: ImageSource): Promise<string> {
    await fsp.mkdir(this.dir, { recursive: true, mode: DIR_MODE })
    await this.sweepStale()
    const imageId = randomUUID()
    await spoolToFile(source, this.pathOf(imageId)!, { headBytes: PNG_SIGNATURE.length, detect: detectPng })
    return imageId
  }

  async remove(imageId: string): Promise<void> {
    const filePath = this.pathOf(imageId)
    if (filePath) await fsp.rm(filePath, { force: true })
  }

  private async sweepStale(): Promise<void> {
    const threshold = Date.now() - STALE_AFTER_MS
    try {
      for (const name of await fsp.readdir(this.dir)) {
        const filePath = path.join(this.dir, name)
        const stats = await fsp.lstat(filePath)
        if (stats.isFile() && stats.mtimeMs < threshold) await fsp.rm(filePath, { force: true })
      }
    } catch (error) {
      // 掃除の失敗でアップロード自体は止めない。パスを含むメッセージは出さない
      console.warn('[review] failed to sweep stale annotation images:', (error as NodeJS.ErrnoException).code ?? 'unknown')
    }
  }
}
