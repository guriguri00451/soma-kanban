const CONTINUATION_BYTE_MASK = 0b1100_0000
const CONTINUATION_BYTE = 0b1000_0000

/** 直近 `limitBytes`（UTF-8）だけを保持する。古い側から捨てる */
export class RingBuffer {
  private chunks: Array<{ text: string; bytes: number }> = []
  private totalBytes = 0
  private hasDropped = false

  constructor(private readonly limitBytes: number) {}

  append(text: string): void {
    if (text.length === 0) return
    const bytes = Buffer.byteLength(text)
    this.chunks.push({ text, bytes })
    this.totalBytes += bytes
    this.trim()
  }

  toString(): string {
    return this.chunks.map((chunk) => chunk.text).join('')
  }

  /** 再生用。古い側を捨てた後は、先頭が escape sequence の途中から始まっていることがあるので最初の行頭まで読み飛ばす */
  toReplayString(): string {
    const text = this.toString()
    return this.hasDropped ? skipPartialLeadingLine(text) : text
  }

  private trim(): void {
    while (this.totalBytes > this.limitBytes) {
      this.hasDropped = true
      const first = this.chunks[0]
      if (!first) return
      const excess = this.totalBytes - this.limitBytes
      if (first.bytes <= excess) {
        this.chunks.shift()
        this.totalBytes -= first.bytes
        continue
      }
      const kept = dropLeadingBytes(first.text, excess)
      this.totalBytes -= first.bytes - kept.bytes
      this.chunks[0] = kept
    }
  }
}

/** 先頭から `count` バイト捨てる。マルチバイト文字の途中から始まらないよう、はみ出した分も捨てる */
function dropLeadingBytes(text: string, count: number): { text: string; bytes: number } {
  const buffer = Buffer.from(text)
  let start = count
  while (start < buffer.length && (buffer[start]! & CONTINUATION_BYTE_MASK) === CONTINUATION_BYTE) start++
  const rest = buffer.subarray(start)
  return { text: rest.toString(), bytes: rest.length }
}

/**
 * 途中で切れた出力の先頭から、最初の改行までを捨てる。
 * 差分描画の TUI は前の画面を前提にするので、欠けた断片を流すと行がずれる。改行が無ければ安全な開始位置が無いので空にする
 */
export function skipPartialLeadingLine(text: string): string {
  const newlineIndex = text.indexOf('\n')
  return newlineIndex === -1 ? '' : text.slice(newlineIndex + 1)
}
