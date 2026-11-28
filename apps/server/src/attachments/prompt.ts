import path from 'node:path'

/**
 * 画像パスをプロンプトで受け取れるエージェント（コマンド名で判定）。
 * ここに無いものは「渡さない」側に倒す: 非対応のエージェントに画像パスの文章を流すと、ただの雑音になるうえ
 * 画像を見たつもりで作業されてしまう。実機で確認できたものだけ足すこと（docs/attachments-sessions.md）
 */
const IMAGE_PATH_PROMPT_COMMANDS: ReadonlySet<string> = new Set(['claude'])

export function supportsImagePathPrompt(command: string): boolean {
  return IMAGE_PATH_PROMPT_COMMANDS.has(path.basename(command))
}

export class UnsafeAttachmentPathError extends Error {
  override name = 'UnsafeAttachmentPathError'
  constructor() {
    super('attachment path contains characters that cannot be sent to a terminal')
  }
}

// Cc: ESC・改行・DEL・C1（端末への制御入力や Enter になる）、Cf: 双方向制御・ゼロ幅文字（表示の偽装）、
// 引用符は囲みを破って後続を命令文に見せられるため、バッククォートはエージェント側で実行文脈に見えうるため除く
const UNSAFE_PATH_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}"'`]/u

/**
 * 端末へ流してよい絶対パスだけを通す。サニタイズで直さず拒否するのは、
 * 直したパスは実在せず、エージェントが別のファイルを読みに行く原因になるため
 */
export function assertSafeTerminalPath(filePath: string): string {
  if (!path.isAbsolute(filePath) || UNSAFE_PATH_CHARS.test(filePath)) throw new UnsafeAttachmentPathError()
  return filePath
}

/**
 * 画像の絶対パスを並べた 1 行のプロンプト（末尾の Enter は含めない）。
 * 先頭は固定の英文にする: `/` `!` `#` で始まるとエージェントの入力欄がコマンド・モード切り替えとして扱うため、パスを先頭に置かない。
 * パスは `"` で囲む（空白入りのパスが途中で切れないように）
 */
export function buildAttachmentPrompt(filePaths: readonly string[]): string {
  if (filePaths.length === 0) throw new RangeError('filePaths must not be empty')
  const quoted = filePaths.map((filePath) => `"${assertSafeTerminalPath(filePath)}"`)
  return `Reference images for this task (read each file with the Read tool before starting): ${quoted.join(' ')}`
}
