import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'

const FILE_MODE = 0o600

/** 画像の本体。大きい画像でもメモリに溜めないよう、HTTP 本文はストリームのまま受ける */
export type ImageSource = Buffer | WebReadableStream<Uint8Array>

/**
 * 本体をファイルへ直接書く。サイズ上限は設けない（人間の決定）が、メモリには溜めない。
 * 先頭 `headBytes` だけ見て `detect` で形式を判定し、投げられたら残りを読まずに中断してファイルを消す。
 * 本体が `headBytes` に満たないときは、終端で初めて判定する
 */
export async function spoolToFile<T>(
  source: ImageSource,
  filePath: string,
  options: { headBytes: number; detect: (head: Buffer) => T },
): Promise<{ value: T; sizeBytes: number }> {
  const readable = Buffer.isBuffer(source) ? Readable.from([source]) : Readable.fromWeb(source)
  let head = Buffer.alloc(0)
  let sizeBytes = 0
  let detected: { value: T } | undefined
  const detectOnce = () => { detected = { value: options.detect(head) } }
  const sniffer = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      sizeBytes += chunk.length
      if (detected === undefined) {
        head = Buffer.concat([head, chunk.subarray(0, options.headBytes - head.length)])
        if (head.length >= options.headBytes) {
          try { detectOnce() } catch (error) { return callback(error as Error) }
        }
      }
      callback(null, chunk)
    },
    flush(callback) {
      if (detected === undefined) {
        try { detectOnce() } catch (error) { return callback(error as Error) }
      }
      callback()
    },
  })
  try {
    await pipeline(readable, sniffer, fs.createWriteStream(filePath, { flags: 'wx', mode: FILE_MODE }))
  } catch (error) {
    await fsp.rm(filePath, { force: true })
    throw error
  }
  return { value: (detected as { value: T }).value, sizeBytes }
}
