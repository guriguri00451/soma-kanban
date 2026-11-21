import { randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Annotation, CreateAnnotationRequest, TaskColumn } from '@soma-kanban/shared'
import { ensureSomaExcluded } from '../git/index.js'
import type { SessionManager } from '../sessions/index.js'
import type { Store } from '../store/index.js'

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
  // eslint-disable-next-line no-control-regex
  const withoutControls = flattened.replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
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

export class FeedbackService {
  private readonly store: Store
  private readonly sessions: Pick<SessionManager, 'write'>
  private readonly listeners = new Set<(event: TaskMovedEvent) => void>()

  constructor(options: FeedbackServiceOptions) {
    this.store = options.store
    this.sessions = options.sessions
  }

  async send(input: CreateAnnotationRequest): Promise<{ annotation: Annotation; taskMoved?: { taskId: string; column: 'in_progress'; order: number } }> {
    const media = this.store.media.get(input.mediaId)
    const task = media && this.store.tasks.get(media.taskId)
    const project = task && this.store.projects.get(task.projectId)
    if (!media || !task || !project) throw new FeedbackError('not_found', 'メディアまたはタスクが見つかりません')
    if (input.frameMs !== undefined && (!Number.isFinite(input.frameMs) || input.frameMs < 0)) {
      throw new FeedbackError('bad_request', 'frameMs は 0 以上の数値で指定してください')
    }
    const png = decodePng(input.renderedPngBase64)

    // 書き出す前に送り先を確認する（送れないなら画像も Annotation も残さない）
    const sessionId = this.findTargetSession(task.id)
    if (!sessionId) throw new FeedbackError('session_not_running', '実行中のセッションがありません')

    const workdir = task.worktreePath ?? project.path
    const annotation = await this.persist(workdir, png, input)

    const frame = media.kind === 'video' && input.frameMs !== undefined ? formatFrame(input.frameMs) : ''
    // 末尾の \r はここで付ける 1 つだけ。ユーザー由来の文字列は無害化済みで、追加の入力や Enter を含められない
    const text = `レビュー指摘: ${sanitizeComment(input.comment)}。画像: ${path.join('.soma', 'feedback', path.basename(annotation.renderedPath))} を確認して修正して${frame}\r`
    try {
      this.sessions.write(sessionId, text)
    } catch (error) {
      throw new FeedbackError('session_not_running', `セッションへ送信できません: ${error instanceof Error ? error.message : String(error)}`)
    }

    const sent = this.store.annotations.markSent(annotation.id) ?? annotation
    return { annotation: sent, ...this.moveToInProgress(task.id) }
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

  /** 画像を書き出して Annotation を作る。annotationId は Store が発行するため、行を作ってから書く */
  private async persist(workdir: string, png: Buffer, input: CreateAnnotationRequest): Promise<Annotation> {
    const feedbackDir = path.join(workdir, FEEDBACK_DIR)
    await fsp.mkdir(feedbackDir, { recursive: true, mode: 0o700 })
    await this.assertInside(workdir, feedbackDir)
    try {
      await ensureSomaExcluded(workdir)
    } catch {
      // git 管理外のフォルダでも差し戻し自体はできるようにする（除外設定は努力目標）
      console.warn('[review] could not add .soma/ to git exclude')
    }

    // Store には renderedPath の更新が無く、Annotation の id は登録後にしか分からない。
    // そのためファイル名には Store 外で発行した UUID を使う（ユーザー入力は使わない）
    const renderedPath = path.join(feedbackDir, `${randomUUID()}.png`)
    // 'wx': 既存ファイル（やシンボリックリンク）を上書きしない。DB 登録より先に書き、失敗したら行を残さない
    await fsp.writeFile(renderedPath, png, { flag: 'wx', mode: 0o600 })
    try {
      return this.store.annotations.create({
        mediaId: input.mediaId,
        ...(input.frameMs !== undefined && { frameMs: input.frameMs }),
        strokes: input.strokes,
        comment: input.comment,
        renderedPath,
      })
    } catch (error) {
      await fsp.rm(renderedPath, { force: true })
      throw error
    }
  }

  private async assertInside(workdir: string, dir: string): Promise<void> {
    const [realWorkdir, realDir] = await Promise.all([fsp.realpath(workdir), fsp.realpath(dir)])
    if (!realDir.startsWith(realWorkdir + path.sep)) {
      throw new FeedbackError('bad_request', '.soma/feedback が作業ディレクトリの外を指しています')
    }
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
