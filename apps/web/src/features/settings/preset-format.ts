/** 引数は 1 行 1 つ。シェルのクォートは解釈しない（空白を含む引数もそのまま 1 行に書ける） */
export function argsToText(args: readonly string[]): string {
  return args.join('\n')
}

export function parseArgs(text: string): string[] {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
}

export interface EnvLineError {
  line: number
  message: string
}

export type ParsedEnv = { ok: true; env: Record<string, string> } | { ok: false; errors: EnvLineError[] }

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

export function envToText(env: Readonly<Record<string, string>>): string {
  return Object.entries(env)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')
}

/**
 * `KEY=VALUE` を 1 行ずつ。最初の `=` で分けるので、値に `=` を含められる。
 * 空行は無視、不正な行は行番号つきで全部返す（1 件ずつ直させない）。同じキーは後勝ち。
 */
export function parseEnv(text: string): ParsedEnv {
  const env: Record<string, string> = {}
  const errors: EnvLineError[] = []
  text.split(/\r?\n/).forEach((rawLine, index) => {
    if (rawLine.trim() === '') return
    const line = index + 1
    const separator = rawLine.indexOf('=')
    if (separator < 0) {
      errors.push({ line, message: `${line} 行目: "=" がありません（KEY=VALUE の形式で書いてください）` })
      return
    }
    const key = rawLine.slice(0, separator).trim()
    if (!ENV_KEY_PATTERN.test(key)) {
      errors.push({ line, message: `${line} 行目: 環境変数名 "${key}" は使えません（英数字と _ のみ、先頭は数字不可）` })
      return
    }
    env[key] = rawLine.slice(separator + 1)
  })
  return errors.length > 0 ? { ok: false, errors } : { ok: true, env }
}
