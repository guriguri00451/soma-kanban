<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import ErrorBanner, { type BannerError } from './features/board/ErrorBanner.svelte'
  import NotificationCenter from './features/notify/NotificationCenter.svelte'
  import { startNotifyEffects } from './features/notify/notify-effects'
  import { getNotifySettings } from './features/notify/settings.svelte'
  import SettingsDialog from './features/settings/SettingsDialog.svelte'
  import { formatNavHash, openTask, parseNavHash, reconcileNav, selectProject, selectTab, selectTask, type NavState } from './features/shell/nav'
  import ProjectPane from './features/shell/ProjectPane.svelte'
  import ProjectRail from './features/shell/ProjectRail.svelte'
  import ShellHeader from './features/shell/ShellHeader.svelte'
  import TaskPane from './features/shell/TaskPane.svelte'
  import { unreadByProject } from './features/shell/unread'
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

  // ?mock&finish=<シナリオ> で完了処理の各シナリオを確認する（dev のみ）。
  // main.ts は触らず、fetch の差し替えが済むまで 右の列を描かないことで、初回のプレビュー取得が素通りしないようにする
  const FINISH_SCENARIOS = [
    'ok', 'no-gh', 'mismatch', 'already-done', 'slow',
    'merge', 'merge-pull', 'merge-mismatch', 'merge-blocked', 'merge-failed',
  ] as const
  const finishScenario = (() => {
    if (!import.meta.env.DEV) return undefined
    const params = new URLSearchParams(location.search)
    const value = params.get('finish')
    return params.has('mock') ? FINISH_SCENARIOS.find((scenario) => scenario === value) : undefined
  })()
  let isFinishMockReady = $state(finishScenario === undefined)
  if (finishScenario !== undefined) {
    void import('./dev/mock-finish').then(async ({ installFinishMock }) => {
      await installFinishMock(finishScenario)
      await stores.projects.load()
      isFinishMockReady = true
    })
  }

  // 選択は URL ハッシュと同期する（リロード・戻るで復元できるように）
  let nav = $state<NavState>(parseNavHash(location.hash))

  // 利用者の操作は履歴に積み、こちら都合の正規化は置き換える（積むと「戻る」が同じ場所へ跳ね返る）
  function navigate(next: NavState, { isReplace = false } = {}): void {
    nav = next
    const hash = formatNavHash(next)
    if (location.hash === hash) return
    if (isReplace) history.replaceState(history.state, '', hash)
    else location.hash = hash
  }

  navigate(parseNavHash(location.hash), { isReplace: true })

  function syncNavFromHash(): void {
    const next = parseNavHash(location.hash)
    if (formatNavHash(next) !== location.hash) navigate(next, { isReplace: true })
    else if (formatNavHash(next) !== formatNavHash(nav)) nav = next
  }

  $effect(() => {
    const next = reconcileNav(nav, stores.projects.items)
    if (next !== nav) navigate(next, { isReplace: true })
  })

  // 既存のストアや部品は selectedProjectId を見るので、URL 側の選択を写す
  $effect(() => {
    stores.projects.select(nav.projectId)
  })

  async function openTaskFromNotification(taskId: string): Promise<void> {
    const find = () => stores.tasks.items.find((task) => task.id === taskId)
    // 親の AI が足した子タスクなどは、まだストアに無いことがある
    if (!find()) await stores.tasks.load()
    const task = find()
    if (task) navigate(openTask(task))
  }

  let isSettingsOpen = $state(false)

  const titleOf = (taskId: string) => stores.tasks.items.find((task) => task.id === taskId)?.title
  const unreadCounts = $derived(unreadByProject(stores.notifications.items, stores.tasks.items))
  const onSelectTask = (taskId: string | null) => navigate(selectTask(nav, taskId))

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

  async function cleanupWorktrees(): Promise<void> {
    const projectId = nav.projectId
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

<svelte:window onhashchange={syncNavFromHash} />

<div class="app">
  <ShellHeader onCleanupWorktrees={cleanupWorktrees} onOpenSettings={() => (isSettingsOpen = true)}>
    {#snippet actions()}
      <NotificationCenter notifications={stores.notifications} taskTitleOf={titleOf} onOpenTask={openTaskFromNotification} />
    {/snippet}
  </ShellHeader>
  <ErrorBanner {errors} onDismiss={dismissError} />

  <main class="columns">
    <ProjectRail
      projects={stores.projects.activeItems}
      selectedProjectId={nav.projectId}
      {unreadCounts}
      totalUnread={stores.notifications.unreadCount}
      onSelectProject={(projectId) => navigate(selectProject(nav, projectId))}
    />
    <ProjectPane
      {stores}
      {api}
      {ws}
      projectId={nav.projectId}
      tab={nav.tab}
      selectedTaskId={nav.taskId}
      {onSelectTask}
      onSelectTab={(tab) => navigate(selectTab(nav, tab))}
    />
    {#if isFinishMockReady}
      <TaskPane {stores} {api} {ws} projectId={nav.projectId} taskId={nav.taskId} {onSelectTask} />
    {/if}
  </main>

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

  .columns {
    display: grid;
    flex: 1;
    grid-template-columns: var(--shell-rail-width) var(--shell-project-column) var(--shell-task-column);
    grid-template-rows: minmax(0, 1fr);
    gap: var(--space-3);
    min-height: 0;
    padding: var(--space-3);
  }
</style>
