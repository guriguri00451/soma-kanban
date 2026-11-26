import fs from 'node:fs'
import path from 'node:path'
import { isInside, UnsafePathError } from '../review/safe-dir.js'

const DIR_MODE = 0o700

/**
 * `<cwd>/.soma/review` を 1 要素ずつ lstat で確認しながら作る（`mkdir -p` は symlink の先に作ってしまう）。
 * review/safe-dir.ts の ensureSafeDirectory と同じ検査だが、SessionManager.start は同期で await できないため同期版を別に持つ。
 * 起動前の確認なので、起動後の差し替えは review/ 側（watcher・feedback）の fd ベースの検査が受け持つ。
 */
export function ensureReviewDirSync(cwd: string): string {
  const realCwd = fs.realpathSync(cwd)
  const segments = ['.soma', 'review']
  let current = cwd
  for (const segment of segments) {
    current = path.join(current, segment)
    let stat = lstatOrUndefined(current)
    if (!stat) {
      try {
        fs.mkdirSync(current, { mode: DIR_MODE })
        removeIfCreatedOutside(current, realCwd)
      } catch (error) {
        // 同時に作られた場合は許し、直後の lstat で改めて検査する
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
      stat = fs.lstatSync(current)
    }
    if (stat.isSymbolicLink()) throw new UnsafePathError('symlink')
    if (!stat.isDirectory()) throw new UnsafePathError('not_directory')
  }
  const realDir = fs.realpathSync(current)
  if (realDir !== path.join(realCwd, ...segments) || !isInside(realCwd, realDir)) {
    throw new UnsafePathError('outside_workdir')
  }
  return realDir
}

/**
 * lstat から mkdir までの間に親が外への symlink に差し替えられると、外に空のディレクトリができる。
 * 作った直後に実体を確認し、外なら片付ける（起動自体は後段の realpath 検査で拒否される）。
 */
function removeIfCreatedOutside(created: string, realCwd: string): void {
  try {
    if (isInside(realCwd, fs.realpathSync(created))) return
    fs.rmdirSync(created)
  } catch {
    // 片付けに失敗しても空ディレクトリが残るだけ。起動は後段の検査で拒否される
    return
  }
  throw new UnsafePathError('outside_workdir')
}

function lstatOrUndefined(target: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}
