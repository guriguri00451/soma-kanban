<script lang="ts">
  import { type Task } from '@soma-kanban/shared'
  import { dndzone, SOURCES, TRIGGERS, type DndEvent } from 'svelte-dnd-action'
  import { flip } from 'svelte/animate'
  import type { ApiClient } from '../../lib/api/client'
  import type { Stores } from '../../lib/stores'
  import { cssDurationMs } from './css'
  import { childrenByParent, isParentTask, summarizeChildren } from './orchestration'
  import { isShadowItem, resolveMove, type MoveRequest } from './reorder'
  import TaskCard from './TaskCard.svelte'

  interface Props {
    stores: Stores
    thumbnailSrc?: (taskId: string) => string | undefined
    onPlay: (taskId: string) => void
    onOpenTerminal: (taskId: string) => void
    onOpenReview: (taskId: string) => void
    onEdit?: (taskId: string) => void
    /** 右の作業パネルで開いているタスク。カードを強調して、どれを見ているか分かるようにする */
    activeTaskId?: string
    /** 渡されたときだけ、親カードで子の一覧（最新セッション付き）を開ける */
    api?: ApiClient
  }

  let { stores, thumbnailSrc, onPlay, onOpenTerminal, onOpenReview, onEdit, activeTaskId, api }: Props = $props()

  /**
   * 画面に出す列。review は列にせず In Progress に同居させ、カードの未読マークで見分ける。
   * DB / サーバ側の `review` は自動遷移（セッション待機 → レビュー待ち）に使うので残している
   */
  const BOARD_COLUMNS = [
    { id: 'todo', label: 'Todo' },
    { id: 'in_progress', label: 'In Progress' },
    { id: 'done', label: 'Done' },
  ] as const
  type BoardColumn = (typeof BOARD_COLUMNS)[number]['id']
  type ColumnItems = Record<BoardColumn, Task[]>

  /** ドラッグ中だけ、ライブラリが返す仮の並びを表示に使う。null のときはストアの内容をそのまま出す */
  let dragOverride = $state<ColumnItems | null>(null)
  /** キーボード操作は矢印を押すたびに finalize が来るので、確定（DRAG_STOPPED）まで API を呼ばずに溜める */
  let pendingKeyboardMove: MoveRequest | undefined

  const flipDurationMs = cssDurationMs('--duration-fast', 120)

  const storeColumns = $derived<ColumnItems>({
    todo: stores.tasks.byColumn('todo'),
    in_progress: [...stores.tasks.byColumn('in_progress'), ...stores.tasks.byColumn('review')],
    done: stores.tasks.byColumn('done'),
  })
  const columns = $derived(dragOverride ?? storeColumns)

  const projectNames = $derived(new Map(stores.projects.items.map((project) => [project.id, project.name])))

  // 集計は絞り込み前の全タスクから作る。プロジェクトで絞っても親の数字が変わらないようにする
  const childrenOf = $derived(childrenByParent(stores.tasks.items))
  const taskTitles = $derived(new Map(stores.tasks.items.map((task) => [task.id, task.title])))

  /** 子の id・状態・列が変わると値が変わる。ChildTaskList の再取得の合図に使う */
  const versionOf = (children: readonly Task[]) =>
    children.map((child) => `${child.id}:${child.column}:${child.orchestrationState ?? ''}:${child.updatedAt}`).join('|')

  // カードの枚数バッジ用。Task に枚数が無いので、見えているタスクの分だけ一覧を取る
  $effect(() => {
    for (const task of stores.tasks.items) void stores.attachments.ensureLoaded(task.id)
  })

  const isEmptyBoard = $derived(stores.tasks.items.length === 0)
  const hasProjects = $derived(stores.projects.activeItems.length > 0)

  function handleConsider(column: BoardColumn, event: CustomEvent<DndEvent<Task>>): void {
    dragOverride = { ...columns, [column]: event.detail.items }
    if (event.detail.info.trigger === TRIGGERS.DRAG_STOPPED) finishKeyboardDrag()
  }

  function handleFinalize(column: BoardColumn, event: CustomEvent<DndEvent<Task>>): void {
    const { items, info } = event.detail
    // 移動元の列には、移動先の finalize の「後」に droppedIntoAnother が届く。移動先の commit が
    // dragOverride を解除したあとにここで上書きすると、解除されないまま古い並びが固まる。
    // 移動の確定と解除は移動先の finalize に任せ、こちらでは何もしない
    if (info.trigger === TRIGGERS.DROPPED_INTO_ANOTHER) return
    dragOverride = { ...columns, [column]: items }

    const move = resolveMove(column, items, info)
    if (move && info.source === SOURCES.KEYBOARD) {
      pendingKeyboardMove = move
      return
    }
    if (move) void commit(move)
    // 枠外ドロップなどで API を呼ばないときも、ストアの内容へ戻す
    dragOverride = null
  }

  function finishKeyboardDrag(): void {
    const move = pendingKeyboardMove
    pendingKeyboardMove = undefined
    dragOverride = null
    if (move) void commit(move)
  }

  async function commit(move: MoveRequest): Promise<void> {
    const current = stores.tasks.items.find((task) => task.id === move.taskId)
    if (!current || (current.column === move.column && current.order === move.order)) {
      dragOverride = null
      return
    }
    const movePromise = stores.tasks.move(move.taskId, move.column, move.order)
    // move() は同期的に楽観更新するので、この時点でストア側が新しい並びになっている
    dragOverride = null
    await movePromise
    // ストアは動かしたカードの order しか更新しない。残りのカードの並びはサーバが振り直すので取り直す
    if (stores.tasks.lastError === null) await stores.tasks.load()
  }

  /**
   * Todo のカードは、ドラッグで In Progress に入れたときと同じ経路（move → サーバの自動起動）で動かしてから開く。
   * 起動はサーバが移動のレスポンス後に走らせるので、ここでは待たずにパネルを開く
   */
  async function handleOpenTerminal(taskId: string): Promise<void> {
    const task = stores.tasks.items.find((item) => item.id === taskId)
    onOpenTerminal(taskId)
    if (task?.column !== 'todo') return
    // order は「同じプロジェクトの列内の挿入位置」なので、末尾 = 同プロジェクトの件数（In Progress 列は review も同居）
    const order = stores.tasks.items.filter(
      (item) => item.projectId === task.projectId && (item.column === 'in_progress' || item.column === 'review'),
    ).length
    await commit({ taskId, column: 'in_progress', order })
  }

  async function handleDelete(taskId: string): Promise<void> {
    const task = stores.tasks.items.find((item) => item.id === taskId)
    if (!task) return
    // worktree とブランチはサーバ側で残す仕様なので、消えると誤解させない
    const note = task.worktreePath === undefined ? '' : '\nworktree とブランチは残ります。'
    if (!window.confirm(`「${task.title}」を削除しますか？実行中のセッションは停止されます。${note}`)) return
    await stores.tasks.remove(taskId)
  }

  const labelOf = (column: BoardColumn) => BOARD_COLUMNS.find((c) => c.id === column)?.label ?? column
