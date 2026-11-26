import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Annotation, CreateAnnotationRequest, TaskColumn } from '@soma-kanban/shared'
import { ensureSomaExcluded } from '../git/index.js'
import type { SessionManager } from '../sessions/index.js'
import type { Store } from '../store/index.js'
import { ensureSafeDirectory, UnsafePathError } from './safe-dir.js'
import { openWithin, OutsideRootError } from './safe-open.js'

const MAX_PNG_BYTES = 20 * 1024 * 1024
const MAX_COMMENT_CHARS = 2000
const EMPTY_COMMENT = '(コメントなし)'
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/
const MAX_BASE64_CHARS = Math.ceil(MAX_PNG_BYTES / 3) * 4
const FEEDBACK_DIR = path.join('.soma', 'feedback')

export type FeedbackErrorCode = 'not_found' | 'bad_request' | 'session_not_running'

export class FeedbackError extends Error {
  constructor(readonly code: FeedbackErrorCode, message: string) {
    super(message)
    this.name = 'FeedbackError'
  }
}

export interface TaskMovedEvent { taskId: string; column: TaskColumn; order: number }

export interface FeedbackServiceOptions {
  store: Store
  sessions: Pick<SessionManager, 'write'>
  now?: () => Date
}

/**
 * ユーザーのコメントを PTY に流す前の無害化。
 * 改行は Enter として解釈されうるので空白にし、ESC を含む制御文字（C0・DEL・C1）は端末への制御入力になるので捨てる。
 */
export function sanitizeComment(comment: string): string {
  const flattened = comment.replace(/\r\n|[\r\n\u2028\u2029]/g, ' ')
  // Cc: C0・DEL・C1（ESC を含む）、Cf: 双方向制御・ゼロ幅文字・BOM など表示を偽装できる書式文字
  const withoutControls = flattened.replace(/[\p{Cc}\p{Cf}]/gu, '')
  const truncated = Array.from(withoutControls.trim()).slice(0, MAX_COMMENT_CHARS).join('').trim()
  return truncated === '' ? EMPTY_COMMENT : truncated
}

function decodePng(base64: unknown): Buffer {
  if (typeof base64 !== 'string' || base64 === '') throw new FeedbackError('bad_request', 'renderedPngBase64 が空です')
  if (base64.length > MAX_BASE64_CHARS) throw new FeedbackError('bad_request', '画像が大きすぎます')
  if (base64.length % 4 !== 0 || !BASE64_PATTERN.test(base64)) {
    throw new FeedbackError('bad_request', 'renderedPngBase64 は data: プレフィックスなしの base64 である必要があります')
  }
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length > MAX_PNG_BYTES) throw new FeedbackError('bad_request', '画像が大きすぎます')
  if (bytes.length < PNG_SIGNATURE.length || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new FeedbackError('bad_request', 'PNG ではありません')
  }
  return bytes
}

function formatFrame(frameMs: number): string {
  return `（動画の ${(frameMs / 1000).toFixed(1)} 秒付近）`
}

async function removeIfSameFile(handle: fsp.FileHandle, filePath: string): Promise<void> {
  try {
    const [opened, current] = await Promise.all([handle.stat(), fsp.lstat(filePath)])
    if (opened.dev === current.dev && opened.ino === current.ino) await fsp.unlink(filePath)
  } catch {
    // 消せなくても中身は空にしてある
  }
}

export class FeedbackService {
  private readonly store: Store
  private readonly sessions: Pick<SessionManager, 'write'>
  private readonly listeners = new Set<(event: TaskMovedEvent) => void>()

  constructor(options: FeedbackServiceOptions) {
    this.store = options.store
    this.sessions = options.sessions
  }

