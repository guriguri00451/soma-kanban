import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import {
  parseGithubIssueUrl, type Project, type ProjectGithubSettings, type ServerMessage, type Task,
} from '@soma-kanban/shared'
import { describeGithubFailure, type GithubCli, type MediaBlob } from '../git/index.js'
import { NO_FOLLOW_FLAGS, openWithin } from '../review/safe-open.js'
import { sniffMediaType, type MediaStorage } from '../review/media-storage.js'
import type { Store } from '../store/index.js'

const MAX_TASK_TITLE_LENGTH = 200
const MAX_TASK_DESCRIPTION_LENGTH = 10_000
const MAX_PR_MEDIA_FILES = 8
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_VIDEO_BYTES = 20 * 1024 * 1024
const MAX_PR_MEDIA_TOTAL_BYTES = 40 * 1024 * 1024

const EXTENSION_BY_CONTENT_TYPE: Readonly<Record<string, string>> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
}

export type GithubFailureKind = 'repository_mismatch' | 'duplicate' | 'github'

/** HTTP 層が適切なステータスへ変換できるよう、失敗の種類を持たせる */
export class GithubTaskError extends Error {
  constructor(readonly kind: GithubFailureKind | 'nothing_to_retry' | 'disabled' | 'not_done', message: string) {
    super(message)
    this.name = 'GithubTaskError'
  }
}

export interface ImportedIssue {
  number: number
  url: string
  title: string
  description: string
}

interface PrMediaItem {
  label: string
  name: string
  kind: 'image' | 'video'
  blob: MediaBlob
}

export interface GithubTaskSyncDeps {
  store: Store
  media: MediaStorage
  cli: GithubCli
  publish: (message: ServerMessage) => void
}

const truncate = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

/**
 * タスクと GitHub の Issue / PR をつなぐ。外部通信（gh / git push）は、ここの各入口が
 * プロジェクトの設定を確かめてからだけ行う。設定 OFF のときは cli を一度も呼ばない。
 * 失敗は例外にせずタスクの githubError に記録する（作成や Done への移動を止めないため）。
 */
export class GithubTaskSync {
  private readonly inFlight = new Map<string, Promise<void>>()

  constructor(private readonly deps: GithubTaskSyncDeps) {}

  settingsOf(projectId: string): ProjectGithubSettings {
    return this.deps.store.githubSettings.get(projectId)
  }

