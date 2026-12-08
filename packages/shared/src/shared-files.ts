export const DEFAULT_SHARED_FILES: readonly string[] = ['.env']
export const MAX_SHARED_FILES = 32
export const MAX_SHARED_FILE_PATH_LENGTH = 256

export type SharedFilesValidation = { ok: true; value: string[] } | { ok: false; reason: string }

/**
 * 共有するファイルの一覧を検証する。worktree の外へ出る・git の管理領域に触れるパスは
 * symlink の作成先・参照先として危ないので拒否する（server 側でも realpath で再確認する）。
 */
export function validateSharedFiles(value: unknown): SharedFilesValidation {
  if (!Array.isArray(value)) return { ok: false, reason: 'sharedFiles は文字列の配列にしてください' }
  if (value.length > MAX_SHARED_FILES) return { ok: false, reason: `sharedFiles は ${MAX_SHARED_FILES} 件までです` }
  const seen = new Set<string>()
  for (const entry of value) {
    const reason = sharedFilePathError(entry)
    if (reason !== undefined) return { ok: false, reason }
    const normalized = (entry as string).replace(/^\.\//, '')
    if (seen.has(normalized)) return { ok: false, reason: `sharedFiles が重複しています: ${normalized}` }
    seen.add(normalized)
  }
  return { ok: true, value: [...seen] }
}

function sharedFilePathError(entry: unknown): string | undefined {
  if (typeof entry !== 'string') return 'sharedFiles の要素は文字列にしてください'
  if (entry.trim() === '') return 'sharedFiles に空のパスは使えません'
  if (entry.length > MAX_SHARED_FILE_PATH_LENGTH) return `sharedFiles のパスは ${MAX_SHARED_FILE_PATH_LENGTH} 文字までです`
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(entry)) return 'sharedFiles のパスに制御文字は使えません'
  if (entry.includes('\\')) return 'sharedFiles のパスの区切りは / にしてください'
  if (entry.startsWith('/') || /^[A-Za-z]:/.test(entry) || entry.startsWith('~')) {
    return `sharedFiles に絶対パスは使えません: ${entry}`
  }
  const segments = entry.replace(/^\.\//, '').split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return `sharedFiles のパスに空の部分や . .. は使えません: ${entry}`
  }
  if (segments.some((segment) => segment.toLowerCase() === '.git')) return `sharedFiles に .git 配下は使えません: ${entry}`
  return undefined
}
