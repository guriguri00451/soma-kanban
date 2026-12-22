import { randomUUID } from 'node:crypto'
import type {
  Annotation, AgentPreset, Media, MediaKind, MediaSource, PlayConfig, Project, ProjectSource, TaskAnnotation,
  FinishMode, OrchestrationState, ProjectChatEntry, ProjectGithubSettings, ScanRoot, Session, TaskAttachment, AttachmentMime, SessionLog, SessionStatus, Stroke, Task, TaskColumn, TaskGithubError, TaskRole,
} from '@soma-kanban/shared'
import { DEFAULT_GITHUB_SETTINGS } from '@soma-kanban/shared'
import { transaction, type Db } from './db.js'

type Row = Record<string, any>

const now = () => new Date().toISOString()
// node:sqlite は undefined をバインドできないので null に寄せる
const nul = <T>(value: T | undefined): T | null => (value === undefined ? null : value)

const ORPHANABLE: SessionStatus[] = ['starting', 'running', 'waiting']

const toProject = (r: Row): Project => ({
  id: r.id, name: r.name, path: r.path, source: r.source, isActive: r.is_active === 1, finishMode: r.finish_mode,
  sharedFiles: JSON.parse(r.shared_files),
  ...(r.root_id !== null && { rootId: r.root_id }),
})
const toPreset = (r: Row): AgentPreset => ({
  id: r.id, name: r.name, command: r.command, args: JSON.parse(r.args), env: JSON.parse(r.env),
})
const toTask = (r: Row): Task => ({
  id: r.id, projectId: r.project_id, title: r.title, description: r.description,
  column: r.column_name, order: r.position, manualOverride: r.manual_override === 1,
  ...(r.branch !== null && { branch: r.branch }),
  ...(r.worktree_path !== null && { worktreePath: r.worktree_path }),
  ...(r.parent_id !== null && { parentId: r.parent_id }),
  ...(r.role !== null && { role: r.role }),
  ...(r.orchestration_state !== null && { orchestrationState: r.orchestration_state }),
  ...(r.issue_number !== null && { issueNumber: r.issue_number }),
  ...(r.issue_url !== null && { issueUrl: r.issue_url }),
  ...(r.pr_url !== null && { prUrl: r.pr_url }),
  ...(r.github_error_operation !== null && {
    githubError: { operation: r.github_error_operation, message: r.github_error_message ?? '' },
  }),
  createdAt: r.created_at, updatedAt: r.updated_at,
})
const toSession = (r: Row): Session => ({
  id: r.id, taskId: r.task_id, presetId: r.preset_id, status: r.status,
  ...(r.exit_code !== null && { exitCode: r.exit_code }),
  ...(r.pid !== null && { pid: r.pid }),
  startedAt: r.started_at,
  ...(r.ended_at !== null && { endedAt: r.ended_at }),
}) as Session
const toMedia = (r: Row): Media => ({
  id: r.id, taskId: r.task_id, ...(r.session_id !== null && { sessionId: r.session_id }),
  kind: r.kind, source: r.source, path: r.path, createdAt: r.created_at,
})
const toAttachment = (r: Row): TaskAttachment => ({
  id: r.id, taskId: r.task_id, fileName: r.file_name, mime: r.mime, sizeBytes: r.size_bytes, createdAt: r.created_at,
  ...(r.edited_mime !== null && {
    edited: { mime: r.edited_mime, sizeBytes: r.edited_size_bytes, revision: r.edited_revision, editedAt: r.edited_at },
  }),
})
const toAnnotation = (r: Row): Annotation => ({
  id: r.id, mediaId: r.media_id, ...(r.frame_ms !== null && { frameMs: r.frame_ms }),
  strokes: JSON.parse(r.strokes), comment: r.comment, renderedPath: r.rendered_path,
  ...(r.sent_at !== null && { sentAt: r.sent_at }),
})