  /** テストと終了処理のため、実行中の操作がすべて終わるのを待つ */
  async whenIdle(): Promise<void> {
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight.values()])
  }

  /**
   * 題名欄が Issue の URL だけで、Issue 連携が ON のときに、その Issue の題名・本文を返す。
   * 対象外（OFF・URL でない）なら undefined で、gh は呼ばない。取得できなければ GithubTaskError
   */
  async importIssue(project: Project, rawTitle: string): Promise<ImportedIssue | undefined> {
    const ref = parseGithubIssueUrl(rawTitle)
    if (!ref || !this.settingsOf(project.id).isIssueEnabled) return undefined
    try {
      const repo = await this.deps.cli.currentRepo(project.path)
      if (repo.owner.toLowerCase() !== ref.owner.toLowerCase() || repo.repo.toLowerCase() !== ref.repo.toLowerCase()) {
        // 別リポジトリの Issue を紐づけると、PR の Closes #n が無関係の Issue を指してしまう
        throw new GithubTaskError('repository_mismatch', `この Issue は別のリポジトリ（${ref.owner}/${ref.repo}）のものです`)
      }
      const issue = await this.deps.cli.viewIssue(project.path, ref)
      if (this.deps.store.tasks.list({ projectId: project.id }).some((task) => task.issueNumber === issue.number)) {
        throw new GithubTaskError('duplicate', `Issue #${issue.number} は既にタスクになっています`)
      }
      return {
        number: issue.number, url: issue.url,
        title: truncate(issue.title.trim() || `Issue #${issue.number}`, MAX_TASK_TITLE_LENGTH),
        description: truncate(issue.body, MAX_TASK_DESCRIPTION_LENGTH),
      }
    } catch (error) {
      if (error instanceof GithubTaskError) throw error
      throw new GithubTaskError('github', `Issue を取り込めませんでした: ${describeGithubFailure(error)}`)
    }
  }

  /** 作成直後のタスクに Issue を作る。失敗してもタスクは残し、エラーを記録して返す */
  async onTaskCreated(taskId: string): Promise<Task | undefined> {
    const task = this.deps.store.tasks.get(taskId)
    const project = task && this.deps.store.projects.get(task.projectId)
    if (!task || !project) return task
    if (!this.settingsOf(project.id).isIssueEnabled || task.issueNumber !== undefined) return task
    await this.guarded(`issue:${task.id}`, () => this.createIssue(task.id))
    return this.deps.store.tasks.get(task.id)
  }

  /** Done への移動で呼ぶ。子タスク・連携 OFF・PR 済みは何もしない。この関数は例外を投げない */
  async onTaskDone(taskId: string): Promise<void> {
    const task = this.deps.store.tasks.get(taskId)
    if (!task || task.column !== 'done' || task.parentId !== undefined || task.prUrl !== undefined) return
    if (!this.settingsOf(task.projectId).isPrEnabled) return
    await this.guarded(`pr:${task.id}`, () => this.createPr(task.id))
  }

  /** 記録されている失敗の操作をやり直す。やり直しも失敗なら、新しいエラーを載せたタスクを返す */
  async retry(taskId: string): Promise<Task | undefined> {
    const task = this.deps.store.tasks.get(taskId)
    if (!task) return undefined
    const operation = task.githubError?.operation
    if (operation === undefined) throw new GithubTaskError('nothing_to_retry', 'やり直す GitHub 操作はありません')
    const settings = this.settingsOf(task.projectId)
    if (operation === 'issue') {
      if (!settings.isIssueEnabled) throw new GithubTaskError('disabled', 'Issue 連携が OFF です')
      await this.guarded(`issue:${task.id}`, () => this.createIssue(task.id))
    } else {
      if (!settings.isPrEnabled) throw new GithubTaskError('disabled', 'PR 連携が OFF です')
      if (task.column !== 'done') throw new GithubTaskError('not_done', 'PR は Done のタスクだけ作れます')
      await this.guarded(`pr:${task.id}`, () => this.createPr(task.id))
    }
    return this.deps.store.tasks.get(task.id)
  }

  // 同じ操作の二重実行（Done の往復・再実行の連打）で PR や Issue が重複しないよう、実行中のものに相乗りする
  private guarded(key: string, run: () => Promise<void>): Promise<void> {
    const running = this.inFlight.get(key)
    if (running) return running
    const next = run().finally(() => this.inFlight.delete(key))
    this.inFlight.set(key, next)
    return next
  }

  private publishTask(taskId: string): void {
    const task = this.deps.store.tasks.get(taskId)
    if (task) this.deps.publish({ type: 'task:updated', task })
  }

  private recordFailure(taskId: string, operation: 'issue' | 'pr', error: unknown): void {
    const message = describeGithubFailure(error)
    console.warn(`[github] ${operation} failed for task ${taskId}: ${message}`)
    this.deps.store.tasks.setGithubError(taskId, { operation, message })
    this.publishTask(taskId)
  }

  private async createIssue(taskId: string): Promise<void> {
    const { store, cli } = this.deps
    const task = store.tasks.get(taskId)
    const project = task && store.projects.get(task.projectId)
    if (!task || !project) return
    try {
      const { labels } = this.settingsOf(project.id)
      await cli.ensureLabels(project.path, labels)
      const issue = await cli.createIssue(project.path, { title: task.title, body: task.description, labels })
      store.tasks.setIssue(task.id, issue)
      this.publishTask(task.id)
    } catch (error) {
      this.recordFailure(task.id, 'issue', error)
    }
  }

  private async createPr(taskId: string): Promise<void> {
    const { store, cli } = this.deps
    const task = store.tasks.get(taskId)
    const project = task && store.projects.get(task.projectId)
    if (!task || !project || task.prUrl !== undefined) return
    try {
      if (task.branch === undefined) {
        throw new Error('このタスクにはブランチがないため PR を作れません（worktree 付きで作ったタスクだけ対象です）')
      }
      const settings = this.settingsOf(project.id)
      const cwd = project.path
      await cli.pushBranch(cwd, task.branch)
      const existing = await cli.findOpenPr(cwd, task.branch)
      if (existing !== undefined) {
        store.tasks.setPr(task.id, existing)
        this.publishTask(task.id)
        return
      }
      const base = settings.baseBranch ?? await cli.defaultBranch(cwd)
      if (base === task.branch) throw new Error('base ブランチとタスクのブランチが同じため PR を作れません')
      await cli.ensureLabels(cwd, settings.labels)
      const media = await this.collectMedia(task, project)
      const published = media.length === 0 ? undefined : await cli.publishMedia(cwd, { taskId: task.id, blobs: media.map((item) => item.blob) })
      const body = buildPrBody({
        description: task.description,
        issueNumber: task.issueNumber,
        media: media.map((item) => ({ label: item.label, kind: item.kind, url: published!.urls.get(item.name)! })),
      })
      const url = await cli.createPr(cwd, { base, head: task.branch, title: task.title, body, labels: settings.labels })
      store.tasks.setPr(task.id, url)
      this.publishTask(task.id)
    } catch (error) {
      this.recordFailure(task.id, 'pr', error)
    }
  }

  /**
   * PR 本文に載せるメディア。赤ペンの書き込み画像を先に、残りはスクリーンショットなど新しい順。
   * 1 件読めなくても PR 作成は止めない（読めなかった分は載らないだけ）
   */
  private async collectMedia(task: Task, project: Project): Promise<PrMediaItem[]> {
    const { store, media } = this.deps
    const items: PrMediaItem[] = []
    let totalBytes = 0
    const add = (candidate: { label: string; prefix: string; contentType: string; content: Buffer }) => {
      if (items.length >= MAX_PR_MEDIA_FILES || totalBytes + candidate.content.length > MAX_PR_MEDIA_TOTAL_BYTES) return
      const extension = EXTENSION_BY_CONTENT_TYPE[candidate.contentType]
      if (!extension) return
      totalBytes += candidate.content.length
      const name = `${items.length + 1}-${candidate.prefix}.${extension}`
      items.push({
        label: candidate.label, name, kind: candidate.contentType.startsWith('video/') ? 'video' : 'image',
        blob: { name, content: candidate.content },
      })
    }

    const annotations = store.annotations.listByTask(task.id)
    const workdir = task.worktreePath ?? project.path
    for (const annotation of annotations) {
      const content = await readFileWithin(annotation.renderedPath, workdir, MAX_IMAGE_BYTES)
      if (content && sniffMediaType(content.subarray(0, 32))?.contentType === 'image/png') {
        add({ label: annotation.comment.trim().split('\n')[0] || '赤ペンの指摘', prefix: 'redpen', contentType: 'image/png', content })
      }
    }
    const annotatedMediaIds = new Set(annotations.map((annotation) => annotation.mediaId))
    const candidates = store.media.list({ taskId: task.id }).filter((item) => !annotatedMediaIds.has(item.id)).reverse()
    for (const item of candidates) {
      const resolved = media.resolveMediaFile(item.id)
      if (!resolved) continue
      const limit = resolved.contentType.startsWith('video/') ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES
      const content = await readFileWithin(resolved.path, path.dirname(resolved.path), limit)
      if (content) add({ label: item.source === 'capture' ? 'スクリーンショット' : 'エージェントの成果物', prefix: item.source, contentType: resolved.contentType, content })
    }
    return items
  }
}

