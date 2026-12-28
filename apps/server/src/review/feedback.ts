import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { Annotation, CreateAnnotationRequest, Project, Task, TaskAnnotation, TaskColumn } from '@soma-kanban/shared'
import { ensureSomaExcluded } from '../git/index.js'
import type { AnnotationImageStore } from './annotation-images.js'
import { flattenForTerminal, SessionLaunchError, startSessionAndWaitUntilReady, type LaunchTiming, type SessionManager } from '../sessions/index.js'
import type { Store } from '../store/index.js'
import { ensureSafeDirectory, UnsafePathError } from './safe-dir.js'
import { openWithin, OutsideRootError } from './safe-open.js'

const MAX_COMMENT_CHARS = 2000
const EMPTY_COMMENT = '(コメントなし)'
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
  sessions: FeedbackSessions
  /** アップロード済みの合成画像の置き場 */
  images: AnnotationImageStore
  /** 送信後に呼ぶ。WS の入力と同じく StatusEngine.noteUserInput を渡す */
  noteUserInput?: (sessionId: string) => void
  /** テスト用。起動後の入力待ちの時間 */
  launchTiming?: LaunchTiming
  now?: () => Date
}

type FeedbackSessions = Pick<SessionManager, 'write' | 'start' | 'stop' | 'subscribe'>

const LAUNCH_ERROR_MESSAGES = {
  start_failed: 'セッションを起動できませんでした',
  exited: '起動したセッションがすぐに終了しました',
  timeout: '起動したセッションの準備が時間内に整いませんでした',
} as const

type LiveStatus = 'running' | 'waiting'
const isLive = (status: string): status is LiveStatus => status === 'running' || status === 'waiting'

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory()
  } catch {
    return false
  }
}

