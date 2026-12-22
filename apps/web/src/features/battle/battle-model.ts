import type { Session, Task, TaskColumn } from '@soma-kanban/shared'

/** 一画面に出す敵の最大数。これを超えたらページを送る */
export const ENEMIES_PER_PAGE = 6
/** パーティ欄に並べる最大人数。セッションの履歴が溜まっても画面を埋めないため */
export const PARTY_LIMIT = 4

/** 列ごとの残り HP（%）。Review は「あと一押し」を見せるために低くしている */
const HP_PERCENT_BY_COLUMN: Record<TaskColumn, number> = {
  todo: 100,
  in_progress: 60,
  review: 15,
  done: 0,
}

export const hpPercentOf = (column: TaskColumn): number => HP_PERCENT_BY_COLUMN[column]

// 敵として並べるときの優先順。HP の高い（まだ手を付けていない）敵ほど左に置くと、次の相手が選びやすい
const COLUMN_RANK: Record<TaskColumn, number> = { todo: 0, in_progress: 1, review: 2, done: 3 }

export interface Enemy {
  task: Task
  isBoss: boolean
  hpPercent: number
}

function compareTasks(a: Task, b: Task): number {
  return COLUMN_RANK[a.column] - COLUMN_RANK[b.column] || a.order - b.order || a.id.localeCompare(b.id)
}

/**
 * そのプロジェクトの、done 以外のタスクを敵の並びにする。
 * 子タスクを持つ親がボス。子は親の直後に並べ、親が見えない（done・別プロジェクト）子は単独の雑魚として扱う。
 */
export function buildEnemies(tasks: readonly Task[], projectId: string): Enemy[] {
  const inProject = tasks.filter((task) => task.projectId === projectId)
  const parentIds = new Set(inProject.flatMap((task) => (task.parentId ? [task.parentId] : [])))
  const alive = inProject.filter((task) => task.column !== 'done').sort(compareTasks)
  const aliveIds = new Set(alive.map((task) => task.id))

  const toEnemy = (task: Task): Enemy => ({ task, isBoss: parentIds.has(task.id), hpPercent: hpPercentOf(task.column) })
  const childrenOf = (parentId: string) => alive.filter((task) => task.parentId === parentId)
  const isNested = (task: Task) => task.parentId !== undefined && aliveIds.has(task.parentId)

  return alive.filter((task) => !isNested(task)).flatMap((root) => [toEnemy(root), ...childrenOf(root.id).map(toEnemy)])
}

/** 倒した敵（done）。新しく倒した順にしたいので updatedAt の降順 */
export function buildDefeatedTasks(tasks: readonly Task[], projectId: string): Task[] {
  return tasks
    .filter((task) => task.projectId === projectId && task.column === 'done')
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
}

export interface Page<T> {
  items: T[]
  /** 範囲外を渡されたときは丸めた後のページ（0 始まり） */
  page: number
  pageCount: number
  /** この画面に出ていない件数。「ほかに N 体」に使う */
  hiddenCount: number
}

export function paginate<T>(items: readonly T[], page: number, pageSize: number = ENEMIES_PER_PAGE): Page<T> {
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize))
  const clamped = Math.min(Math.max(Math.trunc(page) || 0, 0), pageCount - 1)
  const shown = items.slice(clamped * pageSize, (clamped + 1) * pageSize)
  return { items: shown, page: clamped, pageCount, hiddenCount: items.length - shown.length }
}

export type PartyState = 'fighting' | 'waiting' | 'victory' | 'down'

export function partyStateOf(session: Pick<Session, 'status' | 'exitCode'>): PartyState {
  switch (session.status) {
    case 'starting':
    case 'running':
      return 'fighting'
    case 'waiting':
      return 'waiting'
    case 'exited':
      return session.exitCode === 0 ? 'victory' : 'down'
    case 'orphaned':
      return 'down'
  }
}

export const PARTY_STATE_LABELS: Record<PartyState, string> = {
  fighting: '戦闘中',
  waiting: '入力待ち',
  victory: '勝利',
  down: '戦闘不能',
}

export interface Character {
  id: string
  name: string
}

/** 見た目は sprites.ts の同じ id に対応する */
export const CHARACTERS: readonly Character[] = [
  { id: 'kai', name: 'カイ' },
  { id: 'mira', name: 'ミラ' },
  { id: 'ren', name: 'レン' },
  { id: 'sora', name: 'ソラ' },
]

/**
 * セッション id をソートした順にキャラを割り当てる（人数が超えたら先頭へ戻る）。
 * 乱数やハッシュにしないのは、同時に出ているメンバー同士で同じキャラが被りにくくするため
 */
export function characterAssignments(sessionIds: Iterable<string>): Map<string, Character> {
  const sorted = [...new Set(sessionIds)].sort()
  return new Map(sorted.map((id, index) => [id, CHARACTERS[index % CHARACTERS.length]!]))
}

export interface PartyMember {
  session: Session
  task: Task
  character: Character
  state: PartyState
}

/**
 * そのプロジェクトで戦っているセッション。
 * タスクごとに最新の 1 本だけを出し、done のタスクのものは撃破ログ側の話なので含めない
 */
export function buildParty(tasks: readonly Task[], sessions: readonly Session[], projectId: string): PartyMember[] {
  const taskById = new Map(tasks.filter((task) => task.projectId === projectId).map((task) => [task.id, task]))
  const inProject = sessions.filter((session) => taskById.has(session.taskId))
  // 割り当てはプロジェクト内の全セッションで行う。表示を絞っても、既に見えているキャラが入れ替わらないようにするため
  const characters = characterAssignments(inProject.map((session) => session.id))

  const latestByTask = new Map<string, Session>()
  for (const session of inProject) {
    const current = latestByTask.get(session.taskId)
    if (!current || session.startedAt > current.startedAt || (session.startedAt === current.startedAt && session.id > current.id)) {
      latestByTask.set(session.taskId, session)
    }
  }

  return [...latestByTask.values()]
    .map((session) => ({ session, task: taskById.get(session.taskId)!, character: characters.get(session.id)!, state: partyStateOf(session) }))
    .filter((member) => member.task.column !== 'done')
    .sort((a, b) => a.session.startedAt.localeCompare(b.session.startedAt) || a.session.id.localeCompare(b.session.id))
    .slice(0, PARTY_LIMIT)
}
