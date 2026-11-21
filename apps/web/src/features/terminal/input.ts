/** 1 回の `pty:input` に載せる上限。巨大な貼り付けで WS の 1 メッセージが膨らむのを避ける */
export const INPUT_CHUNK_SIZE = 64 * 1024

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff

/** 文字列を UTF-16 単位で分割する。サロゲートペアの途中では切らない（切ると PTY に壊れた文字が届く） */
export function splitInput(data: string, chunkSize: number = INPUT_CHUNK_SIZE): string[] {
  if (data.length <= chunkSize) return [data]
  const chunks: string[] = []
  let start = 0
  while (start < data.length) {
    let end = Math.min(start + chunkSize, data.length)
    if (end < data.length && isHighSurrogate(data.charCodeAt(end - 1))) end -= 1
    chunks.push(data.slice(start, end))
    start = end
  }
  return chunks
}