/** ユーザーのコメントを PTY に流す前の無害化。空なら固定文言にする */
export function sanitizeComment(comment: string): string {
  return flattenForTerminal(comment, MAX_COMMENT_CHARS) || EMPTY_COMMENT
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
  private readonly sessions: FeedbackSessions
  private readonly images: AnnotationImageStore
  private readonly noteUserInput?: (sessionId: string) => void
  private readonly launchTiming?: LaunchTiming
  private readonly listeners = new Set<(event: TaskMovedEvent) => void>()
  /**
   * タスクごとの起動中セッション。連打・並行リクエストで同じタスクに 2 つ起動しないための排他。
   * 後から来たものは拒否せず、同じ起動を待って自分の指示も届ける（拒否すると、画面は「失敗」だが先の 1 件は成功している状態になり、再送で重複しやすい）
   */
  private readonly launching = new Map<string, Promise<string>>()

  constructor(options: FeedbackServiceOptions) {
    this.store = options.store
    this.sessions = options.sessions
    this.images = options.images
    this.noteUserInput = options.noteUserInput
    this.launchTiming = options.launchTiming
  }

  async send(input: CreateAnnotationRequest): Promise<{ annotation: Annotation; taskMoved?: { taskId: string; column: 'in_progress'; order: number }; startedSessionId?: string }> {
    // ① 検証と送り先の確認（ここまでは何も書かない）
    const media = this.store.media.get(input.mediaId)
    const task = media && this.store.tasks.get(media.taskId)
    const project = task && this.store.projects.get(task.projectId)
    if (!media || !task || !project) throw new FeedbackError('not_found', 'メディアまたはタスクが見つかりません')
    if (input.frameMs !== undefined && (!Number.isFinite(input.frameMs) || input.frameMs < 0)) {
      throw new FeedbackError('bad_request', 'frameMs は 0 以上の数値で指定してください')
    }
    const imagePath = await this.uploadedImagePath(input.renderedImageId)
    // 起動が必要なのに起動できないとわかっている場合は、PNG を書く前に断る
    if (!this.launching.has(task.id) && !this.findTargetSession(task.id)) this.resolveLaunchSpec(task, project)

    // ② PNG を書く。ファイル名は Store の ID ではなくここで発行する UUID（ユーザー入力は使わない）
    const fileId = randomUUID()
    const renderedPath = await this.copyImage(task.worktreePath ?? project.path, fileId, imagePath)

    // ③ 端末へ送る。送れなければ PNG も残さない
    const frame = media.kind === 'video' && input.frameMs !== undefined ? formatFrame(input.frameMs) : ''
    const text = `レビュー指摘: ${sanitizeComment(input.comment)}。画像: .soma/feedback/${fileId}.png を確認して修正して${frame}`
    let target: { sessionId: string; startedSessionId?: string }
    try {
      target = await this.deliver(task, project, text)
    } catch (error) {
      await fsp.rm(renderedPath, { force: true })
      throw error
    }

    // ④ 送れたあとに記録する。失敗しても端末には届いているので、画像は残す
    // アップロード済みの一時ファイルは役目を終えたので消す（送れなかったときは再送のために残し、1 時間で掃除される）
    await this.images.remove(input.renderedImageId).catch((error) => {
      console.warn('[review] failed to remove uploaded annotation image:', (error as NodeJS.ErrnoException).code ?? 'unknown')
    })
    try {
      const annotation = this.store.annotations.create({
        mediaId: input.mediaId,
        ...(input.frameMs !== undefined && { frameMs: input.frameMs }),
        strokes: input.strokes,
        comment: input.comment,
        renderedPath,
      })
      const sent = this.store.annotations.markSent(annotation.id) ?? annotation
      return { annotation: sent, ...this.moveToInProgress(task.id), ...(target.startedSessionId && { startedSessionId: target.startedSessionId }) }
    } catch (error) {
      console.error('[review] feedback was sent but could not be recorded:', error)
      throw new Error('差し戻しは送信しましたが、記録に失敗しました')
    }
  }

  /** 画像なしの差し戻し。送信の経路と無害化は send と同じ */
  async sendText(taskId: string, comment: string): Promise<{ instruction: TaskAnnotation; startedSessionId?: string }> {
    const task = this.store.tasks.get(taskId)
    const project = task && this.store.projects.get(task.projectId)
    if (!task || !project) throw new FeedbackError('not_found', 'タスクが見つかりません')
    // 無害化の後で空かを見る。制御文字だけの入力で、中身の無い指示を送らないため
    const instructionText = flattenForTerminal(comment, MAX_COMMENT_CHARS)
    if (!instructionText) throw new FeedbackError('bad_request', '指示の文章を入力してください')

    const target = await this.deliver(task, project, `レビュー指摘: ${instructionText}`)
    try {
      const instruction = this.store.annotations.createSentInstruction(task.id, comment)
      this.moveToInProgress(task.id)
      return { instruction, ...(target.startedSessionId && { startedSessionId: target.startedSessionId }) }
    } catch (error) {
      console.error('[review] feedback was sent but could not be recorded:', error)
      throw new Error('差し戻しは送信しましたが、記録に失敗しました')
    }
  }

  onTaskMoved(listener: (event: TaskMovedEvent) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /**
   * 実行中のセッションが無ければ、直前と同じプリセット・cwd で起動して入力待ちを待ってから送る。
   * 末尾の \r はここで付ける 1 つだけ。text のユーザー由来の部分は無害化済みで、追加の入力や Enter を含められない
   */
  private async deliver(task: Task, project: Project, text: string): Promise<{ sessionId: string; startedSessionId?: string }> {
    const target = await this.ensureSession(task, project)
    try {
      this.sessions.write(target.sessionId, `${text}\r`)
      this.noteUserInput?.(target.sessionId)
    } catch (error) {
      console.error('[review] failed to write feedback to session:', error)
      throw new FeedbackError('session_not_running', 'セッションへ送信できませんでした')
    }
    return target
  }

  private findTargetSession(taskId: string): string | undefined {
    const candidates = this.store.sessions.list({ taskId }).filter((s) => isLive(s.status))
    // list は startedAt 昇順。同時刻でも後ろにあるほうを新しいものとして扱う
    return candidates.at(-1)?.id
  }

  /** 起動に必要な材料を確かめる。足りなければ固定文言で断る（絶対パス・内部の ID は文言に入れない） */
  private resolveLaunchSpec(task: Task, project: Project): { presetId: string } {
    const previous = this.store.sessions.list({ taskId: task.id }).filter((s) => !isLive(s.status)).at(-1)
    if (!previous) throw new FeedbackError('session_not_running', '実行中のセッションがなく、再起動する元のセッションもありません')
    if (!this.store.presets.get(previous.presetId)) throw new FeedbackError('session_not_running', '直前のセッションのプリセットが見つからないため、再起動できません')
    if (!isDirectory(task.worktreePath ?? project.path)) throw new FeedbackError('session_not_running', '作業フォルダが見つからないため、セッションを再起動できません')
    return { presetId: previous.presetId }
  }

  private async ensureSession(task: Task, project: Project): Promise<{ sessionId: string; startedSessionId?: string }> {
    // ここから launching.set までに await を挟まない（挟むと同時に 2 つ起動する）
    // 起動中を先に見る。起動直後の新セッションは DB 上すでに running なので、先に findTargetSession を見ると
    // 準備完了（静穏）前の PTY へ入力が届いてしまう。待っていた側は起動が失敗すれば同じ固定文言で失敗する
    const inFlight = this.launching.get(task.id)
    if (inFlight) return { sessionId: await inFlight }
    const live = this.findTargetSession(task.id)
    if (live) return { sessionId: live }

    const { presetId } = this.resolveLaunchSpec(task, project)
    const launch = this.launchSession(task, presetId).finally(() => this.launching.delete(task.id))
    this.launching.set(task.id, launch)
    const sessionId = await launch
    return { sessionId, startedSessionId: sessionId }
  }

  private async launchSession(task: Task, presetId: string): Promise<string> {
    // 起動でカードは In Progress へ自動で動く。失敗したときは、動く前の位置へ戻す
    const before = this.store.tasks.get(task.id)
    try {
      const session = await startSessionAndWaitUntilReady(this.sessions, { taskId: task.id, presetId }, this.launchTiming)
      return session.id
    } catch (error) {
      if (before) this.restoreTaskPosition(before)
      if (error instanceof SessionLaunchError) throw new FeedbackError('session_not_running', LAUNCH_ERROR_MESSAGES[error.failure])
      console.error('[review] failed to launch session for feedback:', error instanceof Error ? error.name : 'unknown error')
      throw new FeedbackError('session_not_running', LAUNCH_ERROR_MESSAGES.start_failed)
    }
  }

  /** 失敗終了（exit≠0）は StatusEngine がカードを戻さないので、列が変わっていれば自分で戻す */
  private restoreTaskPosition(before: Task): void {
    const current = this.store.tasks.get(before.id)
    if (!current || current.column === before.column) return
    const moved = this.store.tasks.move(before.id, before.column, before.order, { manual: before.manualOverride })
    if (moved) this.emitTaskMoved({ taskId: before.id, column: moved.column, order: moved.order })
  }

  private emitTaskMoved(event: TaskMovedEvent): void {
    for (const listener of [...this.listeners]) {
      try { listener(event) } catch { console.warn('[review] task-moved listener failed') }
    }
  }

  /** アップロード済みの画像。ID の形が不正・未アップロード・期限切れは同じ固定文言で断る */
  private async uploadedImagePath(imageId: unknown): Promise<string> {
    const imagePath = typeof imageId === 'string' ? this.images.pathOf(imageId) : undefined
    const isUploaded = imagePath !== undefined && (await fsp.stat(imagePath).then((s) => s.isFile(), () => false))
    if (!imagePath || !isUploaded) {
      throw new FeedbackError('bad_request', '画像がアップロードされていないか、期限切れです。もう一度送ってください')
    }
    return imagePath
  }

  private async copyImage(workdir: string, fileId: string, imagePath: string): Promise<string> {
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
      // 大きい画像でもメモリに載せないよう、ストリームで写す。失敗時に同じ fd で空にして後始末するため、
      // fd は閉じない writeFile(stream) を使う（handle.createWriteStream は autoClose を切ると close() が終わらなくなる）
      await handle.writeFile(fs.createReadStream(imagePath))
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
    this.emitTaskMoved(event)
    return { taskMoved: event }
  }
}
