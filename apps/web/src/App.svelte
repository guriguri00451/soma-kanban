<script lang="ts">
  import { COLUMNS, type CreateTaskRequest, type UpdateTaskRequest } from '@soma-kanban/shared'
  import { onDestroy, onMount } from 'svelte'
  import AppHeader from './features/board/AppHeader.svelte'
  import Board from './features/board/Board.svelte'
  import ErrorBanner, { type BannerError } from './features/board/ErrorBanner.svelte'
  import EditTaskDialog from './features/board/EditTaskDialog.svelte'
  import NewTaskDialog, { type SubmitResult } from './features/board/NewTaskDialog.svelte'
  import NotificationCenter from './features/notify/NotificationCenter.svelte'
  import { startNotifyEffects } from './features/notify/notify-effects'
  import { getNotifySettings } from './features/notify/settings.svelte'
  import PlayPanel from './features/play/PlayPanel.svelte'
  import ReviewPanel from './features/review/ReviewPanel.svelte'
  import SettingsDialog from './features/settings/SettingsDialog.svelte'
  import TerminalPanel from './features/terminal/TerminalPanel.svelte'
  import { createApiClient, type ApiClient } from './lib/api/client'
  import { createWsClient, type WsClient } from './lib/api/ws'
  import { createStores, type Stores } from './lib/stores'

  // テストでモックを差し込めるように prop で受ける。本番は main.ts が認証つきのものを渡す
  interface Props {
    api?: ApiClient
    ws?: WsClient
    /** 認証つきの api / ws と同じ組で作ったもの。省略時は api / ws から作る */
    stores?: Stores
  }
  let { api = createApiClient(), ws = createWsClient(), stores: givenStores }: Props = $props()

  // api / ws / stores は起動時に 1 回だけ使う（途中で差し替えない）
  // svelte-ignore state_referenced_locally
  const stores = givenStores ?? createStores({ api, ws })

  type PanelKind = 'terminal' | 'play' | 'review'

  let isNewTaskOpen = $state(false)
  let editingTaskId = $state<string | null>(null)
  let isSettingsOpen = $state(false)
  // 横のパネルは同時に 1 つだけ開く（ボードを隠さず、カードから続けて操作できるようにするため）
  let openPanel = $state<{ kind: PanelKind; taskId: string } | null>(null)

  const titleOf = (taskId: string) => stores.tasks.items.find((task) => task.id === taskId)?.title
  const openTask = $derived(openPanel ? stores.tasks.items.find((task) => task.id === openPanel!.taskId) : undefined)
  const openColumnLabel = $derived(COLUMNS.find((column) => column.id === openTask?.column)?.label)
  const PANEL_KIND_LABELS: Record<PanelKind, string> = { terminal: 'ターミナル', play: 'プレイ', review: 'レビュー' }
  const open = (kind: PanelKind) => (taskId: string) => (openPanel = { kind, taskId })
  const closePanel = () => (openPanel = null)

  const isInReview = $derived(openTask?.column === 'review')

  // order は「同じプロジェクトの列内での挿入位置」なので、末尾 = その列の同プロジェクトの件数
  async function sendToReview(): Promise<void> {
    if (!openTask || isInReview) return
    const { id, projectId } = openTask
    const order = stores.tasks.items.filter((task) => task.column === 'review' && task.projectId === projectId).length
    await stores.tasks.move(id, 'review', order)
    // ストアは動かしたカードの order しか更新しない。残りの並びはサーバが振り直すので取り直す
    if (stores.tasks.lastError === null) await stores.tasks.load()
  }

  const errors = $derived<BannerError[]>(
    [
      { source: 'タスク', error: stores.tasks.lastError },
      { source: 'プロジェクト', error: stores.projects.lastError },
      { source: 'セッション', error: stores.sessions.lastError },
    ].flatMap(({ source, error }) => (error ? [{ source, message: error.message }] : [])),
  )

  function dismissError(source: string): void {
    if (source === 'タスク') stores.tasks.lastError = null
    if (source === 'プロジェクト') stores.projects.lastError = null
    if (source === 'セッション') stores.sessions.lastError = null
  }

  async function createTask(request: CreateTaskRequest): Promise<SubmitResult> {
    const task = await stores.tasks.create(request)
    if (task) {
      isNewTaskOpen = false
      return { ok: true }
    }
    // エラーはダイアログ内に出すので、画面上部のバナーとの二重表示を避ける
    const message = stores.tasks.lastError?.message ?? 'タスクを作成できませんでした'
    stores.tasks.lastError = null
    return { ok: false, message }
  }

  async function updateTask(taskId: string, request: UpdateTaskRequest): Promise<SubmitResult> {
    const task = await stores.tasks.update(taskId, request)
    if (task) {
      editingTaskId = null
      return { ok: true }
    }
    const message = stores.tasks.lastError?.message ?? 'タスクを更新できませんでした'
    stores.tasks.lastError = null
    return { ok: false, message }
  }

  const editingTask = $derived(stores.tasks.items.find((task) => task.id === editingTaskId))

  onMount(() => {
    void Promise.all([stores.projects.load(), stores.tasks.load(), stores.sessions.load()])
    ws.connect()
    stopNotifyEffects = startNotifyEffects({
      stores,
      settings: getNotifySettings(),
      onOpenTask: open('terminal'),
    })
  })

  let stopNotifyEffects: (() => void) | undefined

  onDestroy(() => {
    stopNotifyEffects?.()
    stores.dispose()
    ws.close()
  })
