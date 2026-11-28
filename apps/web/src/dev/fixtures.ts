import type { AgentPreset, Media, Project, ScanRoot, Session, Task, TaskAttachment } from '@soma-kanban/shared'
import { seedAttachments } from './mock-attachments'

/** モックのサンプルデータ。T-013〜T-015 の確認用に、必要なものはここへ足していく */
export interface MockFixtures {
  projects: Project[]
  scanRoots: ScanRoot[]
  presets: AgentPreset[]
  tasks: Task[]
  sessions: Session[]
  media: Media[]
  attachments: TaskAttachment[]
}

const BASE_TIME = '2026-01-01T09:00:00.000Z'

function task(partial: Pick<Task, 'id' | 'projectId' | 'title' | 'column' | 'order'> & Partial<Task>): Task {
  return {
    description: '',
    manualOverride: false,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
    ...partial,
  }
}

export function createFixtures(): MockFixtures {
  const projects: Project[] = [
    { id: 'p-game', name: 'space-shooter', path: '/Users/me/projects/space-shooter', source: 'scan', rootId: 'root-1', isActive: true },
    { id: 'p-site', name: 'portfolio-site', path: '/Users/me/projects/portfolio-site', source: 'scan', rootId: 'root-1', isActive: true },
    { id: 'p-godot', name: 'godot-platformer', path: '/Users/me/work/godot-platformer', source: 'manual', isActive: true },
  ]

  const tasks: Task[] = [
    task({ id: 't-1', projectId: 'p-game', title: '敵の弾幕パターンを追加する', column: 'todo', order: 0 }),
    task({ id: 't-2', projectId: 'p-site', title: 'Fix the hero section on mobile', column: 'todo', order: 0 }),
    task({
      id: 't-3',
      projectId: 'p-godot',
      title:
        'プレイヤーのジャンプ入力のバッファリングとコヨーテタイムを実装して、着地直前・離陸直後でも操作が気持ちよく感じるように調整する（長いタイトルの折り返し確認用）',
      column: 'todo',
      order: 1,
    }),
    task({
      id: 't-4',
      projectId: 'p-game',
      title: 'Add a title screen',
      column: 'in_progress',
      order: 0,
      branch: 'task/add-a-title-screen',
      worktreePath: '/tmp/wt/title',
    }),
    task({
      id: 't-5',
      projectId: 'p-site',
      title: 'ダークモードの配色を見直す',
      column: 'in_progress',
      order: 0,
      branch: 'task/dark-mode-colors',
    }),
    task({
      id: 't-6',
      projectId: 'p-game',
      title: 'SuperLongUnbrokenIdentifierTitleThatShouldNotOverflowTheCardBoundaryEvenWithoutAnySpaces_1234567890',
      column: 'in_progress',
      order: 1,
      branch: 'task/very-long-branch-name-that-should-be-truncated-with-an-ellipsis',
    }),
    task({ id: 't-7', projectId: 'p-site', title: 'Contact form validation', column: 'review', order: 0, branch: 'task/contact-form' }),
    task({ id: 't-8', projectId: 'p-godot', title: 'ステージ2のタイルマップ', column: 'review', order: 0, branch: 'task/stage-2' }),
    task({ id: 't-9', projectId: 'p-game', title: 'サウンドのミュート切り替え', column: 'done', order: 0 }),
    task({ id: 't-10', projectId: 'p-site', title: 'Set up deploy script', column: 'done', order: 0 }),
  ]

  const sessions: Session[] = [
    // t-1, t-2, t-3: セッション無し（none）
    { id: 's-1', taskId: 't-4', presetId: 'preset-claude', status: 'running', startedAt: BASE_TIME },
    { id: 's-2', taskId: 't-5', presetId: 'preset-claude', status: 'waiting', startedAt: BASE_TIME },
    { id: 's-3', taskId: 't-7', presetId: 'preset-codex', status: 'exited', exitCode: 0, startedAt: BASE_TIME, endedAt: BASE_TIME },
    { id: 's-4', taskId: 't-8', presetId: 'preset-codex', status: 'exited', exitCode: 1, startedAt: BASE_TIME, endedAt: BASE_TIME },
    { id: 's-5', taskId: 't-6', presetId: 'preset-gemini', status: 'running', startedAt: BASE_TIME },
    // t-4 は分割表示の確認用に 4 つ（running を含むので、カードの集約状態は running のまま）
    { id: 's-6', taskId: 't-4', presetId: 'preset-codex', status: 'waiting', startedAt: BASE_TIME },
    { id: 's-7', taskId: 't-4', presetId: 'preset-gemini', status: 'exited', exitCode: 0, startedAt: BASE_TIME, endedAt: BASE_TIME },
    { id: 's-8', taskId: 't-4', presetId: 'preset-claude', status: 'exited', exitCode: 1, startedAt: BASE_TIME, endedAt: BASE_TIME },
  ]

  const presets: AgentPreset[] = [
    { id: 'preset-claude', name: 'Claude Code', command: 'claude', args: [], env: {} },
    { id: 'preset-codex', name: 'Codex', command: 'codex', args: [], env: {} },
    { id: 'preset-gemini', name: 'Gemini', command: 'gemini', args: [], env: {} },
  ]

  return {
    projects,
    scanRoots: [{ id: 'root-1', path: '/Users/me/projects' }],
    presets,
    tasks,
    sessions,
    media: [
      { id: 'm-1', taskId: 't-7', kind: 'image', source: 'capture', path: 'review/contact.png', createdAt: BASE_TIME },
    ],
    attachments: seedAttachments(),
  }
}