  async send(input: CreateAnnotationRequest): Promise<{ annotation: Annotation; taskMoved?: { taskId: string; column: 'in_progress'; order: number } }> {
    // ① 検証と送り先の確認（ここまでは何も書かない）
    const media = this.store.media.get(input.mediaId)
    const task = media && this.store.tasks.get(media.taskId)
    const project = task && this.store.projects.get(task.projectId)
    if (!media || !task || !project) throw new FeedbackError('not_found', 'メディアまたはタスクが見つかりません')
    if (input.frameMs !== undefined && (!Number.isFinite(input.frameMs) || input.frameMs < 0)) {
      throw new FeedbackError('bad_request', 'frameMs は 0 以上の数値で指定してください')
    }
    const png = decodePng(input.renderedPngBase64)
    const sessionId = this.findTargetSession(task.id)
    if (!sessionId) throw new FeedbackError('session_not_running', '実行中のセッションがありません')

    // ② PNG を書く。ファイル名は Store の ID ではなくここで発行する UUID（ユーザー入力は使わない）
    const fileId = randomUUID()
    const renderedPath = await this.writePng(task.worktreePath ?? project.path, fileId, png)

    // ③ 端末へ送る。送れなければ PNG も残さない。末尾の \r はここで付ける 1 つだけで、
    // ユーザー由来の文字列は無害化済みのため追加の入力や Enter を含められない
    const frame = media.kind === 'video' && input.frameMs !== undefined ? formatFrame(input.frameMs) : ''
    const text = `レビュー指摘: ${sanitizeComment(input.comment)}。画像: .soma/feedback/${fileId}.png を確認して修正して${frame}\r`
    try {
      this.sessions.write(sessionId, text)
    } catch (error) {
      console.error('[review] failed to write feedback to session:', error)
      await fsp.rm(renderedPath, { force: true })
      throw new FeedbackError('session_not_running', 'セッションへ送信できませんでした')
    }

    // ④ 送れたあとに記録する。失敗しても端末には届いているので、画像は残す
    try {
      const annotation = this.store.annotations.create({
        mediaId: input.mediaId,
        ...(input.frameMs !== undefined && { frameMs: input.frameMs }),
        strokes: input.strokes,
        comment: input.comment,
        renderedPath,
      })
      const sent = this.store.annotations.markSent(annotation.id) ?? annotation
      return { annotation: sent, ...this.moveToInProgress(task.id) }
    } catch (error) {
      console.error('[review] feedback was sent but could not be recorded:', error)
      throw new Error('差し戻しは送信しましたが、記録に失敗しました')
    }
  }

  onTaskMoved(listener: (event: TaskMovedEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private findTargetSession(taskId: string): string | undefined {
    const candidates = this.store.sessions.list({ taskId }).filter((s) => s.status === 'running' || s.status === 'waiting')
    // list は startedAt 昇順。同時刻でも後ろにあるほうを新しいものとして扱う
    return candidates.at(-1)?.id
  }

  private async writePng(workdir: string, fileId: string, png: Buffer): Promise<string> {
    let realDir: string
    let realWorkdir: string
    try {
      ;({ realDir, realWorkdir } = await ensureSafeDirectory(workdir, ['.soma', 'feedback']))
    } catch (error) {
      if (error instanceof UnsafePathError) {
        console.error('[review] unsafe .soma/feedback:', error.reason)
      } else {
        // fs のエラー文には絶対パスが入るので、利用者には固定文言だけ見せる
        console.error('[review] failed to prepare .soma/feedback:', (error as NodeJS.ErrnoException).code ?? error)
      }
      throw new FeedbackError('bad_request', '.soma/feedback を安全に用意できません')
    }
    try {
      await ensureSomaExcluded(workdir)
    } catch {
      // git 管理外のフォルダでも差し戻し自体はできるようにする（除外設定は努力目標）
      console.warn('[review] could not add .soma/ to git exclude')
    }

    const filePath = path.join(realDir, `${fileId}.png`)
    // O_EXCL は既存ファイルを拒否する。O_NOFOLLOW_ANY（無い環境は open 後の fd の実パス確認）で、パスの途中の symlink も拒否する。
    // realDir は確認済みだが、確認から open までの間に .soma を外への symlink に差し替えられるため、パスの再確認では防げない
    const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL
    let handle: fsp.FileHandle
    try {
      handle = await openWithin(filePath, flags, realWorkdir, 0o600)
    } catch (error) {
      if (error instanceof OutsideRootError || (error as NodeJS.ErrnoException).code === 'ELOOP') {
        throw new FeedbackError('bad_request', '.soma/feedback が作業ディレクトリの外を指しています')
      }
      // ENOTDIR など。fs のエラー文には絶対パスが入るので、利用者には固定文言だけ見せる
      console.error('[review] failed to open feedback png:', (error as NodeJS.ErrnoException).code ?? error)
      throw new FeedbackError('bad_request', '.soma/feedback に画像を書けません')
    }
    try {
      await handle.writeFile(png)
    } catch (error) {
      console.error('[review] failed to write feedback png:', (error as NodeJS.ErrnoException).code ?? error)
      // 途中まで書けたファイルを残さない。open 済みの fd で空にしたうえで、同じファイルを指している場合だけ消す
      await handle.truncate(0).catch(() => undefined)
      await removeIfSameFile(handle, filePath)
      throw new FeedbackError('bad_request', '画像の書き込みに失敗しました')
    } finally {
      await handle.close().catch(() => undefined)
    }
    return filePath
  }

  private moveToInProgress(taskId: string): { taskMoved?: { taskId: string; column: 'in_progress'; order: number } } {
    const task = this.store.tasks.get(taskId)
    if (!task || task.column === 'in_progress') return {}
    const order = this.store.tasks.list({ projectId: task.projectId }).filter((t) => t.column === 'in_progress').length
    const moved = this.store.tasks.move(taskId, 'in_progress', order, { manual: false })
    if (!moved) return {}
    const event = { taskId, column: 'in_progress' as const, order: moved.order }
    for (const listener of [...this.listeners]) {
      try { listener(event) } catch { console.warn('[review] task-moved listener failed') }
    }
    return { taskMoved: event }
  }
}
