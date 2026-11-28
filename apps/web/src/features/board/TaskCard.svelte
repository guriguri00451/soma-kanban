<script lang="ts">
  import type { Task } from '@soma-kanban/shared'
  import type { AggregateSessionStatus } from '../../lib/stores'
  import { STATUS_VIEWS } from './status'

  interface Props {
    task: Task
    projectName?: string
    status: AggregateSessionStatus
    /** 添付画像の枚数。0・未取得のときはバッジを出さない */
    attachmentCount?: number
    /** 取得（認証つき fetch → blob URL）は T-015 の担当。ここでは受け取った src を出すだけ */
    thumbnailSrc?: (taskId: string) => string | undefined
    onPlay: (taskId: string) => void
    onOpenTerminal: (taskId: string) => void
    onOpenReview: (taskId: string) => void
    onDelete: (taskId: string) => void
    onEdit?: (taskId: string) => void
    isActive?: boolean
  }

  let { task, projectName, status, attachmentCount = 0, thumbnailSrc, onPlay, onOpenTerminal, onOpenReview, onDelete, onEdit, isActive = false }: Props = $props()

  const statusView = $derived(status === 'none' ? undefined : STATUS_VIEWS[status])
  /** サーバが「セッションが待機に入った / 終了した」で review に移したカード。In Progress の列の中で見分ける */
  const isUnread = $derived(task.column === 'review')
  const thumbnail = $derived(thumbnailSrc?.(task.id))
</script>