/** 親子表示の確認用（?mock&orch）。既存の件数に依存するテストを壊さないよう、既定のサンプルには足さない */
export type OrchestrationMockMode = 'family' | 'empty' | 'loading' | 'error'

export function addOrchestrationFixtures(fixtures: MockFixtures): MockFixtures {
  const parent = task({
    id: 't-parent',
    projectId: 'p-site',
    title: 'ポートフォリオのトップページを刷新する',
    column: 'in_progress',
    order: 2,
    role: 'coordinator',
    orchestrationState: 'running',
    branch: 'orch/top-redesign',
  })
  const emptyParent = task({
    id: 't-parent-empty',
    projectId: 'p-game',
    title: 'ステージ選択画面を作る（子はまだいない）',
    column: 'todo',
    order: 5,
    role: 'coordinator',
  })
  const child = (id: string, title: string, partial: Partial<Task>) =>
    task({ id, projectId: 'p-site', title, column: 'in_progress', order: 3, parentId: parent.id, ...partial })
  const children = [
    child('t-child-1', 'ヒーローセクションを実装する', { role: 'worker', orchestrationState: 'running', branch: 'task/hero' }),
    child('t-child-2', 'フッターのリンクを実装する', { role: 'worker', orchestrationState: 'blocked', branch: 'task/footer' }),
    child('t-child-3', '競合サイトの配色を調査する', { role: 'investigator', column: 'review', orchestrationState: 'running' }),
    child('t-child-4', 'ナビゲーションをマージ可能にする', { role: 'worker', column: 'done', orchestrationState: 'merged' }),
  ]
  return {
    ...fixtures,
    tasks: [...fixtures.tasks, parent, emptyParent, ...children],
    sessions: [
      ...fixtures.sessions,
      { id: 's-p', taskId: parent.id, presetId: 'preset-claude', status: 'running', startedAt: BASE_TIME },
      { id: 's-c1', taskId: 't-child-1', presetId: 'preset-claude', status: 'running', startedAt: BASE_TIME },
      { id: 's-c2', taskId: 't-child-2', presetId: 'preset-claude', status: 'waiting', startedAt: BASE_TIME },
    ],
  }
}
