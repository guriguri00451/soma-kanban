<script lang="ts">
  import type { CreateTaskRequest } from '@soma-kanban/shared'
  import { onDestroy, onMount } from 'svelte'
  import AppHeader from './features/board/AppHeader.svelte'
  import Board from './features/board/Board.svelte'
  import ErrorBanner, { type BannerError } from './features/board/ErrorBanner.svelte'
  import NewTaskDialog, { type SubmitResult } from './features/board/NewTaskDialog.svelte'
  import SettingsDialog from './features/settings/SettingsDialog.svelte'
  import { createApiClient, type ApiClient } from './lib/api/client'
  import { createWsClient, type WsClient } from './lib/api/ws'
  import { createStores } from './lib/stores'

  // テストでモックを差し込めるように prop で受ける。本番は既定値の本物のクライアント
  interface Props {
    api?: ApiClient
    ws?: WsClient
  }
  let { api = createApiClient(), ws = createWsClient() }: Props = $props()

  // api / ws は起動時に 1 回だけ使う（途中で差し替えない）
  // svelte-ignore state_referenced_locally
  const stores = createStores({ api, ws })

  let isNewTaskOpen = $state(false)
  let isSettingsOpen = $state(false)
  /** T-016 が結線するまでの仮表示 */
  let stubNotice = $state<string | null>(null)

  const titleOf = (taskId: string) => stores.tasks.items.find((task) => task.id === taskId)?.title ?? taskId
  const showStub = (action: string) => (taskId: string) => {
    stubNotice = `(未接続) ${titleOf(taskId)} の${action}を開く`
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

  onMount(() => {
    void Promise.all([stores.projects.load(), stores.tasks.load(), stores.sessions.load()])
    ws.connect()
  })

  onDestroy(() => {
    stores.dispose()
    ws.close()
  })
</script>

<div class="app">
  <AppHeader
    projects={stores.projects.items}
    selectedProjectId={stores.projects.selectedProjectId}
    onSelectProject={(projectId) => stores.projects.select(projectId)}
    onNewTask={() => (isNewTaskOpen = true)}
    onOpenSettings={() => (isSettingsOpen = true)}
  />
  <ErrorBanner {errors} onDismiss={dismissError} />
  <Board
    {stores}
    onPlay={showStub('Play')}
    onOpenTerminal={showStub('ターミナル')}
    onOpenReview={showStub('レビュー')}
  />

  {#if stubNotice}
    <div class="notice" role="status">
      <span>{stubNotice}</span>
      <button type="button" aria-label="通知を閉じる" onclick={() => (stubNotice = null)}>×</button>
    </div>
  {/if}

  {#if isNewTaskOpen}
    <NewTaskDialog
      projects={stores.projects.items}
      initialProjectId={stores.projects.selectedProjectId}
      onSubmit={createTask}
      onClose={() => (isNewTaskOpen = false)}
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

  .notice {
    position: fixed;
    right: var(--space-4);
    bottom: var(--space-4);
    display: flex;
    align-items: center;
    gap: var(--space-3);
    max-width: var(--toast-width);
    padding: var(--space-2) var(--space-3);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);
    font-size: var(--font-size-sm);
    z-index: var(--z-toast);
  }

  .notice button {
    padding: 0 var(--space-2);
    color: inherit;
    background: transparent;
    border: none;
    cursor: pointer;
  }
</style>