/** シンボリックリンクをたどらずに開いて読む。読めない・大きすぎる・ルート外ならメディアを載せないだけにする */
async function readFileWithin(filePath: string, root: string, maxBytes: number): Promise<Buffer | undefined> {
  try {
    const realRoot = await fsp.realpath(root)
    const realParent = await fsp.realpath(path.dirname(filePath))
    if (realParent !== realRoot && !realParent.startsWith(realRoot + path.sep)) return undefined
    const handle = await openWithin(path.join(realParent, path.basename(filePath)), fs.constants.O_RDONLY | NO_FOLLOW_FLAGS, realRoot)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size === 0 || stat.size > maxBytes) return undefined
      return await handle.readFile()
    } finally {
      await handle.close()
    }
  } catch {
    return undefined
  }
}

export function buildPrBody(input: {
  description: string
  issueNumber?: number
  media: Array<{ label: string; kind: 'image' | 'video'; url: string }>
}): string {
  const sections: string[] = []
  if (input.description.trim() !== '') sections.push(input.description.trim())
  if (input.issueNumber !== undefined) sections.push(`Closes #${input.issueNumber}`)
  if (input.media.length > 0) {
    const lines = input.media.map((item) => (item.kind === 'image' ? `![${escapeAlt(item.label)}](${item.url})` : `- [${escapeAlt(item.label)}（動画）](${item.url})`))
    sections.push(['## メディア', ...lines].join('\n\n'))
  }
  return sections.join('\n\n')
}

// 画像の代替テキストに ] や改行が入ると Markdown が壊れるため、ここで落とす
const escapeAlt = (label: string): string => label.replace(/[\][\r\n]+/g, ' ').trim().slice(0, 80)
