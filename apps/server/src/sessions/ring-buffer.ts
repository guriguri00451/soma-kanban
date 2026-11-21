const CONTINUATION_BYTE_MASK = 0b1100_0000
const CONTINUATION_BYTE = 0b1000_0000

/** 直近 `limitBytes`（UTF-8）だけを保持する。古い側から捨てる */
export class RingBuffer {
  private chunks: Array<{ text: string; bytes: number }> = []
  private totalBytes = 0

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

  private trim(): void {
    while (this.totalBytes > this.limitBytes) {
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

/** DB から読んだ全ログを、リングバッファと同じ上限で切り詰める */
export function tailByBytes(text: string, limitBytes: number): string {
  const ring = new RingBuffer(limitBytes)
  ring.append(text)
  return ring.toString()
}
