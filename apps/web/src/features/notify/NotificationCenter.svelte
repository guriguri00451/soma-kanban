<script lang="ts">
  import { onMount } from 'svelte'
  import type { NotifyLevel } from '@soma-kanban/shared'
  import type { NotificationsStore } from '../../lib/stores/notifications.svelte'

  interface Props {
    notifications: NotificationsStore
    onOpenTask?: (taskId: string) => void
    /** 通知の taskId からタスク名を引く。無ければ表示しない */
    taskTitleOf?: (taskId: string) => string | undefined
  }

  let { notifications, onOpenTask, taskTitleOf }: Props = $props()

  // 色だけに頼らず、記号と文字でもレベルを区別する
  const LEVEL_VIEWS: Record<NotifyLevel, { glyph: string; label: string }> = {
    info: { glyph: 'ℹ', label: '情報' },
    success: { glyph: '✓', label: '成功' },
    warning: { glyph: '▲', label: '警告' },
    error: { glyph: '✕', label: 'エラー' },
  }

  let isOpen = $state(false)
  let root: HTMLElement | undefined = $state()
  // ストアの項目は受信時刻を持たないので、ここで届いた時刻を覚える（マウント前の分は時刻なし）
  let receivedAt = $state<Record<number, number>>({})

  onMount(() =>
    notifications.onNotify((item) => {
      receivedAt = { ...receivedAt, [item.id]: Date.now() }
    }),
  )

  const unreadCount = $derived(notifications.unreadCount)

  const timeFormat = new Intl.DateTimeFormat('ja-JP', { hour: '2-digit', minute: '2-digit' })
  const formatTime = (id: number) => (receivedAt[id] === undefined ? undefined : timeFormat.format(receivedAt[id]))

  function open(taskId: string | undefined): void {
    if (taskId === undefined) return
    isOpen = false
    onOpenTask?.(taskId)
  }

  function onWindowPointerDown(event: PointerEvent): void {
    if (isOpen && root && event.target instanceof Node && !root.contains(event.target)) isOpen = false
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && isOpen) {
      isOpen = false
      root?.querySelector<HTMLElement>('.bell')?.focus()
    }
  }
</script>

<svelte:window onpointerdown={onWindowPointerDown} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="center" bind:this={root} onkeydown={onKeydown}>
  <button
    type="button"
    class="bell"
    aria-label={unreadCount > 0 ? `通知（未読 ${unreadCount} 件）` : '通知'}
    aria-expanded={isOpen}
    aria-controls="notification-panel"
    onclick={() => (isOpen = !isOpen)}
  >
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path
        d="M8 2a4 4 0 0 0-4 4v2.5L2.5 11h11L12 8.5V6a4 4 0 0 0-4-4z M6.5 13a1.5 1.5 0 0 0 3 0"
        fill="none"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linejoin="round"
        stroke-linecap="round"
      />
    </svg>
    {#if unreadCount > 0}
      <span class="badge" data-testid="unread-badge" aria-hidden="true">{unreadCount}</span>
    {/if}
  </button>

  {#if isOpen}
    <div class="panel" id="notification-panel" role="region" aria-label="通知の一覧">
      <div class="panel-head">
        <strong>通知</strong>
        <button type="button" disabled={unreadCount === 0} onclick={() => notifications.markAllRead()}>すべて既読</button>
      </div>
      {#if notifications.items.length === 0}
        <p class="empty">通知はありません</p>
      {:else}
        <ul role="list" aria-label="通知">
          {#each notifications.items as item (item.id)}
            {@const view = LEVEL_VIEWS[item.level]}
            {@const taskTitle = item.taskId === undefined ? undefined : taskTitleOf?.(item.taskId)}
            {@const time = formatTime(item.id)}
            <li class:unread={!item.isRead} data-level={item.level}>
              <button
                type="button"
                class="item"
                disabled={item.taskId === undefined}
                onclick={() => open(item.taskId)}
              >
                <span class="level level-{item.level}">
                  <span aria-hidden="true">{view.glyph}</span>
                  {view.label}
                </span>
                <span class="title">{item.title}</span>
                {#if item.body}<span class="body">{item.body}</span>{/if}
                <span class="meta">
                  {#if taskTitle}<span class="task">{taskTitle}</span>{/if}
                  {#if time}<time>{time}</time>{/if}
                  {#if !item.isRead}<span class="new">未読</span>{/if}
                </span>
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</div>

<style>
  .center {
    position: relative;
  }

  button {
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  button:hover:not(:disabled) {
    background: var(--color-surface-hover);
  }

  button:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .bell {
    position: relative;
    display: inline-grid;
    place-items: center;
    min-width: 2rem;
    min-height: 2rem;
    padding: var(--space-1) var(--space-2);
  }

  .badge {
    position: absolute;
    top: calc(var(--space-1) * -1.5);
    right: calc(var(--space-1) * -1.5);
    min-width: 1.1rem;
    padding: 0 var(--space-1);
    color: var(--color-accent-text);
    background: var(--color-danger);
    border-radius: var(--radius-pill);
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-bold);
    line-height: 1.1rem;
    text-align: center;
  }

  .panel {
    position: absolute;
    top: calc(100% + var(--space-2));
    right: 0;
    z-index: var(--z-banner);
    display: flex;
    flex-direction: column;
    width: min(var(--notify-panel-width), calc(100vw - var(--space-4) * 2));
    max-height: var(--notify-panel-max-height);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);
  }

  .panel-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-2) var(--space-3);
    border-bottom: var(--border-width) solid var(--color-border);
  }

  .panel-head button {
    padding: var(--space-1) var(--space-2);
  }

  button:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .empty {
    margin: 0;
    padding: var(--space-4);
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
    text-align: center;
  }

  ul {
    margin: 0;
    padding: 0;
    overflow-y: auto;
    list-style: none;
  }

  li {
    border-bottom: var(--border-width) solid var(--color-border);
  }

  li:last-child {
    border-bottom: none;
  }

  li.unread {
    background: var(--color-accent-bg);
  }

  .item {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-1);
    width: 100%;
    padding: var(--space-2) var(--space-3);
    text-align: left;
    background: transparent;
    border: none;
    border-radius: 0;
  }

  .item:disabled {
    opacity: 1;
    cursor: default;
  }

  .level {
    padding: 0 var(--space-2);
    border-radius: var(--radius-pill);
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-bold);
  }

  .level-info {
    color: var(--color-text-muted);
    background: var(--color-surface-sunken);
  }

  .level-success {
    color: var(--color-status-exited);
    background: var(--color-status-exited-bg);
  }

  .level-warning {
    color: var(--color-status-waiting);
    background: var(--color-status-waiting-bg);
  }

  .level-error {
    color: var(--color-status-failed);
    background: var(--color-status-failed-bg);
  }

  .title {
    font-weight: var(--font-weight-medium);
    overflow-wrap: anywhere;
  }

  .body {
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }

  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
  }

  .new {
    color: var(--color-accent);
    font-weight: var(--font-weight-bold);
  }
</style>