</script>

<section class="board" aria-label="ボード">
  {#if isEmptyBoard}
    <p class="guide" data-testid="empty-guide">
      {hasProjects ? '新規タスクを作ってください' : '設定でプロジェクトを追加するか Active にしてください'}
    </p>
  {/if}

  <div class="columns">
    {#each BOARD_COLUMNS as column (column.id)}
      {@const items = columns[column.id]}
      {@const count = items.filter((task) => !isShadowItem(task)).length}
      <section class="column" aria-labelledby="col-{column.id}" data-column={column.id}>
        <header>
          <h2 id="col-{column.id}">{column.label}</h2>
          <span class="count" data-testid="count-{column.id}" aria-label="{count} 件">{count}</span>
        </header>

        <div class="zone-wrap">
          {#if items.length === 0}
            <p class="drop-hint">ここにドロップ</p>
          {/if}
          <div
            class="zone"
            aria-label="{labelOf(column.id)} のタスク"
            use:dndzone={{
              items,
              flipDurationMs,
              type: 'task',
              dropTargetStyle: {},
              dropTargetClasses: ['is-drop-target'],
            }}
            onconsider={(event) => handleConsider(column.id, event)}
            onfinalize={(event) => handleFinalize(column.id, event)}
          >
            {#each items as task (task.id)}
              <div class="slot" animate:flip={{ duration: flipDurationMs }} data-is-dnd-shadow-item-hint={isShadowItem(task)}>
                <TaskCard
                  {task}
                  projectName={projectNames.get(task.projectId)}
                  status={stores.sessions.aggregateStatus(task.id)}
                  attachmentCount={stores.attachments.count(task.id)}
                  {thumbnailSrc}
                  {onPlay}
                  onOpenTerminal={handleOpenTerminal}
                  {onOpenReview}
                  onDelete={handleDelete}
                  {onEdit}
                  onRetryGithub={(taskId) => void stores.tasks.retryGithub(taskId)}
                  isActive={task.id === activeTaskId}
                  parentTitle={task.parentId === undefined ? undefined : taskTitles.get(task.parentId)}
                  childrenSummary={isParentTask(task) ? summarizeChildren(childrenOf.get(task.id) ?? []) : undefined}
                  childrenVersion={versionOf(childrenOf.get(task.id) ?? [])}
                  {api}
                />
              </div>
            {/each}
          </div>
        </div>
      </section>
    {/each}
  </div>
</section>

<style>
  .board {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
    padding: var(--space-4);
    gap: var(--space-3);
  }

  .guide {
    margin: 0;
    padding: var(--space-3) var(--space-4);
    color: var(--color-text-muted);
    background: var(--color-accent-bg);
    border-radius: var(--radius-md);
  }

  .columns {
    display: grid;
    grid-template-columns: repeat(3, minmax(var(--column-min-width), 1fr));
    gap: var(--column-gap);
    flex: 1;
    min-height: 0;
    overflow-x: auto;
  }

  .column {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--window-sunken-bg);
    border-radius: var(--radius-lg);
    box-shadow: var(--window-sunken-frame);
  }

  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-3) var(--space-3) var(--space-2);
  }

  h2 {
    margin: 0;
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-bold);
    letter-spacing: 0.02em;
  }

  .count {
    min-width: 1.5rem;
    padding: 0 var(--space-2);
    text-align: center;
    font-size: var(--font-size-xs);
    line-height: 1.6;
    color: var(--color-text-muted);
    background: var(--color-surface);
    border-radius: var(--radius-pill);
  }

  .zone-wrap {
    position: relative;
    flex: 1;
    min-height: 8rem;
    overflow-y: auto;
  }

  .zone {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-height: 100%;
    padding: var(--space-1) var(--space-2) var(--space-3);
    border-radius: var(--radius-md);
    transition: background var(--duration-fast) var(--ease-standard);
  }

  .zone:global(.is-drop-target) {
    background: var(--color-drop-target);
  }

  .slot {
    border-radius: var(--radius-md);
  }

  .slot:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  /* ライブラリが挿入する仮の置き場。見分けがつけばよい */
  .slot[data-is-dnd-shadow-item-hint='true'] {
    opacity: 0.45;
  }

  .drop-hint {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    margin: var(--space-2);
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
    border: var(--border-width) dashed var(--color-border);
    border-radius: var(--radius-md);
    pointer-events: none;
  }
</style>
