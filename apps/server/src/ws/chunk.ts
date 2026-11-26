export const MAX_CHUNK_CHARS = 1024 * 1024

/** 文字列の長さで分ける。サロゲートペアの途中では切らない（切ると JSON.stringify 後に不正な文字が混ざる） */
export function splitByLength(text: string, maxChars: number = MAX_CHUNK_CHARS): string[] {
  if (text.length <= maxChars) return [text]
  const chunks: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length)
    if (end < text.length) {
      const lastCode = text.charCodeAt(end - 1)
      const isHighSurrogate = lastCode >= 0xd800 && lastCode <= 0xdbff
      // 1 文字ぶんの上限では戻れない（無限ループになる）ので、そのときは切る
      if (isHighSurrogate && end - 1 > start) end -= 1
    }
    chunks.push(text.slice(start, end))
    start = end
  }
  return chunks
}