const toChatEntry = (r: Row): ProjectChatEntry => ({
  id: r.id, role: r.role, content: r.content,
  ...(r.drafts !== null && { drafts: JSON.parse(r.drafts) }),
  ...(r.usage !== null && { usage: JSON.parse(r.usage) }),
  createdAt: r.created_at,
})

export type NewChatEntry = Pick<ProjectChatEntry, 'role' | 'content' | 'drafts' | 'usage'>

export function createProjectChatRepo(db: Db) {
  const insert = (projectId: string, entry: NewChatEntry): ProjectChatEntry => {
    const saved: ProjectChatEntry = { id: randomUUID(), ...entry, createdAt: now() }
    db.prepare('INSERT INTO project_chat_entries (id, project_id, role, content, drafts, usage, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(saved.id, projectId, saved.role, saved.content,
        saved.drafts ? JSON.stringify(saved.drafts) : null, saved.usage ? JSON.stringify(saved.usage) : null, saved.createdAt)
    return saved
  }

  return {
    list: (projectId: string): ProjectChatEntry[] =>
      (db.prepare('SELECT * FROM project_chat_entries WHERE project_id = ? ORDER BY seq').all(projectId) as Row[]).map(toChatEntry),
    /** 発言と返答は必ず組で残す（片方だけの履歴を作らない） */
    addExchange(projectId: string, user: NewChatEntry, assistant: NewChatEntry): [ProjectChatEntry, ProjectChatEntry] {
      return transaction(db, () => [insert(projectId, user), insert(projectId, assistant)])
    },
    clear(projectId: string): void {
      db.prepare('DELETE FROM project_chat_entries WHERE project_id = ?').run(projectId)
    },
  }
}

