<script lang="ts">
  import { onMount } from 'svelte'
  import type { AgentPreset, Session } from '@soma-kanban/shared'
  import type { ApiClient } from '../../lib/api/client'
  import type { WsClient } from '../../lib/api/ws'
  import type { Stores } from '../../lib/stores'
  import { aggregateSessionStatus } from '../../lib/stores/sessions.svelte'
  import { STATUS_VIEWS } from '../board/status'
  import { loadDefaultPresetId } from './default-preset'
  import { dismissedSessions } from './dismissed-sessions.svelte'
  import { LAYOUTS, loadLayout, pickVisibleIds, saveLayout, type TerminalLayout } from './layout'
  import TerminalPane from './TerminalPane.svelte'

  interface Props {
    taskId: string
    stores: Stores
    ws: WsClient
    api: ApiClient
    onClose: () => void
  }

  let { taskId, stores, ws, api, onClose }: Props = $props()

  let presets = $state<AgentPreset[]>([])
  let presetsError = $state<string | undefined>()
  let selectedId = $state<string | undefined>()
  let layout = $state<TerminalLayout>(loadLayout())
  let isPickerOpen = $state(false)
  let pickedPresetId = $state('')
  let isStarting = $state(false)
  let panelElement: HTMLElement

  // 終了済みセッションのタブを閉じる操作はサーバに何も送らない（停止済みなので API は 409 になる）
  const sessions = $derived(stores.sessions.forTask(taskId).filter((s) => !dismissedSessions.has(s.id)))
  const activeId = $derived(sessions.some((s) => s.id === selectedId) ? selectedId : sessions[0]?.id)
  const layoutSpec = $derived(LAYOUTS.find((l) => l.id === layout) ?? LAYOUTS[0]!)
  const visibleIds = $derived(
    pickVisibleIds(
      sessions.map((s) => s.id),
      activeId,
      layoutSpec.paneCount,
    ),
  )
  const gridColumns = $derived(Math.max(1, Math.min(layoutSpec.columns, visibleIds.length)))
  const gridRows = $derived(Math.max(1, Math.ceil(visibleIds.length / gridColumns)))
  const lastError = $derived(stores.sessions.lastError)

  onMount(() => {
    api.listPresets().then(
      (loaded) => {
        presets = loaded
        const defaultPresetId = loadDefaultPresetId()
        const defaultPreset = loaded.find((p) => p.id === defaultPresetId)
        pickedPresetId = defaultPreset?.id ?? loaded[0]?.id ?? ''
        // 稼働中のセッションがあるときに足すと、パネルを開き直すたびに増えてしまう
        if (defaultPreset && !stores.sessions.forTask(taskId).some(isLive)) void startSession(defaultPreset.id)
      },
      (error: unknown) => {
        presetsError = error instanceof Error ? error.message : String(error)
      },
    )
  })

  const presetName = (session: Session): string => presets.find((p) => p.id === session.presetId)?.name ?? session.presetId
  const viewOf = (session: Session) => STATUS_VIEWS[aggregateSessionStatus([session]) as keyof typeof STATUS_VIEWS]
  const isLive = (session: Session): boolean => session.status !== 'exited' && session.status !== 'orphaned'

  function chooseLayout(next: TerminalLayout): void {
    layout = next
    saveLayout(next)
  }

  function paneTextarea(sessionId: string): HTMLElement | null {
    const cell = Array.from(panelElement.querySelectorAll<HTMLElement>('[data-session-id]')).find(
      (element) => element.dataset.sessionId === sessionId,
    )
    return cell?.querySelector('textarea') ?? null
  }

  function moveSelection(step: -1 | 1): void {
    if (sessions.length === 0) return
    const current = sessions.findIndex((s) => s.id === activeId)
    const next = sessions[(current + step + sessions.length) % sessions.length]!
    const wasInTerminal = document.activeElement?.closest('.xterm') != null
    selectedId = next.id
    // 端末で操作していた人が、切り替えたあとも続けて打てるようにする
    if (wasInTerminal) queueMicrotask(() => paneTextarea(next.id)?.focus())
  }

  function onPanelKeydown(event: KeyboardEvent): void {
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    moveSelection(event.key === 'ArrowLeft' ? -1 : 1)
  }

  function onTablistKeydown(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    moveSelection(event.key === 'ArrowLeft' ? -1 : 1)
    queueMicrotask(() => panelElement.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus())
  }

  async function startSession(presetId: string): Promise<Session | undefined> {
    // await の前に立てる。二重クリックで 2 つ起動しないようにするため
    if (isStarting || presetId === '') return undefined
    isStarting = true
    try {
      const started = await stores.sessions.start(taskId, presetId)
      if (started) selectedId = started.id
      return started
    } finally {
      isStarting = false
    }
  }

  async function submitNewSession(): Promise<void> {
    const started = await startSession(pickedPresetId)
    if (started) isPickerOpen = false
  }

  function closeTab(session: Session): void {
    if (isLive(session)) void stores.sessions.stop(session.id)
    else dismissedSessions.add(session.id)
  }

  const closeLabel = (session: Session): string =>
    isLive(session) ? `停止します: ${presetName(session)}` : `タブを閉じる: ${presetName(session)}`
