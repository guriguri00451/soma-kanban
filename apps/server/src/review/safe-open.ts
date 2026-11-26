import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { isInside } from './safe-dir.js'

/**
 * macOS の O_NOFOLLOW_ANY: パスの「途中」を含むどの要素が symlink でも ELOOP にする。
 * 標準の O_NOFOLLOW は最終要素しか見ないため、`.soma` を外への symlink に差し替え続ける攻撃を防げない。
 * Node の fs.constants には無いので値を直書きする（<sys/fcntl.h>）。
 */
export const O_NOFOLLOW_ANY = process.platform === 'darwin' ? 0x20000000 : 0

/** O_NOFOLLOW_ANY は O_NOFOLLOW と併用すると EINVAL になる（最終要素も含めて検査する上位互換のため） */
export const NO_FOLLOW_FLAGS = O_NOFOLLOW_ANY !== 0 ? O_NOFOLLOW_ANY : fs.constants.O_NOFOLLOW

export class OutsideRootError extends Error {
  constructor() {
    super('opened file is outside the allowed directory')
    this.name = 'OutsideRootError'
  }
}

/**
 * fd が実際に指している場所を OS に問い合わせて、root の配下かを確かめる（Linux 用）。
 * パスの再解決ではなく fd 自体の属性なので、確認後にパスがすり替えられても結果は変わらない。
 * 戻り値は fd が指す実パス。確認できない環境（他の OS、/proc が読めない）では undefined。
 */
async function resolveFdPath(handle: fsp.FileHandle): Promise<string | undefined> {
  if (process.platform !== 'linux') return undefined
  try {
    return await fsp.readlink(`/proc/self/fd/${handle.fd}`)
  } catch {
    return undefined
  }
}

/**
 * 実パスが分からないときの後始末。unlink は fd では出来ないので、fd の中身を空にし、
 * 候補のパスが今も同じファイル（dev/ino 一致）を指している場合に限って消す。
 * 候補は 2 つ: 元のパス、そして「親ディレクトリを今の実体で解決し直したパス」。
 * 親が外への symlink に差し替えられた場合、作ったファイルは差し替え後の親（＝外）に残っているので、
 * 後者で見つけて消せる。どちらにも無ければ（移動された等）空のファイルが残りうるが、これ以上は fd だけでは辿れない。
 */
export async function discardCreatedFile(handle: fsp.FileHandle, filePath: string): Promise<void> {
  await handle.truncate(0).catch(() => undefined)
  let opened: fs.Stats
  try {
    opened = await handle.stat()
  } catch {
    return
  }
  const candidates = [filePath]
  try {
    candidates.push(path.join(await fsp.realpath(path.dirname(filePath)), path.basename(filePath)))
  } catch {
    // 親が解決できないなら元のパスだけ試す
  }
  for (const candidate of new Set(candidates)) {
    try {
      const current = await fsp.lstat(candidate)
      if (opened.dev === current.dev && opened.ino === current.ino) { await fsp.unlink(candidate); return }
    } catch {
      // 次の候補へ。消せなくても中身は空にしてある
    }
  }
}

/**
 * `filePath` は realpath 済みのディレクトリからの絶対パスにすること。
 * macOS は O_NOFOLLOW_ANY で途中の symlink を拒否し、それが無い環境は open 後の fd の実パスで root 配下か確認する。
 * 確認できない環境・確認に失敗した場合は、この呼び出しで作ったファイルを消してから OutsideRootError を投げる。
 */
export async function openWithin(filePath: string, flags: number, root: string, mode?: number): Promise<fsp.FileHandle> {
  const handle = await fsp.open(filePath, flags | NO_FOLLOW_FLAGS, mode)
  if (O_NOFOLLOW_ANY !== 0) return handle
  try {
    const actual = await resolveFdPath(handle)
    if (actual === undefined) {
      if (flags & fs.constants.O_CREAT) await discardCreatedFile(handle, filePath)
      throw new OutsideRootError()
    }
    if (!isInside(root, actual)) {
      if (flags & fs.constants.O_CREAT) await fsp.rm(actual, { force: true })
      throw new OutsideRootError()
    }
    return handle
  } catch (error) {
    await handle.close().catch(() => undefined)
    throw error
  }
}
