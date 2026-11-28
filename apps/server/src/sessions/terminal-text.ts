// U+2028 / U+2029 はソースに直書きすると行区切りとして解釈されるので、コードポイントから組み立てる
const LINE_BREAKS = new RegExp(`\\r\\n|[\\r\\n${String.fromCharCode(0x2028)}${String.fromCharCode(0x2029)}]`, 'g')

/**
 * ユーザー入力を PTY へ流す前の無害化。
 * 改行は Enter として解釈されうるので空白にし、ESC を含む制御文字（C0・DEL・C1）は端末への制御入力になるので捨てる。
 * 空文字になりうるので、フォールバックは呼び出し側で決める
 */
export function flattenForTerminal(text: string, maxChars: number): string {
  const flattened = text.replace(LINE_BREAKS, ' ')
  // Cc: C0・DEL・C1（ESC を含む）、Cf: 双方向制御・ゼロ幅文字・BOM など表示を偽装できる書式文字
  const withoutControls = flattened.replace(/[\p{Cc}\p{Cf}]/gu, '')
  return Array.from(withoutControls.trim()).slice(0, maxChars).join('').trim()
}
