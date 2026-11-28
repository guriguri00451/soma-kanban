import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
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

/** コピー先ファイル名。ユーザー入力（元のファイル名）は使わず、サーバ発行の UUID と mime の拡張子だけで作る */
export function workdirFileName(attachment: Pick<TaskAttachment, 'id' | 'mime'>): string {
  return `${attachment.id}${EXTENSION_BY_MIME[attachment.mime]}`
}

/**
 * 添付画像を `<workdir>/.soma/attachments/` へコピーし、コピー先の絶対パスを返す。
 * エージェントは ~/.soma-kanban（作業ディレクトリの外）を読もうとすると許可を求めるため、作業ディレクトリ内に置く。
 * 1 枚でも失敗したら WorkdirCopyError（中途半端な枚数だけ渡すと、画像が足りないまま作業が始まる）
 */
export async function copyAttachmentsToWorkdir(
  workdir: string,
  attachments: ReadonlyArray<Pick<TaskAttachment, 'id' | 'mime'>>,
  sourcePathOf: (attachment: Pick<TaskAttachment, 'id' | 'mime'>) => string,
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
  const content = await fsp.readFile(source)
  // O_EXCL + 作業ディレクトリ内への固定で、エージェントが差し込んだ symlink 経由の書き込みを防ぐ
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL
  let handle: fsp.FileHandle
  try {
    handle = await openWithin(destination, flags, realWorkdir, FILE_MODE)
  } catch (error) {
    // 同じ添付は ID が同じなら中身も同じ（不変）。コピー済みなら通常ファイルであることだけ確かめて流用する
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const existing = await fsp.lstat(destination)
      if (existing.isFile() && existing.size === content.length) return
    }
    throw error
  }
  try {
    await handle.writeFile(content)
  } catch (error) {
    await handle.close().catch(() => undefined)
    await fsp.rm(destination, { force: true })
    throw error
  }
  await handle.close()
}

/** 添付・タスクの削除に合わせてコピーを消す。無い・作業ディレクトリが無いのは正常（worktree ごと消えている） */
export async function removeAttachmentCopies(
  workdir: string | undefined,
  attachments: ReadonlyArray<Pick<TaskAttachment, 'id' | 'mime'>>,
): Promise<void> {
  if (workdir === undefined) return
  let realDir: string
  try {
    ;({ realDir } = await ensureSafeDirectory(workdir, ATTACHMENT_SEGMENTS))
  } catch {
    // 作業ディレクトリが無い／安全でないなら、触らない
    return
  }
  for (const attachment of attachments) {
    await fsp.rm(path.join(realDir, workdirFileName(attachment)), { force: true })
  }
}

const errorCode = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? (error instanceof Error ? error.name : 'unknown')
