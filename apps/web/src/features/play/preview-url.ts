export const DEFAULT_PREVIEW_URL_PREFIXES: readonly string[] = ['http://127.0.0.1:', 'http://localhost:']

/**
 * サーバの応答（PlayState.url）を iframe に入れてよいか。
 * 接頭辞の一致だけだと `http://127.0.0.1:80@evil.example/` のようなユーザー情報つき URL を通してしまうので、
 * http(s) はパースしてホスト名の一致と資格情報なしも確認する
 */
export function isAllowedPreviewUrl(url: string | undefined, prefixes: readonly string[] = DEFAULT_PREVIEW_URL_PREFIXES): boolean {
  if (!url) return false
  const matched = prefixes.find((prefix) => url.startsWith(prefix))
  if (matched === undefined) return false
  if (!/^https?:/i.test(matched)) return true
  try {
    const parsed = new URL(url)
    // 接頭辞が `…:`（ポート区切り）で終わる場合に、ホスト名だけ取り出すため仮のポートを足して比較する
    const expected = new URL(matched.endsWith(':') ? `${matched}0` : matched)
    return parsed.hostname === expected.hostname && parsed.username === '' && parsed.password === ''
  } catch {
    return false
  }
}
