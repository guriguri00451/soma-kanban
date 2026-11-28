<script lang="ts">
  import type { AiRole } from '@soma-kanban/shared'
  import { onDestroy, onMount } from 'svelte'
  import type { Stores } from '../../lib/stores'

  interface Props {
    stores: Stores
  }

  let { stores }: Props = $props()

  /** 生成の完了確認の間隔。サーバは非同期に生成するので push が無く、ポーリングで待つ */
  const POLL_INTERVAL_MS = 2000
  const SHORT_SHA_LENGTH = 7
  const MESSAGE_SAVE_FAILED = '保存に失敗しました。もう一度お試しください'
  const MESSAGE_LOAD_FAILED = '読み込みに失敗しました。もう一度お試しください'
  const MESSAGE_REFRESH_FAILED = '再生成の開始に失敗しました。もう一度お試しください'

  let selectedProjectId = $state('')
  let overviewDraft = $state('')
  let isOverviewDirty = $state(false)
  let isConfirmingOverwrite = $state(false)
  let overviewError = $state<string | null>(null)
  let isOverviewBusy = $state(false)

  let roleDrafts = $state<AiRole[]>([])
  let isRolesDirty = $state(false)
  let rolesError = $state<string | null>(null)
  let isRolesBusy = $state(false)

  let pollTimer: ReturnType<typeof setInterval> | undefined
  let newRoleSerial = 0

  const projects = $derived(stores.projects.items.filter((project) => project.isActive))
  const context = $derived(selectedProjectId ? stores.ai.contexts[selectedProjectId] : undefined)
  const isGenerating = $derived(context?.status === 'generating')

  function formatGeneratedAt(iso: string): string {
    const date = new Date(iso)
    return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('ja-JP')
  }

  function stopPolling(): void {
    if (pollTimer) clearInterval(pollTimer)
    pollTimer = undefined
  }

  function syncDraftFromStore(): void {
    // 編集中の下書きは、生成中のポーリング結果で上書きしない
    if (!isOverviewDirty) overviewDraft = context?.overview ?? ''
  }

  async function loadContext(): Promise<void> {
    if (!selectedProjectId) return
    const projectId = selectedProjectId
    await stores.ai.loadContext(projectId)
    if (projectId !== selectedProjectId) return
    overviewError = stores.ai.lastError ? MESSAGE_LOAD_FAILED : null
    syncDraftFromStore()
  }

  function startPolling(): void {
    if (pollTimer) return
    pollTimer = setInterval(async () => {
      await loadContext()
      if (!isGenerating) {
        stopPolling()
        // 生成が終わったら新しい概要を見せる（編集中でなければ）
        syncDraftFromStore()
      }
    }, POLL_INTERVAL_MS)
  }

  $effect(() => {
    if (isGenerating) startPolling()
    else stopPolling()
  })

  async function selectProject(projectId: string): Promise<void> {
    selectedProjectId = projectId
    isOverviewDirty = false
    isConfirmingOverwrite = false
    overviewError = null
    overviewDraft = ''
    await loadContext()
  }

  async function saveOverview(): Promise<void> {
    if (isOverviewBusy || !selectedProjectId) return
    isOverviewBusy = true
    overviewError = null
    await stores.ai.saveContext(selectedProjectId, overviewDraft)
    if (stores.ai.lastError) {
      overviewError = MESSAGE_SAVE_FAILED
    } else {
      isOverviewDirty = false
      syncDraftFromStore()
    }
    isOverviewBusy = false
  }

  async function refresh(): Promise<void> {
    if (isOverviewBusy || !selectedProjectId) return
    // 手編集済みの概要は再生成で失われるので、1 回確認を挟む
    if ((context?.edited || isOverviewDirty) && !isConfirmingOverwrite) {
      isConfirmingOverwrite = true
      return
    }
    isConfirmingOverwrite = false
    isOverviewBusy = true
    overviewError = null
    await stores.ai.refreshContext(selectedProjectId)
    if (stores.ai.lastError) overviewError = MESSAGE_REFRESH_FAILED
    else isOverviewDirty = false
    isOverviewBusy = false
  }

  async function loadRoles(): Promise<void> {
    await stores.ai.loadRoles()
    rolesError = stores.ai.lastError ? MESSAGE_LOAD_FAILED : null
    roleDrafts = stores.ai.roles.map((role) => ({ ...role }))
  }

  function addRole(): void {
    newRoleSerial += 1
    // ID の採番はサーバ未実装のため、PUT 全件置き換えで衝突しない値をここで作る
    roleDrafts = [...roleDrafts, { id: `role-${Date.now().toString(36)}-${newRoleSerial}`, name: '', content: '' }]
    isRolesDirty = true
  }

  function removeRole(id: string): void {
    roleDrafts = roleDrafts.filter((role) => role.id !== id)
    isRolesDirty = true
  }

  async function saveRoles(): Promise<void> {
    if (isRolesBusy) return
    isRolesBusy = true
    rolesError = null
    await stores.ai.saveRoles(roleDrafts.map((role) => ({ ...role, name: role.name.trim() })))
    if (stores.ai.lastError) {
      rolesError = MESSAGE_SAVE_FAILED
    } else {
      isRolesDirty = false
      roleDrafts = stores.ai.roles.map((role) => ({ ...role }))
    }
    isRolesBusy = false
  }

  const hasBlankRoleName = $derived(roleDrafts.some((role) => role.name.trim() === ''))

  onMount(() => {
    void loadRoles()
    const first = projects[0]
    if (first) void selectProject(first.id)
  })
  onDestroy(stopPolling)
