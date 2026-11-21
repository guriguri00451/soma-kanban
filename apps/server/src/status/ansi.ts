// CSI / OSC / 単独 ESC のみ扱う。ターミナルの再現が目的ではなく、末尾の行を読めれば足りるため。
const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-Z\\-_a-z0-9=>]/g

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '')
}

/** ANSI を除いた最後の空でない行。プログレス表示の `\r` 上書きも行区切りとして扱う */
export function lastMeaningfulLine(text: string): string {
  const lines = stripAnsi(text).split(/[\r\n]+/)
  return lines.findLast((line) => line.trim() !== '') ?? ''
}
