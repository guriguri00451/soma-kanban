import fsp from 'node:fs/promises'
import path from 'node:path'

const DIR_MODE = 0o700

export class UnsafePathError extends Error {
  constructor(readonly reason: 'symlink' | 'not_directory' | 'outside_workdir') {
    super(`unsafe directory: ${reason}`)
    this.name = 'UnsafePathError'
  }
}

export interface SafeDirectory {
  /** 作成・確認した最終ディレクトリの realpath */
  realDir: string
  realWorkdir: string
}

/** `a` が `parent` の厳密な配下か。`/a/review-evil` が `/a/review` の配下に見えないよう、区切り文字付きで比べる */
export function isInside(parent: string, candidate: string): boolean {
  return candidate.startsWith(parent + path.sep)
}

/**
 * workdir 配下の `.soma/<name>` を安全に用意する。
 * エージェントは worktree 内を自由に書き換えられるため、`.soma` や `.soma/<name>` を外への symlink に
 * すり替えられる。1 要素ずつ lstat で確認し、無ければ 1 段ずつ作る（recursive の mkdir は symlink の先に作ってしまう）。
 */
export async function ensureSafeDirectory(workdir: string, segments: readonly string[]): Promise<SafeDirectory> {
  const realWorkdir = await fsp.realpath(workdir)
  let current = workdir
  for (const segment of segments) {
    current = path.join(current, segment)
    await assertRealDirectory(current, true)
  }
  const realDir = await fsp.realpath(current)
  // 期待する位置と完全に一致すること（`.soma` が別の実ディレクトリに差し替わっていないか）
  if (realDir !== path.join(realWorkdir, ...segments) || !isInside(realWorkdir, realDir)) {
    throw new UnsafePathError('outside_workdir')
  }
  return { realDir, realWorkdir }
}

async function assertRealDirectory(target: string, shouldCreate: boolean): Promise<void> {
  let stat = await fsp.lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' && shouldCreate) return undefined
    throw error
  })
  if (!stat) {
    // 同時に作られた場合の EEXIST は許し、直後の lstat で改めて検査する
    await fsp.mkdir(target, { mode: DIR_MODE }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
    stat = await fsp.lstat(target)
  }
  if (stat.isSymbolicLink()) throw new UnsafePathError('symlink')
  if (!stat.isDirectory()) throw new UnsafePathError('not_directory')
}