</script>

<!-- Alt+←/→ は端末内（TerminalPane がキーを端末に渡さない）でもここまで届く -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="panel" aria-label="ターミナル" bind:this={panelElement} onkeydown={onPanelKeydown}>
  <header class="bar">
    <div class="tabs" role="tablist" aria-label="セッション">
      {#each sessions as session (session.id)}
        {@const view = viewOf(session)}
        <div class="tab-item" class:selected={session.id === activeId}>
          <button
            type="button"
            role="tab"
            id="terminal-tab-{session.id}"
            class="tab"
            aria-selected={session.id === activeId}
            aria-controls="terminal-pane-{session.id}"
            tabindex={session.id === activeId ? 0 : -1}
            onclick={() => (selectedId = session.id)}
            onkeydown={onTablistKeydown}
          >
            <span class="tab-name">{presetName(session)}</span>
            <span class="badge status-{aggregateSessionStatus([session])}" data-testid="session-status">
              <span aria-hidden="true">{view.glyph}</span>
              {view.label}
            </span>
          </button>
          <button
            type="button"
            class="tab-close"
            class:is-stop={isLive(session)}
            aria-label={closeLabel(session)}
            title={closeLabel(session)}
            onclick={() => closeTab(session)}
          >
            <span aria-hidden="true">{isLive(session) ? '■' : '✕'}</span>
          </button>
        </div>
      {/each}
      <button
        type="button"
        class="add"
        aria-expanded={isPickerOpen}
        onclick={() => (isPickerOpen = !isPickerOpen)}
      >
        ＋ 新しいセッション
      </button>
    </div>

    <div class="controls">
      <div class="layouts" role="group" aria-label="レイアウト">
        {#each LAYOUTS as option (option.id)}
          <button
            type="button"
            class="layout"
            aria-pressed={layout === option.id}
            aria-label={option.label}
            title={option.label}
            onclick={() => chooseLayout(option.id)}
          >
            <span aria-hidden="true">{option.id === 'single' ? '▢' : option.id === 'columns' ? '◫' : '⊞'}</span>
          </button>
        {/each}
      </div>
      <button type="button" class="close" aria-label="ターミナルを閉じる" onclick={onClose}>
        <span aria-hidden="true">✕</span> 閉じる
      </button>
    </div>
  </header>

  {#if isPickerOpen}
    <div class="picker">
      {#if presets.length === 0}
        <p class="note">
          {presetsError ? `プリセットを読み込めませんでした: ${presetsError}` : '設定からエージェントを追加してください'}
        </p>
      {:else}
        <label class="picker-field">
          プリセット
          <select bind:value={pickedPresetId} disabled={isStarting}>
            {#each presets as preset (preset.id)}
              <option value={preset.id}>{preset.name}</option>
            {/each}
          </select>
        </label>
        <button type="button" class="start" disabled={isStarting || pickedPresetId === ''} onclick={submitNewSession}>
          {isStarting ? '起動中…' : '起動'}
        </button>
      {/if}
    </div>
  {/if}

  {#if lastError}
    <p class="error" role="alert">{lastError.message}</p>
  {/if}

  <div
    class="stage"
    data-layout={layout}
    style:--pane-columns={gridColumns}
    style:--pane-rows={gridRows}
  >
    {#each sessions as session (session.id)}
      {@const isVisible = visibleIds.includes(session.id)}
      <!-- 非表示でも破棄しない: 切り替えで replay し直さず、入力途中の画面も保てる -->
      <div
        class="cell"
        class:selected={session.id === activeId}
        id="terminal-pane-{session.id}"
        role="tabpanel"
        aria-labelledby="terminal-tab-{session.id}"
        data-testid="terminal-pane"
        data-session-id={session.id}
        hidden={!isVisible}
        onfocusin={() => (selectedId = session.id)}
      >
        <TerminalPane
          sessionId={session.id}
          {ws}
          active={isVisible}
          {session}
          label={presetName(session)}
          onRestart={() => void startSession(session.presetId)}
        />
      </div>
    {:else}
      <p class="empty">セッションがありません。「＋ 新しいセッション」から起動してください</p>
    {/each}
  </div>
</section>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    padding: var(--space-3);
    box-sizing: border-box;
    background: var(--color-surface);
    color: var(--color-text);
  }

  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    min-width: 0;
  }

  .tabs {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    min-width: 0;
    overflow-x: auto;
  }

  .tab-item {
    display: inline-flex;
    align-items: stretch;
    flex: none;
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    background: var(--color-surface);
  }

  .tab-item.selected {
    border-color: var(--color-accent);
    background: var(--color-accent-bg);
  }

  button {
    font: inherit;
    color: inherit;
    cursor: pointer;
  }

  button:focus-visible,
  select:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .tab {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-2);
    background: transparent;
    border: 0;
    font-size: var(--font-size-sm);
  }

  .tab-name {
    max-width: 10rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .badge {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: 0 var(--space-2);
    border-radius: var(--radius-pill);
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-bold);
    line-height: 1.6;
    white-space: nowrap;
  }

  .status-running,
  .status-waiting,
  .status-exited,
  .status-failed {
    border: var(--border-width) solid currentcolor;
  }
  .status-running {
    color: var(--color-status-running);
    background: var(--color-status-running-bg);
  }
  .status-waiting {
    color: var(--color-status-waiting);
    background: var(--color-status-waiting-bg);
  }
  .status-exited {
    color: var(--color-status-exited);
    background: var(--color-status-exited-bg);
  }
  .status-failed {
    color: var(--color-status-failed);
    background: var(--color-status-failed-bg);
  }

  .tab-close {
    padding: 0 var(--space-2);
    background: transparent;
    border: 0;
    border-left: var(--border-width) solid var(--color-border);
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
  }

  .tab-close:hover {
    background: var(--color-surface-hover);
    color: var(--color-text);
  }

  .tab-close.is-stop:hover {
    color: var(--color-danger);
    background: var(--color-danger-bg);
  }

  .add,
  .close,
  .layout,
  .start {
    padding: var(--space-1) var(--space-2);
    background: transparent;
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
    white-space: nowrap;
  }

  .add {
    flex: none;
    border-style: dashed;
    color: var(--color-text-muted);
  }

  .add:hover,
  .close:hover,
  .layout:hover {
    background: var(--color-surface-hover);
    color: var(--color-text);
  }

  .controls {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: none;
  }

  .layouts {
    display: inline-flex;
    gap: var(--space-1);
  }

  .layout[aria-pressed='true'] {
    background: var(--color-accent-bg);
    border-color: var(--color-accent);
    color: var(--color-accent);
  }

  .picker {
    display: flex;
    align-items: end;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    background: var(--color-surface-sunken);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
  }

  .picker-field {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    color: var(--color-text-muted);
  }

  .picker select {
    padding: var(--space-1) var(--space-2);
    font: inherit;
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
  }

  .start {
    color: var(--color-accent-text);
    background: var(--color-accent);
    border-color: var(--color-accent);
  }

  .start:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .note {
    margin: 0;
    color: var(--color-text-muted);
  }

  .error {
    margin: 0;
    padding: var(--space-2) var(--space-3);
    color: var(--color-danger);
    background: var(--color-danger-bg);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
  }

  .stage {
    display: grid;
    flex: 1;
    gap: var(--space-2);
    min-width: 0;
    min-height: 0;
    grid-template-columns: repeat(var(--pane-columns), minmax(0, 1fr));
    grid-template-rows: repeat(var(--pane-rows), minmax(0, 1fr));
  }

  .cell {
    min-width: 0;
    min-height: 0;
  }

  .cell[hidden] {
    display: none;
  }

  .cell.selected :global(.pane) {
    border-color: var(--color-accent);
  }

  .empty {
    grid-column: 1 / -1;
    place-self: center;
    margin: 0;
    color: var(--color-text-muted);
  }
</style>