</script>

<div class="app">
  <AppHeader
    projects={stores.projects.activeItems}
    selectedProjectId={stores.projects.selectedProjectId}
    onSelectProject={(projectId) => stores.projects.select(projectId)}
    onNewTask={() => (isNewTaskOpen = true)}
    onOpenSettings={() => (isSettingsOpen = true)}
  >
    {#snippet actions()}
      <NotificationCenter notifications={stores.notifications} taskTitleOf={titleOf} onOpenTask={open('terminal')} />
    {/snippet}
  </AppHeader>
  <ErrorBanner {errors} onDismiss={dismissError} />
  <div class="main">
    <Board {stores} onPlay={open('play')} onOpenTerminal={open('terminal')} onOpenReview={open('review')} onEdit={(taskId) => (editingTaskId = taskId)} />

    {#if openPanel}
      <aside class="drawer" aria-label="{titleOf(openPanel.taskId) ?? openPanel.taskId} の作業パネル">
        <header class="drawer-head" data-testid="drawer-head">
          <div class="drawer-info">
            <p class="drawer-kind">{PANEL_KIND_LABELS[openPanel.kind]}</p>
            <h2 class="drawer-title">{openTask?.title ?? openPanel.taskId}</h2>
            {#if openTask}
              <p class="drawer-meta">
                <span class="drawer-column">{openColumnLabel ?? openTask.column}</span>
                {#if openTask.branch}<code class="drawer-branch">{openTask.branch}</code>{/if}
              </p>
            {/if}
          </div>
          {#if openTask}
            <button
              type="button"
              class="drawer-complete"
              data-testid="complete-button"
              disabled={isInReview}
              title={isInReview ? 'すでにレビュー中です' : 'レビュー列へ移します'}
              onclick={sendToReview}
            >
              <span aria-hidden="true">✓</span> 完了
            </button>
          {/if}
        </header>
        <div class="drawer-body">
        <!-- key: 別のカード・別の種類へ切り替えたとき、前のパネルの状態を引き継がない -->
        {#key `${openPanel.kind}:${openPanel.taskId}`}
          {#if openPanel.kind === 'terminal'}
            <TerminalPanel taskId={openPanel.taskId} {stores} {ws} {api} onClose={closePanel} />
          {:else if openPanel.kind === 'play'}
            <PlayPanel taskId={openPanel.taskId} {stores} onClose={closePanel} />
          {:else}
            <ReviewPanel taskId={openPanel.taskId} {stores} {api} onClose={closePanel} />
          {/if}
        {/key}
        </div>
      </aside>
    {/if}
  </div>

  {#if isNewTaskOpen}
    <NewTaskDialog
      projects={stores.projects.activeItems}
      initialProjectId={stores.projects.selectedProjectId}
      onSubmit={createTask}
      onClose={() => (isNewTaskOpen = false)}
    />
  {/if}
  {#if editingTask}
    <EditTaskDialog
      task={editingTask}
      onSubmit={(request) => updateTask(editingTask.id, request)}
      onClose={() => (editingTaskId = null)}
    />
  {/if}
  {#if isSettingsOpen}
    <SettingsDialog {api} {stores} onClose={() => (isSettingsOpen = false)} />
  {/if}
</div>

<style>
  :global(*, *::before, *::after) {
    box-sizing: border-box;
  }

  :global(html, body, #app) {
    height: 100%;
  }

  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
  }

  .main {
    display: flex;
    flex: 1;
    min-height: 0;
  }

  .main > :global(:first-child) {
    flex: 1;
    min-width: 0;
  }

  .drawer {
    flex: none;
    width: min(62vw, calc(var(--dialog-width-wide) * 1.5));
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--color-surface);
    border-left: var(--border-width) solid var(--color-border);
  }

  .drawer-head {
    flex: none;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-4);
    border-bottom: var(--border-width) solid var(--color-border);
    background: var(--color-surface-sunken);
  }

  .drawer-info {
    min-width: 0;
  }

  .drawer-info > * {
    margin: 0;
  }

  .drawer-complete {
    flex: none;
    padding: var(--space-1) var(--space-3);
    font: inherit;
    font-size: var(--font-size-sm);
    color: var(--color-accent-text);
    background: var(--color-accent);
    border: var(--border-width) solid var(--color-accent);
    border-radius: var(--radius-sm);
    cursor: pointer;
  }

  .drawer-complete:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .drawer-complete:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .drawer-kind {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .drawer-title {
    font-size: var(--font-size-lg);
    font-weight: var(--font-weight-bold);
    overflow-wrap: anywhere;
  }

  .drawer-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    margin-top: var(--space-1);
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  .drawer-column {
    padding: 0 var(--space-2);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-pill);
  }

  .drawer-branch {
    font-family: var(--font-mono);
    overflow-wrap: anywhere;
  }

  .drawer-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
  }
</style>