</script>

<section aria-labelledby="ai-heading" class="ai">
  <h3 id="ai-heading">AI</h3>

  <h4>プロジェクトの概要</h4>
  <p class="hint">タスク作成チャットがプロジェクトを理解するための概要。</p>
  {#if projects.length === 0}
    <p class="empty">プロジェクトがありません。</p>
  {:else}
    <label class="field">
      <span>プロジェクト</span>
      <select value={selectedProjectId} onchange={(event) => selectProject(event.currentTarget.value)}>
        {#each projects as project (project.id)}
          <option value={project.id}>{project.name}</option>
        {/each}
      </select>
    </label>

    {#if context}
      <p class="meta" aria-label="概要の状態">
        {#if isGenerating}<span class="badge">生成中…</span>{/if}
        {#if context.edited}<span class="badge">手編集済み</span>{/if}
        {#if context.generatedAt}<span>生成: {formatGeneratedAt(context.generatedAt)}</span>{/if}
        {#if context.headSha}<span>HEAD: <code>{context.headSha.slice(0, SHORT_SHA_LENGTH)}</code></span>{/if}
      </p>
    {/if}

    <label class="field">
      <span>概要</span>
      <textarea
        rows="8"
        aria-label="概要"
        bind:value={overviewDraft}
        oninput={() => (isOverviewDirty = true)}
        disabled={isGenerating}
      ></textarea>
    </label>

    {#if overviewError}<p class="error" role="alert">{overviewError}</p>{/if}
    {#if isConfirmingOverwrite}
      <p class="error" role="alert">手編集した内容は再生成で上書きされます。続けますか？</p>
    {/if}

    <div class="buttons">
      {#if isConfirmingOverwrite}
        <button type="button" onclick={() => (isConfirmingOverwrite = false)}>やめる</button>
        <button type="button" class="danger" disabled={isOverviewBusy} onclick={refresh}>上書きして再生成</button>
      {:else}
        <button type="button" disabled={isGenerating || isOverviewBusy} onclick={refresh}>
          {isGenerating ? '生成中…' : '再生成'}
        </button>
        <button type="button" class="primary" disabled={isGenerating || isOverviewBusy || !isOverviewDirty} onclick={saveOverview}>
          概要を保存
        </button>
      {/if}
    </div>
  {/if}

  <h4>ロール別テンプレ</h4>
  <p class="hint">チャットで選べるロールごとの指示。保存すると全件が置き換わる。</p>
  {#if roleDrafts.length === 0}
    <p class="empty">ロールはまだありません。</p>
  {:else}
    <ul aria-label="ロール一覧" class="roles">
      {#each roleDrafts as role (role.id)}
        <li>
          <label class="field">
            <span>名前</span>
            <input type="text" aria-label="ロール名" bind:value={role.name} oninput={() => (isRolesDirty = true)} autocomplete="off" />
          </label>
          <label class="field">
            <span>内容</span>
            <textarea rows="3" aria-label="ロールの内容" bind:value={role.content} oninput={() => (isRolesDirty = true)}></textarea>
          </label>
          <span class="row-actions">
            <button type="button" class="danger" aria-label="ロールを削除: {role.name || '名前なし'}" onclick={() => removeRole(role.id)}>削除</button>
          </span>
        </li>
      {/each}
    </ul>
  {/if}

  {#if rolesError}<p class="error" role="alert">{rolesError}</p>{/if}
  {#if hasBlankRoleName}<p class="hint">名前が空のロールがあると保存できない。</p>{/if}
  <div class="buttons">
    <button type="button" onclick={addRole}>＋ ロールを追加</button>
    <button type="button" class="primary" disabled={isRolesBusy || !isRolesDirty || hasBlankRoleName} onclick={saveRoles}>ロールを保存</button>
  </div>
</section>

<style>
  h4 {
    margin: var(--space-3) 0 var(--space-1);
    font-size: var(--font-size-sm);
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    flex: 1 1 100%;
    margin-bottom: var(--space-2);
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  select {
    min-width: 0;
    padding: var(--space-2);
    color: var(--color-text);
    background: var(--color-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
  }

  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    margin: 0 0 var(--space-2);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .meta code {
    flex: none;
  }

  /* 長い概要でもダイアログ内で縦スクロールにして、幅は崩さない */
  textarea {
    max-height: 50vh;
    overflow-wrap: anywhere;
  }

  .roles li {
    flex-direction: column;
    align-items: stretch;
  }
</style>
