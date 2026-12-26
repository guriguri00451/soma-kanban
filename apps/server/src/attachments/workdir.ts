import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { TaskAttachment } from '@soma-kanban/shared'
import { ensureSomaExcluded } from '../git/index.js'
import { ensureSafeDirectory } from '../review/safe-dir.js'
import { openWithin } from '../review/safe-open.js'

const FILE_MODE = 0o600
const EXTENSION_BY_MIME: Readonly<Record<TaskAttachment['mime'], string>> = { 'image/png': '.png', 'image/jpeg': '.jpg' }
const ATTACHMENT_SEGMENTS = ['.soma', 'attachments'] as const

export class WorkdirCopyError extends Error {
  override name = 'WorkdirCopyError'
}

type CopyTarget = Pick<TaskAttachment, 'id' | 'mime' | 'edited'>

/**
 * コピー先ファイル名。ユーザー入力（元のファイル名）は使わず、サーバ発行の UUID・版・mime の拡張子だけで作る。
 * 置き換えのたびに版で名前を変えるのは、copyOne が「同じ名前なら中身も同じ」としてコピー済みを流用するため
 */
export function workdirFileName(attachment: CopyTarget): string {
  if (!attachment.edited) return `${attachment.id}${EXTENSION_BY_MIME[attachment.mime]}`
  return `${attachment.id}-edited-${attachment.edited.revision}${EXTENSION_BY_MIME[attachment.edited.mime]}`
}

/**
 * 添付画像を `<workdir>/.soma/attachments/` へコピーし、コピー先の絶対パスを返す。
 * エージェントは ~/.soma-kanban（作業ディレクトリの外）を読もうとすると許可を求めるため、作業ディレクトリ内に置く。
 * 1 枚でも失敗したら WorkdirCopyError（中途半端な枚数だけ渡すと、画像が足りないまま作業が始まる）
 */
export async function copyAttachmentsToWorkdir(
  workdir: string,
  attachments: ReadonlyArray<CopyTarget>,
  sourcePathOf: (attachment: CopyTarget) => string,
): Promise<string[]> {
  let realDir: string
  let realWorkdir: string
  try {
    ;({ realDir, realWorkdir } = await ensureSafeDirectory(workdir, ATTACHMENT_SEGMENTS))
  } catch (error) {
    throw new WorkdirCopyError(`failed to prepare .soma/attachments: ${errorCode(error)}`)
  }
  // 除外に失敗（git 管理外など）してもコピー自体は続ける
  await ensureSomaExcluded(workdir).catch(() => console.warn('[attachments] could not add .soma/ to git exclude'))

  const copied: string[] = []
  for (const attachment of attachments) {
    const destination = path.join(realDir, workdirFileName(attachment))
    try {
      await copyOne(sourcePathOf(attachment), destination, realWorkdir)
    } catch (error) {
      throw new WorkdirCopyError(`failed to copy attachment ${attachment.id}: ${errorCode(error)}`)
    }
    copied.push(destination)
  }
  return copied
}

async function copyOne(source: string, destination: string, realWorkdir: string): Promise<void> {
  const sourceSize = (await fsp.stat(source)).size
  // O_EXCL + 作業ディレクトリ内への固定で、エージェントが差し込んだ symlink 経由の書き込みを防ぐ
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL
  let handle: fsp.FileHandle
  try {
    handle = await openWithin(destination, flags, realWorkdir, FILE_MODE)
  } catch (error) {
    // 同じ添付は ID が同じなら中身も同じ（不変）。コピー済みなら通常ファイルであることだけ確かめて流用する
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const existing = await fsp.lstat(destination)
      if (existing.isFile() && existing.size === sourceSize) return
    }
    throw error
  }
  try {
    // 大きい画像でもメモリに載せないよう、ストリームで写す
    await pipeline(fs.createReadStream(source), handle.createWriteStream())
  } catch (error) {
    await handle.close().catch(() => undefined)
    await fsp.rm(destination, { force: true })
    throw error
  }
  await handle.close()
}

/**
 * 添付・タスクの削除に合わせてコピーを消す。削除 API を止めないため、ここでは例外を投げない
 * （無い・作業ディレクトリが無いのは正常。消せないファイルは警告だけ出して続ける）。
 * ディレクトリは作らない: 掃除のために `.soma/attachments` を新規作成すると、worktree 削除後や git 管理外に残骸を作る
 */
export async function removeAttachmentCopies(
  workdir: string | undefined,
  attachments: ReadonlyArray<CopyTarget>,
): Promise<void> {
  if (workdir === undefined) return
  const realDir = await resolveExistingAttachmentDir(workdir)
  if (realDir === undefined) return
  for (const attachment of attachments) {
    try {
      await fsp.rm(path.join(realDir, workdirFileName(attachment)), { force: true })
    } catch (error) {
      // 絶対パスは出さず ID だけ残す。コピーが残っても次回の削除・worktree 削除で消える
      console.warn(`[attachments] could not remove workdir copy of ${attachment.id}: ${errorCode(error)}`)
    }
  }
}

/**
 * 赤ペンでの置き換え・元に戻しに合わせて、作業ディレクトリのコピーを差し替える。
 * 前の版をまだ渡していない（コピーが無い）なら何もしない: 次に画像を送るときに新しい版がコピーされる。
 * エージェントへ送り直しはしない（人間の決定。勝手に PTY へ書くと入力中・許可待ちに割り込むため）。例外は投げない
 */
export async function replaceAttachmentCopy(
  workdir: string | undefined,
  previous: CopyTarget,
  next: CopyTarget,
  sourcePathOf: (attachment: CopyTarget) => string,
): Promise<void> {
  if (workdir === undefined) return
  const realDir = await resolveExistingAttachmentDir(workdir)
  if (realDir === undefined) return
  const previousPath = path.join(realDir, workdirFileName(previous))
  const wasDelivered = await fsp.lstat(previousPath).then((stat) => stat.isFile(), () => false)
  if (!wasDelivered) return
  try {
    await copyAttachmentsToWorkdir(workdir, [next], sourcePathOf)
  } catch (error) {
    // 新しい版を置けないなら古い版も残す（何も無いよりは、前に渡した画像が読める方がよい）
    console.warn(`[attachments] could not copy the new version of ${next.id} to the workdir: ${errorCode(error)}`)
    return
  }
  if (workdirFileName(previous) !== workdirFileName(next)) await removeAttachmentCopies(workdir, [previous])
}

/** `.soma/attachments` が実在し、symlink を含まず作業ディレクトリ内にある場合だけ realpath を返す。何も作らない */
async function resolveExistingAttachmentDir(workdir: string): Promise<string | undefined> {
  try {
    const realWorkdir = await fsp.realpath(workdir)
    let current = workdir
    for (const segment of ATTACHMENT_SEGMENTS) {
      current = path.join(current, segment)
      const stat = await fsp.lstat(current)
      if (stat.isSymbolicLink() || !stat.isDirectory()) return undefined
    }
    const realDir = await fsp.realpath(current)
    return realDir === path.join(realWorkdir, ...ATTACHMENT_SEGMENTS) ? realDir : undefined
  } catch {
    // 無い（ENOENT）・読めない場合は掃除する対象が無いのと同じ
    return undefined
  }
}

const errorCode = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.name : 'unknown')