<article class="card" class:active={isActive} data-status={status} aria-label={task.title} aria-current={isActive ? 'true' : undefined} data-unread={isUnread}>
  {#if isUnread}
    <span class="unread" data-testid="unread-mark" role="img" aria-label="未読（レビュー待ち）" title="未読（レビュー待ち）"></span>
  {/if}
  <div class="thumb" class:has-image={thumbnail !== undefined}>
    {#if thumbnail}
      <img src={thumbnail} alt="{task.title} の最新のスクリーンショット" loading="lazy" draggable="false" />
    {:else}
      <span class="placeholder" aria-hidden="true">{statusView?.glyph ?? '▫'}</span>
    {/if}
  </div>

  <div class="heading">
    <h3 class="title">{task.title}</h3>
    {#if onEdit}
      <button
        type="button"
        class="action edit"
        aria-label="タスクを編集: {task.title}"
        title="編集"
        onclick={() => onEdit(task.id)}
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path d="M2.5 13.5l.5-3 7.5-7.5 2.5 2.5-7.5 7.5z M9 4.5l2.5 2.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
        </svg>
      </button>
    {/if}
  </div>

  <div class="meta">
    {#if projectName}
      <span class="badge project" title="プロジェクト">{projectName}</span>
    {/if}
    {#if attachmentCount > 0}
      <span class="badge attachment" data-testid="attachment-badge" title="添付画像 {attachmentCount} 枚" aria-label="添付画像 {attachmentCount} 枚">
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <path d="M2 3h12v10H2z M2 11l3.5-3.5 2.5 2.5 2-2 4 3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
        </svg>
        {attachmentCount}
      </span>
    {/if}
    {#if statusView}
      <span class="badge status status-{status}" data-testid="status-badge">
        <span aria-hidden="true">{statusView.glyph}</span>
        {statusView.label}
      </span>
    {/if}
  </div>

  {#if task.branch}
    <div class="branch" title={task.branch}><span aria-hidden="true">⎇</span> {task.branch}</div>
  {/if}

  <div class="actions">
    <button
      type="button"
      class="action primary"
      aria-label="ターミナルを開く: {task.title}"
      title="ターミナル"
      onclick={() => onOpenTerminal(task.id)}
    >
      <svg viewBox="0 0 16 16" width="24" height="24" aria-hidden="true">
        <path d="M2 3h12v10H2z M4.5 6l2.5 2-2.5 2 M8.5 10.5h3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
    <div class="secondary">
    <button type="button" class="action" aria-label="Play: {task.title}" title="Play" onclick={() => onPlay(task.id)}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 2.5v11l9-5.5z" fill="currentColor" /></svg>
    </button>
    <button
      type="button"
      class="action"
      aria-label="レビューを開く: {task.title}"
      title="レビュー"
      onclick={() => onOpenReview(task.id)}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path d="M2 4h12v8H2z M2 11l3.5-3.5 2.5 2.5 2-2 4 3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" />
      </svg>
    </button>
    <button
      type="button"
      class="action danger"
      aria-label="タスクを削除: {task.title}"
      title="削除"
      onclick={() => onDelete(task.id)}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path d="M3 4.5h10 M6.5 4.5V3h3v1.5 M4.5 4.5l.7 8.5h5.6l.7-8.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
    </div>
  </div>
</article>

<style>
  .card {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-sm);
    transition:
      box-shadow var(--duration-fast) var(--ease-standard),
      border-color var(--duration-fast) var(--ease-standard);
    min-width: 0;
  }

  .unread {
    position: absolute;
    top: var(--space-2);
    right: var(--space-2);
    z-index: 1;
    width: var(--unread-mark-size);
    height: var(--unread-mark-size);
    background: var(--color-unread);
    border: var(--border-width) solid var(--color-surface);
    border-radius: var(--radius-pill);
  }

  .card:hover {
    box-shadow: var(--shadow-md);
  }

  .card[data-status='failed'] {
    border-color: var(--color-status-failed);
  }

  .card.active {
    background: var(--color-accent-bg);
    border-color: var(--color-accent);
    /* 光らせる色は accent から派生させる。:root で var() を固定するとテーマ切替で追従しないため、ここで合成する */
    box-shadow:
      0 0 0 var(--border-width) var(--color-accent),
      0 0 16px 2px color-mix(in srgb, var(--color-accent) 55%, transparent);
    animation: active-glow 2.4s ease-in-out infinite;
  }

  @keyframes active-glow {
    50% {
      box-shadow:
        0 0 0 var(--border-width) var(--color-accent),
        0 0 24px 4px color-mix(in srgb, var(--color-accent) 75%, transparent);
    }
  }

  /* 動きが苦手な人向け。光は残して脈動だけ止める */
  @media (prefers-reduced-motion: reduce) {
    .card.active {
      animation: none;
    }
  }

  .thumb {
    display: grid;
    place-items: center;
    height: var(--card-thumb-height);
    overflow: hidden;
    background: var(--color-surface-sunken);
    border-radius: var(--radius-sm);
    color: var(--color-text-muted);
  }

  /* 画像が無いときは場所を取りすぎないよう低くする */
  .thumb:not(.has-image) {
    height: var(--card-thumb-placeholder-height);
  }

  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .placeholder {
    font-size: var(--font-size-xl);
    opacity: 0.6;
  }

  .heading {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
  }

  .edit {
    flex: none;
    margin-left: auto;
  }

  .title {
    margin: 0;
    min-width: 0;
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-medium);
    line-height: var(--line-height-tight);
    /* 長い英数字の連続（URL など）でもカードからはみ出さない */
    overflow-wrap: anywhere;
  }

  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
  }

  .badge {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    max-width: 100%;
    padding: 0 var(--space-2);
    border-radius: var(--radius-pill);
    font-size: var(--font-size-xs);
    line-height: 1.6;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .attachment {
    background: var(--color-surface-sunken);
    color: var(--color-text-muted);
    border: var(--border-width) solid var(--color-border);
  }

  .project {
    background: var(--color-surface-sunken);
    color: var(--color-text-muted);
    border: var(--border-width) solid var(--color-border);
  }

  .status {
    font-weight: var(--font-weight-bold);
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

  .branch {
    font-family: var(--font-mono);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .secondary {
    display: flex;
    gap: var(--space-1);
  }

  .action {
    display: inline-grid;
    place-items: center;
    width: 1.875rem;
    height: 1.875rem;
    padding: 0;
    color: var(--color-text-muted);
    background: transparent;
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    cursor: pointer;
    transition: background var(--duration-fast) var(--ease-standard);
  }

  .action:hover {
    background: var(--color-surface-hover);
    color: var(--color-text);
  }

  .action:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .danger:hover {
    color: var(--color-status-failed);
    background: var(--color-status-failed-bg);
  }

  /* タスクの実行（エージェント起動）への入口なので、カードの主操作として強調する */
  .primary {
    width: 3rem;
    height: 3rem;
    border-radius: var(--radius-pill);
    color: var(--color-accent-text);
    background: var(--color-accent);
    border-color: var(--color-accent);
  }

  .primary:hover {
    background: var(--color-accent);
    color: var(--color-accent-text);
    filter: brightness(1.1);
  }
</style>