export function createProjectRepo(db: Db) {
  return {
    list: (): Project[] => (db.prepare('SELECT * FROM projects ORDER BY name, id').all() as Row[]).map(toProject),
    get(id: string): Project | undefined {
      const row = db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Row | undefined
      return row && toProject(row)
    },
    findByPath(path: string): Project | undefined {
      const row = db.prepare('SELECT * FROM projects WHERE path = ?').get(path) as Row | undefined
      return row && toProject(row)
    },
    create(input: { name: string; path: string; source: ProjectSource; rootId?: string; isActive?: boolean }): Project {
      const id = randomUUID()
      db.prepare('INSERT INTO projects (id, name, path, source, root_id, is_active) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, input.name, input.path, input.source, nul(input.rootId), (input.isActive ?? true) ? 1 : 0)
      return this.get(id)!
    },
    /** 指定した項目だけを変える */
    update(id: string, changes: { isActive?: boolean; finishMode?: FinishMode; sharedFiles?: string[] }): Project | undefined {
      const isActive = changes.isActive === undefined ? null : Number(changes.isActive)
      const sharedFiles = changes.sharedFiles === undefined ? null : JSON.stringify(changes.sharedFiles)
      db.prepare(`UPDATE projects SET is_active = COALESCE(?, is_active), finish_mode = COALESCE(?, finish_mode),
        shared_files = COALESCE(?, shared_files) WHERE id = ?`)
        .run(isActive, nul(changes.finishMode), sharedFiles, id)
      return this.get(id)
    },
    delete(id: string): boolean {
      return Number(db.prepare('DELETE FROM projects WHERE id = ?').run(id).changes) > 0
    },
  }
}

export function createScanRootRepo(db: Db) {
  return {
    list: (): ScanRoot[] => db.prepare('SELECT id, path FROM scan_roots ORDER BY path').all() as unknown as ScanRoot[],
    create(input: { path: string }): ScanRoot {
      const id = randomUUID()
      db.prepare('INSERT INTO scan_roots (id, path) VALUES (?, ?)').run(id, input.path)
      return { id, path: input.path }
    },
    delete(id: string): boolean {
      return Number(db.prepare('DELETE FROM scan_roots WHERE id = ?').run(id).changes) > 0
    },
  }
}

export function createPresetRepo(db: Db) {
  return {
    list: (): AgentPreset[] => (db.prepare('SELECT * FROM presets ORDER BY name, id').all() as Row[]).map(toPreset),
    get(id: string): AgentPreset | undefined {
      const row = db.prepare('SELECT * FROM presets WHERE id = ?').get(id) as Row | undefined
      return row && toPreset(row)
    },
    create(input: Omit<AgentPreset, 'id'>): AgentPreset {
      const id = randomUUID()
      db.prepare('INSERT INTO presets (id, name, command, args, env) VALUES (?, ?, ?, ?, ?)')
        .run(id, input.name, input.command, JSON.stringify(input.args), JSON.stringify(input.env))
      return this.get(id)!
    },
    update(id: string, patch: Partial<Omit<AgentPreset, 'id'>>): AgentPreset | undefined {
      const current = this.get(id)
      if (!current) return undefined
      const next = { ...current, ...patch }
      db.prepare('UPDATE presets SET name = ?, command = ?, args = ?, env = ? WHERE id = ?')
        .run(next.name, next.command, JSON.stringify(next.args), JSON.stringify(next.env), id)
      return this.get(id)
    },
    delete(id: string): boolean {
      return Number(db.prepare('DELETE FROM presets WHERE id = ?').run(id).changes) > 0
    },
  }
}

export function createTaskRepo(db: Db) {
  const idsInColumn = (projectId: string, column: TaskColumn, excludeId?: string): string[] =>
    (db.prepare('SELECT id FROM tasks WHERE project_id = ? AND column_name = ? ORDER BY position, created_at, id').all(projectId, column) as Row[])
      .map((r) => r.id as string)
      .filter((id) => id !== excludeId)

  const renumber = (ids: string[]) => {
    const stmt = db.prepare('UPDATE tasks SET position = ? WHERE id = ?')
    ids.forEach((id, index) => stmt.run(index, id))
  }

  return {
    list(filter: { projectId?: string } = {}): Task[] {
      const rows = filter.projectId === undefined
        ? db.prepare('SELECT * FROM tasks ORDER BY column_name, position, id').all()
        : db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY column_name, position, id').all(filter.projectId)
      return (rows as Row[]).map(toTask)
    },
    get(id: string): Task | undefined {
      const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined
      return row && toTask(row)
    },
    /** 親の直下の子（作成順）。孫は持たない設計なので 1 階層だけ返す */
    listChildren(parentId: string): Task[] {
      return (db.prepare('SELECT * FROM tasks WHERE parent_id = ? ORDER BY created_at, id').all(parentId) as Row[]).map(toTask)
    },
    create(input: {
      projectId: string; title: string; description?: string; branch?: string; worktreePath?: string
      parentId?: string; role?: TaskRole; orchestrationState?: OrchestrationState
    }): Task {
      const id = randomUUID()
      const timestamp = now()
      const position = idsInColumn(input.projectId, 'todo').length
      db.prepare(`INSERT INTO tasks (id, project_id, title, description, column_name, position, manual_override, branch, worktree_path,
          parent_id, role, orchestration_state, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'todo', ?, 0, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, input.projectId, input.title, input.description ?? '', position, nul(input.branch), nul(input.worktreePath),
          nul(input.parentId), nul(input.role), nul(input.orchestrationState), timestamp, timestamp)
      return this.get(id)!
    },
    /** orchestrationState は null で解除（undefined は変更なし）。parentId / role は作成時に固定で更新しない */
    update(id: string, patch: {
      title?: string; description?: string; branch?: string; worktreePath?: string; orchestrationState?: OrchestrationState | null
    }): Task | undefined {
      const current = this.get(id)
      if (!current) return undefined
      const { orchestrationState: statePatch, ...rest } = patch
      const next = { ...current, ...rest }
      const state = statePatch === undefined ? current.orchestrationState : statePatch
      db.prepare('UPDATE tasks SET title = ?, description = ?, branch = ?, worktree_path = ?, orchestration_state = ?, updated_at = ? WHERE id = ?')
        .run(next.title, next.description, nul(next.branch), nul(next.worktreePath), nul(state), now(), id)
      return this.get(id)
    },
    /** 作成した Issue（または取り込んだ Issue）との紐づけ。成功したので前回の Issue エラーは消す */
    setIssue(id: string, issue: { number: number; url: string }): Task | undefined {
      db.prepare(`UPDATE tasks SET issue_number = ?, issue_url = ?,
          github_error_operation = CASE WHEN github_error_operation = 'issue' THEN NULL ELSE github_error_operation END,
          github_error_message = CASE WHEN github_error_operation = 'issue' THEN NULL ELSE github_error_message END,
          updated_at = ? WHERE id = ?`)
        .run(issue.number, issue.url, now(), id)
      return this.get(id)
    },
    setPr(id: string, url: string): Task | undefined {
      db.prepare(`UPDATE tasks SET pr_url = ?,
          github_error_operation = CASE WHEN github_error_operation = 'pr' THEN NULL ELSE github_error_operation END,
          github_error_message = CASE WHEN github_error_operation = 'pr' THEN NULL ELSE github_error_message END,
          updated_at = ? WHERE id = ?`)
        .run(url, now(), id)
      return this.get(id)
    },
    /** null で消す。操作ごとに 1 件だけ持つので、後から起きた失敗が前の失敗を上書きする */
    setGithubError(id: string, error: TaskGithubError | null): Task | undefined {
      db.prepare('UPDATE tasks SET github_error_operation = ?, github_error_message = ?, updated_at = ? WHERE id = ?')
        .run(nul(error?.operation), nul(error?.message), now(), id)
      return this.get(id)
    },
    delete(id: string): boolean {
      return transaction(db, () => {
        const task = this.get(id)
        if (!task) return false
        db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
        renumber(idsInColumn(task.projectId, task.column))
        return true
      })
    },
    /** `order` は移動先の列での挿入位置（範囲外は端に丸める）。移動元・移動先とも 0 から振り直す */
    move(id: string, column: TaskColumn, order: number, options: { manual: boolean }): Task | undefined {
      return transaction(db, () => {
        const task = this.get(id)
        if (!task) return undefined
        const destination = idsInColumn(task.projectId, column, id)
        const index = Math.max(0, Math.min(Math.trunc(order), destination.length))
        destination.splice(index, 0, id)
        db.prepare('UPDATE tasks SET column_name = ?, manual_override = ?, updated_at = ? WHERE id = ?')
          .run(column, options.manual ? 1 : 0, now(), id)
        renumber(destination)
        if (task.column !== column) renumber(idsInColumn(task.projectId, task.column))
        return this.get(id)
      })
    },
  }
}

export function createSessionRepo(db: Db) {
  return {
    list(filter: { taskId?: string } = {}): Session[] {
      const rows = filter.taskId === undefined
        ? db.prepare('SELECT * FROM sessions ORDER BY started_at, id').all()
        : db.prepare('SELECT * FROM sessions WHERE task_id = ? ORDER BY started_at, id').all(filter.taskId)
      return (rows as Row[]).map(toSession)
    },
    get(id: string): Session | undefined {
      const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined
      return row && toSession(row)
    },
    create(input: { taskId: string; presetId: string }): Session {
      const id = randomUUID()
      db.prepare("INSERT INTO sessions (id, task_id, preset_id, status, started_at) VALUES (?, ?, ?, 'starting', ?)")
        .run(id, input.taskId, input.presetId, now())
      return this.get(id)!
    },
    updateStatus(id: string, status: SessionStatus, extra: { exitCode?: number; pid?: number } = {}): Session | undefined {
      if (extra.exitCode !== undefined && status !== 'exited') {
        throw new Error(`exitCode can only be set when status is 'exited' (got '${status}')`)
      }
      const result = db.prepare(`UPDATE sessions SET status = ?,
          exit_code = CASE WHEN ? = 'exited' THEN ? ELSE NULL END,
          pid = COALESCE(?, pid),
          ended_at = CASE WHEN ? = 'exited' THEN ? ELSE NULL END
        WHERE id = ?`)
        .run(status, status, nul(extra.exitCode), nul(extra.pid), status, now(), id)
      return Number(result.changes) > 0 ? this.get(id) : undefined
    },
    markRunningAsOrphaned(): number {
      const marks = ORPHANABLE.map(() => '?').join(', ')
      return Number(db.prepare(`UPDATE sessions SET status = 'orphaned' WHERE status IN (${marks})`).run(...ORPHANABLE).changes)
    },
  }
}

export function createLogRepo(db: Db) {
  return {
    append(sessionId: string, chunk: string): SessionLog {
      return transaction(db, () => {
        const row = db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM session_logs WHERE session_id = ?').get(sessionId) as Row
        const seq = Number(row.next)
        db.prepare('INSERT INTO session_logs (session_id, seq, chunk) VALUES (?, ?, ?)').run(sessionId, seq, chunk)
        return { sessionId, seq, chunk }
      })
    },
    list(sessionId: string, options: { afterSeq?: number } = {}): SessionLog[] {
      const rows = db.prepare('SELECT session_id, seq, chunk FROM session_logs WHERE session_id = ? AND seq > ? ORDER BY seq')
        .all(sessionId, options.afterSeq ?? 0) as Row[]
      return rows.map((r) => ({ sessionId: r.session_id, seq: r.seq, chunk: r.chunk }))
    },
    /** 末尾から最大 `maxBytes`（UTF-8）分を返す。先頭がマルチバイト文字の途中にならないよう、はみ出した分も切り捨てる */
    tail(sessionId: string, maxBytes: number): string {
      if (maxBytes <= 0) return ''
      const pageSize = 64
      const parts: Buffer[] = []
      let collectedBytes = 0
      let beforeSeq = Number.MAX_SAFE_INTEGER
      // 新しい側から必要な分だけ読む。終了済みセッションの全ログを読み込まないため
      while (collectedBytes < maxBytes) {
        const rows = db.prepare('SELECT seq, chunk FROM session_logs WHERE session_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?')
          .all(sessionId, beforeSeq, pageSize) as Row[]
        if (rows.length === 0) break
        for (const row of rows) {
          const bytes = Buffer.from(row.chunk as string)
          parts.unshift(bytes)
          collectedBytes += bytes.length
          beforeSeq = row.seq
        }
      }
      const joined = Buffer.concat(parts)
      let start = Math.max(0, joined.length - maxBytes)
      while (start < joined.length && (joined[start]! & 0b1100_0000) === 0b1000_0000) start++
      return joined.subarray(start).toString()
    },
  }
}

export function createPlayConfigRepo(db: Db) {
  return {
    get(projectId: string): PlayConfig | undefined {
      const r = db.prepare('SELECT * FROM play_configs WHERE project_id = ?').get(projectId) as Row | undefined
      if (!r) return undefined
      return {
        projectId: r.project_id,
        ...(r.command !== null && { command: r.command }),
        ...(r.ready_pattern !== null && { readyPattern: r.ready_pattern }),
      }
    },
    upsert(projectId: string, input: { command?: string; readyPattern?: string }): PlayConfig {
      db.prepare(`INSERT INTO play_configs (project_id, command, ready_pattern) VALUES (?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET command = excluded.command, ready_pattern = excluded.ready_pattern`)
        .run(projectId, nul(input.command), nul(input.readyPattern))
      return this.get(projectId)!
    },
  }
}

export function createGithubSettingsRepo(db: Db) {
  return {
    /** 行が無いプロジェクトは全項目 OFF */
    get(projectId: string): ProjectGithubSettings {
      const r = db.prepare('SELECT * FROM project_github_settings WHERE project_id = ?').get(projectId) as Row | undefined
      if (!r) return { ...DEFAULT_GITHUB_SETTINGS, labels: [] }
      return {
        isIssueEnabled: r.is_issue_enabled === 1,
        isPrEnabled: r.is_pr_enabled === 1,
        ...(r.base_branch !== null && { baseBranch: r.base_branch }),
        labels: JSON.parse(r.labels),
      }
    },
    upsert(projectId: string, input: ProjectGithubSettings): ProjectGithubSettings {
      db.prepare(`INSERT INTO project_github_settings (project_id, is_issue_enabled, is_pr_enabled, base_branch, labels)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET is_issue_enabled = excluded.is_issue_enabled,
          is_pr_enabled = excluded.is_pr_enabled, base_branch = excluded.base_branch, labels = excluded.labels`)
        .run(projectId, input.isIssueEnabled ? 1 : 0, input.isPrEnabled ? 1 : 0, nul(input.baseBranch), JSON.stringify(input.labels))
      return this.get(projectId)
    },
  }
}

export function createMediaRepo(db: Db) {
  return {
    create(input: { taskId: string; sessionId?: string; kind: MediaKind; source: MediaSource; path: string }): Media {
      const id = randomUUID()
      db.prepare('INSERT INTO media (id, task_id, session_id, kind, source, path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, input.taskId, nul(input.sessionId), input.kind, input.source, input.path, now())
      return this.get(id)!
    },
    list(filter: { taskId: string }): Media[] {
      return (db.prepare('SELECT * FROM media WHERE task_id = ? ORDER BY created_at, id').all(filter.taskId) as Row[]).map(toMedia)
    },
    get(id: string): Media | undefined {
      const row = db.prepare('SELECT * FROM media WHERE id = ?').get(id) as Row | undefined
      return row && toMedia(row)
    },
  }
}

export function createAttachmentRepo(db: Db) {
  return {
    /** 上限チェックと INSERT を 1 トランザクションにして、同時アップロードで上限を超えないようにする */
    create(input: { id: string; taskId: string; fileName: string; mime: AttachmentMime; sizeBytes: number }, maxPerTask: number): TaskAttachment {
      return transaction(db, () => {
        const { count } = db.prepare('SELECT COUNT(*) AS count FROM task_attachments WHERE task_id = ?').get(input.taskId) as { count: number }
        if (count >= maxPerTask) throw new AttachmentLimitError(maxPerTask)
        db.prepare('INSERT INTO task_attachments (id, task_id, file_name, mime, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
          .run(input.id, input.taskId, input.fileName, input.mime, input.sizeBytes, now())
        return this.get(input.id)!
      })
    },
    list(taskId: string): TaskAttachment[] {
      return (db.prepare('SELECT * FROM task_attachments WHERE task_id = ? ORDER BY created_at, rowid').all(taskId) as Row[]).map(toAttachment)
    },
    get(id: string): TaskAttachment | undefined {
      const row = db.prepare('SELECT * FROM task_attachments WHERE id = ?').get(id) as Row | undefined
      return row && toAttachment(row)
    },
    setEdited(id: string, edited: { mime: AttachmentMime; sizeBytes: number }): TaskAttachment | undefined {
      db.prepare('UPDATE task_attachments SET edited_mime = ?, edited_size_bytes = ?, edited_at = ?, edited_revision = edited_revision + 1 WHERE id = ?')
        .run(edited.mime, edited.sizeBytes, now(), id)
      return this.get(id)
    },
    clearEdited(id: string): TaskAttachment | undefined {
      db.prepare('UPDATE task_attachments SET edited_mime = NULL, edited_size_bytes = NULL, edited_at = NULL WHERE id = ?').run(id)
      return this.get(id)
    },
    delete(id: string): boolean {
      return Number(db.prepare('DELETE FROM task_attachments WHERE id = ?').run(id).changes) > 0
    },
    deleteByTask(taskId: string): number {
      return Number(db.prepare('DELETE FROM task_attachments WHERE task_id = ?').run(taskId).changes)
    },
  }
}

export class AttachmentLimitError extends Error {
  constructor(maxPerTask: number) {
    super(`attachments exceed the limit of ${maxPerTask} per task`)
    this.name = 'AttachmentLimitError'
  }
}

export function createAnnotationRepo(db: Db) {
  return {
    /** タスクのメディアに付いた書き込み（赤ペン）を作成順に返す */
    listByTask(taskId: string): Annotation[] {
      return (db.prepare(`SELECT a.* FROM annotations a JOIN media m ON m.id = a.media_id
        WHERE m.task_id = ? ORDER BY a.rowid`).all(taskId) as Row[]).map(toAnnotation)
    },
    create(input: { mediaId: string; frameMs?: number; strokes: Stroke[]; comment: string; renderedPath: string }): Annotation {
      const id = randomUUID()
      db.prepare('INSERT INTO annotations (id, media_id, frame_ms, strokes, comment, rendered_path) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, input.mediaId, nul(input.frameMs), JSON.stringify(input.strokes), input.comment, input.renderedPath)
      return this.get(id)!
    },
    get(id: string): Annotation | undefined {
      const row = db.prepare('SELECT * FROM annotations WHERE id = ?').get(id) as Row | undefined
      return row && toAnnotation(row)
    },
    listSentByTask(taskId: string): TaskAnnotation[] {
      const rows = db.prepare(`
        SELECT a.id, a.media_id, a.frame_ms, a.comment, a.sent_at, a.rowid AS seq FROM annotations a
        JOIN media m ON m.id = a.media_id
        WHERE m.task_id = ? AND a.sent_at IS NOT NULL
        UNION ALL
        SELECT id, NULL, NULL, comment, sent_at, rowid FROM task_instructions WHERE task_id = ?
        ORDER BY sent_at, seq
      `).all(taskId, taskId) as Row[]
      return rows.map((r) => ({
        id: r.id as string,
        ...(r.media_id !== null && { mediaId: r.media_id as string }),
        ...(r.frame_ms !== null && { frameMs: r.frame_ms as number }),
        comment: r.comment as string,
        sentAt: r.sent_at as string,
      }))
    },
    /** 送信できた文章だけの差し戻しを残す。未送信の状態は持たない */
    createSentInstruction(taskId: string, comment: string): TaskAnnotation {
      const instruction = { id: randomUUID(), comment, sentAt: now() }
      db.prepare('INSERT INTO task_instructions (id, task_id, comment, sent_at) VALUES (?, ?, ?, ?)')
        .run(instruction.id, taskId, instruction.comment, instruction.sentAt)
      return instruction
    },
    markSent(id: string): Annotation | undefined {
      db.prepare('UPDATE annotations SET sent_at = ? WHERE id = ?').run(now(), id)
      return this.get(id)
    },
  }
}

export type ProjectChatRepo = ReturnType<typeof createProjectChatRepo>
export type ProjectRepo = ReturnType<typeof createProjectRepo>
export type ScanRootRepo = ReturnType<typeof createScanRootRepo>
export type PresetRepo = ReturnType<typeof createPresetRepo>
export type TaskRepo = ReturnType<typeof createTaskRepo>
export type SessionRepo = ReturnType<typeof createSessionRepo>
export type LogRepo = ReturnType<typeof createLogRepo>
export type PlayConfigRepo = ReturnType<typeof createPlayConfigRepo>
export type GithubSettingsRepo = ReturnType<typeof createGithubSettingsRepo>
export type MediaRepo = ReturnType<typeof createMediaRepo>
export type AnnotationRepo = ReturnType<typeof createAnnotationRepo>
export type AttachmentRepo = ReturnType<typeof createAttachmentRepo>
