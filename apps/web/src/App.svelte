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
  import FlowShell from './features/flow/FlowShell.svelte'
  import { ComposeScreen } from './features/flow/compose'
  import { DoneScreen } from './features/flow/done'
  import ReviewScreen from './features/flow/review/ReviewScreen.svelte'
  import RunView from './features/flow/run/RunView.svelte'
  import {
    formatFlowHash,
    goToStage,
    navigateFromNotification,
    openTaskInStage,
    parseFlowHash,
    toggleBoard,
    type FlowNavState,
  } from './features/flow/flow-nav'
  import PlayPanel from './features/play/PlayPanel.svelte'
  import ReviewPanel from './features/review/ReviewPanel.svelte'
  import SettingsDialog from './features/settings/SettingsDialog.svelte'
  import TerminalPanel from './features/terminal/TerminalPanel.svelte'
  import { createApiClient, type ApiClient } from './lib/api/client'
  import { createWsClient, type WsClient } from './lib/api/ws'
  import { createStores, type Stores } from './lib/stores'
  import BattleScreen from './features/battle/BattleScreen.svelte'
  import { loadViewMode, saveViewMode, type ViewMode } from './features/battle/view-mode'
  import { applyThemeMode, loadThemeMode } from './features/settings/theme-mode'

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

  // ?mock&finish=ok|no-gh|mismatch|already-done|slow で Done 画面の各シナリオを確認する（dev のみ）。
  // main.ts は触らず、fetch の差し替えが済むまで Done を描かないことで、初回のプレビュー取得が素通りしないようにする
  const FINISH_SCENARIOS = ['ok', 'no-gh', 'mismatch', 'already-done', 'slow'] as const
  const finishScenario = (() => {
    if (!import.meta.env.DEV) return undefined
    const params = new URLSearchParams(location.search)
    const value = params.get('finish')
    return params.has('mock') ? FINISH_SCENARIOS.find((scenario) => scenario === value) : undefined
  })()
  let isFinishMockReady = $state(finishScenario === undefined)
  if (finishScenario !== undefined) {
    void import('./dev/mock-api').then(({ installFinishMock }) => {
      installFinishMock(finishScenario)
      isFinishMockReady = true
    })
  }

  type PanelKind = 'terminal' | 'play' | 'review'

  let viewMode = $state<ViewMode>(loadViewMode())
  const isBattle = $derived(viewMode === 'battle')

  function setViewMode(mode: ViewMode): void {
    viewMode = mode
    saveViewMode(mode)
  }

  // バトル中だけ sfc テーマを被せる。保存済みの設定は触らないので、カンバンへ戻れば元のテーマに戻る。
  // 設定ダイアログでテーマを変えた直後も被せ直したいので、開閉も依存に入れる
  $effect(() => {
    void isSettingsOpen
    applyThemeMode(isBattle ? 'sfc' : loadThemeMode())
  })

  // 段階とタスク選択は URL ハッシュと同期する（リロード・戻るで復元できるように）
  let flowNav = $state<FlowNavState>(parseFlowHash(location.hash))

  $effect(() => {
    const hash = formatFlowHash(flowNav)
    if (location.hash !== hash) location.hash = hash
  })

  function syncFlowNavFromHash(): void {
    const next = parseFlowHash(location.hash)
    if (formatFlowHash(next) !== formatFlowHash(flowNav)) flowNav = next
  }

  // 通知はタスク ID しか渡さないので、同じタスクの最新の通知から種類（完了/許可待ち/失敗）を引く
  function openTaskFromNotification(taskId: string): void {
    const level = stores.notifications.items.find((item) => item.taskId === taskId)?.level
    flowNav = navigateFromNotification(taskId, level)
  }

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

  const isDone = $derived(openTask?.column === 'done')

  // order は「同じプロジェクトの列内での挿入位置」なので、末尾 = その列の同プロジェクトの件数
  async function sendToDone(): Promise<void> {
    if (!openTask || isDone) return
    const { id, projectId } = openTask
    const order = stores.tasks.items.filter((task) => task.column === 'done' && task.projectId === projectId).length
    await stores.tasks.move(id, 'done', order)
    // ストアは動かしたカードの order しか更新しない。残りの並びはサーバが振り直すので取り直す
    if (stores.tasks.lastError === null) await stores.tasks.load()
  }

  // 作業パネルの幅。null の間は CSS の既定幅を使う
  const DRAWER_WIDTH_KEY = 'soma-kanban:drawer-width'
  const DRAWER_MIN_WIDTH = 320
  // ボード側を潰しすぎないための下限
  const BOARD_MIN_WIDTH = 240
  const DRAWER_KEY_STEP = 24
  let drawerWidth = $state<number | null>(readStoredDrawerWidth())
  let isResizing = $state(false)
  let drawerElement = $state<HTMLElement>()

  function readStoredDrawerWidth(): number | null {
    try {
      const value = Number(localStorage.getItem(DRAWER_WIDTH_KEY))
      return Number.isFinite(value) && value > 0 ? value : null
    } catch {
      // プライベートモード等で localStorage が使えなくても既定幅で動かす
      return null
    }
  }

  function clampDrawerWidth(width: number): number {
    const max = Math.max(DRAWER_MIN_WIDTH, window.innerWidth - BOARD_MIN_WIDTH)
    return Math.min(Math.max(width, DRAWER_MIN_WIDTH), max)
  }

  function storeDrawerWidth(): void {
    try {
      if (drawerWidth !== null) localStorage.setItem(DRAWER_WIDTH_KEY, String(drawerWidth))
    } catch {
      // 保存できないだけなので無視してよい（次回起動時に既定幅へ戻る）
    }
  }

  function startResize(event: PointerEvent): void {
    event.preventDefault()
    ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
    isResizing = true
  }

  function moveResize(event: PointerEvent): void {
    if (!isResizing) return
    // パネルは右端に固定なので、ポインタ位置から右端までの距離がそのまま幅になる
    drawerWidth = clampDrawerWidth(window.innerWidth - event.clientX)
  }

  function endResize(): void {
    if (!isResizing) return
    isResizing = false
    storeDrawerWidth()
  }

  function resizeByKey(event: KeyboardEvent): void {
    const direction = event.key === 'ArrowLeft' ? 1 : event.key === 'ArrowRight' ? -1 : 0
    if (direction === 0) return
    event.preventDefault()
    const current = drawerWidth ?? drawerElement?.getBoundingClientRect().width ?? DRAWER_MIN_WIDTH
    drawerWidth = clampDrawerWidth(current + direction * DRAWER_KEY_STEP)
    storeDrawerWidth()
  }

  const errors = $derived<BannerError[]>(
    [
      { source: 'タスク', error: stores.tasks.lastError },
      { source: 'プロジェクト', error: stores.projects.lastError },
      { source: 'セッション', error: stores.sessions.lastError },
      { source: '添付画像', error: stores.attachments.lastError },
    ].flatMap(({ source, error }) => (error ? [{ source, message: error.message }] : [])),
  )

  function dismissError(source: string): void {
    if (source === 'タスク') stores.tasks.lastError = null
    if (source === 'プロジェクト') stores.projects.lastError = null
    if (source === 'セッション') stores.sessions.lastError = null
    if (source === '添付画像') stores.attachments.lastError = null
  }

  async function createTask(request: CreateTaskRequest, files: File[] = []): Promise<SubmitResult> {
    const task = await stores.tasks.create(request)
    if (task) {
      isNewTaskOpen = false
      // 失敗してもタスクは作成済みなのでダイアログは閉じ、結果はバナーに出す
      if (files.length > 0) void stores.attachments.uploadMany(task.id, files)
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

  async function cleanupWorktrees(): Promise<void> {
    const projectId = stores.projects.selectedProjectId
    const scope = projectId === null ? '全プロジェクト' : '選択中のプロジェクト'
    if (!window.confirm(`${scope}の Done タスクと、タスクに紐づかない worktree を削除します（ブランチは残ります）。未コミットの変更がある worktree は削除しません。続けますか？`)) return
    const result = await stores.tasks.cleanupWorktrees(projectId)
    if (!result) return
    const skipped = result.skipped.map((entry) => `・${titleOf(entry.taskId) ?? entry.taskId}: ${entry.reason}`)
    const orphanSkipped = result.orphans.skipped.map((entry) => `・${entry.worktreePath}: ${entry.reason}`)
    const orphanLines = result.orphans.removed.length + orphanSkipped.length === 0 ? [] : [
      `タスクに紐づかない worktree を ${result.orphans.removed.length} 件削除しました。`,
      ...(orphanSkipped.length > 0 ? [`削除しなかったもの ${orphanSkipped.length} 件:`, ...orphanSkipped] : []),
    ]
    window.alert([`${result.removed.length} 件の worktree を削除しました。`, ...(skipped.length > 0 ? [`削除しなかったもの ${skipped.length} 件:`, ...skipped] : []), ...orphanLines].join('\n'))
  }

  // 親の AI が概要に計画を書いても画面のストアには届かないので、開く前に取り直す。古い概要のまま保存すると計画が消えるため
  async function openEditor(taskId: string): Promise<void> {
    await stores.tasks.load()
    editingTaskId = taskId
  }

  const editingTask = $derived(stores.tasks.items.find((task) => task.id === editingTaskId))


  // チャットの下書き用。ダイアログを閉じず、失敗はチャット側が固定文言で出すのでバナーには残さない
  async function createDraftTask(request: CreateTaskRequest): Promise<boolean> {
    const task = await stores.tasks.create(request)
    if (!task) stores.tasks.lastError = null
    return task !== undefined
  }

  onMount(() => {
    void Promise.all([stores.projects.load(), stores.tasks.load(), stores.sessions.load()])
    ws.connect()
    stopNotifyEffects = startNotifyEffects({
      stores,
      settings: getNotifySettings(),
      onOpenTask: openTaskFromNotification,
    })
  })

  let stopNotifyEffects: (() => void) | undefined

  onDestroy(() => {
    stopNotifyEffects?.()
    stores.dispose()
    ws.close()
  })
</script>

<svelte:window onhashchange={syncFlowNavFromHash} />

{#snippet emptyGuide(stageName: string)}
  <section class="empty-guide" data-testid="empty-guide" aria-label="{stageName} 画面">
    <p>タスクが選ばれていません。Compose でタスクを選ぶか、ボードから開いてください。</p>
    <button type="button" onclick={() => (flowNav = goToStage(flowNav, 'compose'))}>Compose へ</button>
  </section>
{/snippet}

<div class="app" class:battle={isBattle}>
  <AppHeader
    projects={stores.projects.activeItems}
    selectedProjectId={stores.projects.selectedProjectId}
    onSelectProject={(projectId) => stores.projects.select(projectId)}
    onCleanupWorktrees={cleanupWorktrees}
    onOpenSettings={() => (isSettingsOpen = true)}
    {viewMode}
    onToggleViewMode={() => setViewMode(isBattle ? 'kanban' : 'battle')}
  >
    {#snippet actions()}
      <NotificationCenter notifications={stores.notifications} taskTitleOf={titleOf} onOpenTask={openTaskFromNotification} />
    {/snippet}
  </AppHeader>
  <ErrorBanner {errors} onDismiss={dismissError} />
  <FlowShell
    nav={flowNav}
    taskTitle={flowNav.taskId ? titleOf(flowNav.taskId) : undefined}
    onSelectStage={(stage) => (flowNav = goToStage(flowNav, stage))}
    onToggleBoard={() => (flowNav = toggleBoard(flowNav))}
  >
    {#snippet compose()}
      <ComposeScreen {stores} listPresets={() => api.listPresets()} createTask={createDraftTask} onRun={(taskId) => (flowNav = openTaskInStage('run', taskId))} />
    {/snippet}
    {#snippet run(taskId: string | null)}
      {#if taskId === null}
        {@render emptyGuide('Run')}
      {:else}
        <RunView {taskId} {stores} {ws} {api} />
      {/if}
    {/snippet}
    {#snippet review(taskId: string | null)}
      {#if taskId === null}
        {@render emptyGuide('Review')}
      {:else}
        {#key taskId}
          <ReviewScreen
            {taskId}
            {stores}
            {api}
            onApprove={() => (flowNav = openTaskInStage('done', taskId))}
            onReject={() => (flowNav = openTaskInStage('run', taskId))}
          />
        {/key}
      {/if}
    {/snippet}
    {#snippet done(taskId: string | null)}
      {#if taskId === null}
        {@render emptyGuide('Done')}
      {:else if isFinishMockReady}
        {#key taskId}
          <DoneScreen {taskId} {api} />
        {/key}
      {/if}
    {/snippet}
    {#snippet board()}
    <div class="main">
      {#if isBattle}
        <BattleScreen
          {stores}
          onFight={open('terminal')}
          onInspect={openEditor}
          onReview={open('review')}
          onPlay={open('play')}
          onSummon={() => (isNewTaskOpen = true)}
          onFlee={() => setViewMode('kanban')}
        />
      {:else}
        <Board {stores} {api} onPlay={open('play')} onOpenTerminal={open('terminal')} onOpenReview={open('review')} onEdit={openEditor} activeTaskId={openPanel?.taskId} />
      {/if}

      {#if openPanel}
        <aside
          class="drawer"
          class:resizing={isResizing}
          style:width={drawerWidth === null ? undefined : `${drawerWidth}px`}
          bind:this={drawerElement}
          aria-label="{titleOf(openPanel.taskId) ?? openPanel.taskId} の作業パネル"
        >
          <!-- フォーカス可能な separator は ARIA のウィンドウ分割パターンで対話要素扱いだが、svelte の a11y 判定が未対応 -->
          <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
          <div
            class="resize-handle"
            role="separator"
            aria-orientation="vertical"
            aria-label="作業パネルの幅"
            aria-valuenow={drawerWidth === null ? undefined : Math.round(drawerWidth)}
            aria-valuemin={DRAWER_MIN_WIDTH}
            tabindex="0"
            onpointerdown={startResize}
            onpointermove={moveResize}
            onpointerup={endResize}
            onpointercancel={endResize}
            onkeydown={resizeByKey}
          ></div>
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
                disabled={isDone}
                title={isDone ? 'すでに Done です' : 'Done 列へ移します'}
                onclick={sendToDone}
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
    {/snippet}
  </FlowShell>

  <!-- バトル中は「しょうかん」コマンドが同じ役目なので出さない -->
  {#if !isBattle && flowNav.isBoard}
    <button type="button" class="new-task-fab" onclick={() => (isNewTaskOpen = true)}>＋ 新規タスク</button>
  {/if}

  {#if isNewTaskOpen}
    <NewTaskDialog
      projects={stores.projects.activeItems}
      initialProjectId={stores.projects.selectedProjectId}
      onSubmit={createTask}
      attachments={{ api, store: stores.attachments }}
      ai={stores.ai}
      {createDraftTask}
      onClose={() => (isNewTaskOpen = false)}
    />
  {/if}
  {#if editingTask}
    <EditTaskDialog
      task={editingTask}
      onSubmit={(request) => updateTask(editingTask.id, request)}
      attachments={{ api, store: stores.attachments }}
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

  /* ボードの上に常に出しておく。作業パネルを開いても左下に残るよう viewport に固定 */
  .new-task-fab {
    position: fixed;
    left: var(--space-6);
    bottom: var(--space-6);
    min-height: 3.5rem;
    padding: var(--space-3) var(--space-5);
    color: var(--color-accent-text);
    background: var(--color-accent);
    border: var(--border-width) solid var(--color-accent);
    border-radius: var(--radius-pill);
    box-shadow: var(--shadow-md);
    font: inherit;
    font-size: var(--font-size-lg);
    font-weight: var(--font-weight-bold);
    cursor: pointer;
  }

  .new-task-fab:hover {
    filter: brightness(1.1);
  }

  .new-task-fab:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  /* バトル中は、流用しているパネルやダイアログを RPG のウィンドウ枠で包む */
  .app.battle .drawer,
  .app.battle :global(.dialog) {
    background: var(--window-bg);
    border-color: transparent;
    box-shadow: var(--window-frame);
  }

  .empty-guide {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-6);
    color: var(--color-text-muted);
  }

  .empty-guide p {
    margin: 0;
  }

  .empty-guide button {
    padding: var(--space-2) var(--space-4);
    font: inherit;
    color: var(--color-accent-text);
    background: var(--color-accent);
    border: var(--border-width) solid var(--color-accent);
    border-radius: var(--radius-sm);
    cursor: pointer;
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
    position: relative;
    flex: none;
    max-width: calc(100vw - var(--drawer-board-min-width));
    width: min(62vw, calc(var(--dialog-width-wide) * 1.5));
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--color-surface);
    border-left: var(--border-width) solid var(--color-border);
  }

  .resize-handle {
    position: absolute;
    inset-block: 0;
    inset-inline-start: calc(var(--drawer-resize-handle-width) / -2);
    width: var(--drawer-resize-handle-width);
    z-index: 1;
    cursor: col-resize;
    /* ドラッグ中にスクロールやテキスト選択へ奪われないようにする */
    touch-action: none;
  }

  .resize-handle:hover,
  .resize-handle:focus-visible,
  .drawer.resizing .resize-handle {
    background: var(--color-accent);
    opacity: 0.5;
  }

  /* ドラッグ中は iframe やターミナルがポインタを奪わないようにする */
  .drawer.resizing {
    user-select: none;
  }

  .drawer.resizing .drawer-body {
    pointer-events: none;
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
