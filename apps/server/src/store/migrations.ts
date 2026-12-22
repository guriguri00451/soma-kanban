export interface Migration {
  version: number
  sql: string
}

// 既存の migration は書き換えない。変更は新しい version を足す（適用済み DB と食い違うため）
export const migrations: Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE scan_roots (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL UNIQUE
      );
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL CHECK (source IN ('scan','manual')),
        root_id TEXT REFERENCES scan_roots(id) ON DELETE SET NULL
      );
      CREATE TABLE presets (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        command TEXT NOT NULL,
        args TEXT NOT NULL,
        env TEXT NOT NULL
      );
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        column_name TEXT NOT NULL CHECK (column_name IN ('todo','in_progress','review','done')),
        position INTEGER NOT NULL,
        manual_override INTEGER NOT NULL DEFAULT 0,
        branch TEXT,
        worktree_path TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_tasks_project ON tasks(project_id);
      -- preset_id は FK にしない: プリセットを消しても過去セッションの履歴は残したいため
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        preset_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('starting','running','waiting','exited','orphaned')),
        exit_code INTEGER,
        pid INTEGER,
        started_at TEXT NOT NULL,
        ended_at TEXT
      );
      CREATE INDEX idx_sessions_task ON sessions(task_id);
      CREATE TABLE session_logs (
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        chunk TEXT NOT NULL,
        PRIMARY KEY (session_id, seq)
      );
      CREATE TABLE play_configs (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        command TEXT,
        ready_pattern TEXT
      );
      CREATE TABLE media (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
        kind TEXT NOT NULL CHECK (kind IN ('image','video')),
        source TEXT NOT NULL CHECK (source IN ('capture','agent')),
        path TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_media_task ON media(task_id);
      CREATE TABLE annotations (
        id TEXT PRIMARY KEY,
        media_id TEXT NOT NULL REFERENCES media(id) ON DELETE CASCADE,
        frame_ms INTEGER,
        strokes TEXT NOT NULL,
        comment TEXT NOT NULL,
        rendered_path TEXT NOT NULL,
        sent_at TEXT
      );
    `,
  },
  {
    version: 2,
    // 既存プロジェクトは今まで通り見えるよう、既定は 1（Active）
    sql: `ALTER TABLE projects ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;`,
  },
  {
    version: 3,
    sql: `
      CREATE TABLE task_attachments (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        file_name TEXT NOT NULL,
        mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg')),
        size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_task_attachments_task ON task_attachments(task_id);
    `,
  },
  {
    version: 4,
    // 親削除は SET NULL: 子の作業成果（ブランチ・worktree）を巻き込んで消さないため。
    // role / orchestration_state は NULL = 通常のタスク（既存行はそのまま通常タスクになる）
    sql: `
      ALTER TABLE tasks ADD COLUMN parent_id TEXT REFERENCES tasks(id) ON DELETE SET NULL;
      ALTER TABLE tasks ADD COLUMN role TEXT CHECK (role IN ('coordinator','worker','investigator'));
      ALTER TABLE tasks ADD COLUMN orchestration_state TEXT
        CHECK (orchestration_state IN ('pending','running','blocked','rework','merged','failed'));
      CREATE INDEX idx_tasks_parent ON tasks(parent_id);
    `,
  },
  {
    version: 5,
    // seq は並び順用。1 回の送信の 2 件は created_at が同じになりうる
    sql: `
      CREATE TABLE project_chat_entries (
        seq INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user','assistant')),
        content TEXT NOT NULL,
        drafts TEXT,
        usage TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_project_chat_entries_project ON project_chat_entries(project_id);
    `,
  },
  {
    version: 6,
    sql: `ALTER TABLE projects ADD COLUMN finish_mode TEXT NOT NULL DEFAULT 'pr' CHECK (finish_mode IN ('pr','merge'));`,
  },
  {
    version: 7,
    // 文章だけの差し戻し。annotations は media_id・rendered_path が NOT NULL なので、作り直さず別の表にする
    sql: `
      CREATE TABLE task_instructions (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        comment TEXT NOT NULL,
        sent_at TEXT NOT NULL
      );
      CREATE INDEX idx_task_instructions_task ON task_instructions(task_id);
    `,
  },
  {
    version: 8,
    // JSON 配列の文字列。既存プロジェクトにも .env だけを配る（人間の決定: 既定は .env のみ）
    sql: `ALTER TABLE projects ADD COLUMN shared_files TEXT NOT NULL DEFAULT '[".env"]';`,
  },
  {
    version: 9,
    // 赤ペンで置き換えた画像。edited_mime が NULL なら未編集。revision は元に戻しても戻さない（コピー名の重複を避ける）
    sql: `
      ALTER TABLE task_attachments ADD COLUMN edited_mime TEXT CHECK (edited_mime IN ('image/png','image/jpeg'));
      ALTER TABLE task_attachments ADD COLUMN edited_size_bytes INTEGER;
      ALTER TABLE task_attachments ADD COLUMN edited_at TEXT;
      ALTER TABLE task_attachments ADD COLUMN edited_revision INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 10,
    // 設定行が無いプロジェクトは全項目 OFF として扱う（既存プロジェクトの挙動を変えない）。
    // labels は JSON 配列の文字列。タスク側の列は連携が ON のときだけ埋まる
    sql: `
      CREATE TABLE project_github_settings (
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        is_issue_enabled INTEGER NOT NULL DEFAULT 0,
        is_pr_enabled INTEGER NOT NULL DEFAULT 0,
        base_branch TEXT,
        labels TEXT NOT NULL DEFAULT '[]'
      );
      ALTER TABLE tasks ADD COLUMN issue_number INTEGER;
      ALTER TABLE tasks ADD COLUMN issue_url TEXT;
      ALTER TABLE tasks ADD COLUMN pr_url TEXT;
      ALTER TABLE tasks ADD COLUMN github_error_operation TEXT CHECK (github_error_operation IN ('issue','pr'));
      ALTER TABLE tasks ADD COLUMN github_error_message TEXT;
    `,
  },
]
