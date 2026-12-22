<script lang="ts">
  import type { Task } from '@soma-kanban/shared'
  import type { AggregateSessionStatus } from '../../lib/stores'
  import type { ApiClient } from '../../lib/api/client'
  import ChildTaskList from './ChildTaskList.svelte'
  import { isParentTask, ORCHESTRATION_STATE_VIEWS, ROLE_LABELS, type ChildrenSummary } from './orchestration'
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
    /** GitHub 操作（Issue / PR）の失敗をやり直す。渡されたときだけ再実行ボタンを出す */
    onRetryGithub?: (taskId: string) => void
    isActive?: boolean
    /** 子から見た親のタイトル。親が別プロジェクトの絞り込みで見えないときは渡さない */
    parentTitle?: string
    /** 親カードだけに渡す。子からの集計 */
    childrenSummary?: ChildrenSummary
    /** 子の状態が変わったことを ChildTaskList へ伝える印 */
    childrenVersion?: string
    /** 渡されたときだけ、親カードで子の一覧を開ける */
    api?: ApiClient
  }

  let {
    task,
    projectName,
    status,
    attachmentCount = 0,
    thumbnailSrc,
    onPlay,
    onOpenTerminal,
    onOpenReview,
    onDelete,
    onEdit,
    onRetryGithub,
    isActive = false,
    parentTitle,
    childrenSummary,
    childrenVersion = '',
    api,
  }: Props = $props()

  const isParent = $derived(isParentTask(task) || childrenSummary !== undefined)
  const isBlocked = $derived(task.orchestrationState === 'blocked')
  // 作業中はセッションの「実行中」バッジと同じ情報なので出さない。通常と違う状態（blocked など）だけ目立たせる
  const stateView = $derived(task.orchestrationState && task.orchestrationState !== 'running' && task.parentId ? ORCHESTRATION_STATE_VIEWS[task.orchestrationState] : undefined)
  let isChildrenOpen = $state(false)

  const statusView = $derived(status === 'none' ? undefined : STATUS_VIEWS[status])
  /** サーバが「セッションが待機に入った / 終了した」で review に移したカード。In Progress の列の中で見分ける */
  const isUnread = $derived(task.column === 'review')
  const thumbnail = $derived(thumbnailSrc?.(task.id))
  // サーバから来た URL でも、リンクにするのは github.com の https だけ（javascript: などを href に入れない）
  const githubLink = (url: string | undefined) => (url !== undefined && url.startsWith('https://github.com/') ? url : undefined)
  const issueHref = $derived(githubLink(task.issueUrl))
  const prHref = $derived(githubLink(task.prUrl))
  const githubError = $derived(task.githubError)
</script>

<article class="card" class:active={isActive} data-status={status} aria-label={task.title} aria-current={isActive ? 'true' : undefined} data-unread={isUnread} data-blocked={isBlocked} data-parent={isParent} data-child={task.parentId !== undefined}>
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

  {#if task.parentId !== undefined && parentTitle !== undefined}
    <p class="lineage" data-testid="parent-link" title="親: {parentTitle}"><span aria-hidden="true">↳</span> {parentTitle}</p>
  {/if}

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
    {#if isParent}
      <span class="badge role-badge parent" data-testid="parent-badge">{ROLE_LABELS.coordinator}</span>
    {:else if task.role}
      <span class="badge role-badge" data-testid="role-badge">{ROLE_LABELS[task.role]}</span>
    {/if}
    {#if stateView}
      <span class="badge orch orch-{task.orchestrationState}" data-testid="orchestration-badge">
        <span aria-hidden="true">{stateView.glyph}</span>
        {stateView.label}
      </span>
    {/if}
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

  {#if isParent && childrenSummary}
    <div class="summary" data-testid="children-summary">
      {#if childrenSummary.total === 0}
        <span class="summary-empty">子はまだいません</span>
      {:else}
        <span class="chip chip-running" class:zero={childrenSummary.running === 0} title="作業中の子"><span aria-hidden="true">●</span> 進行中 {childrenSummary.running}</span>
        <span class="chip chip-attention" class:zero={childrenSummary.needsAttention === 0} title="人間の判断待ち（Review 列）の子"><span aria-hidden="true">◐</span> 要対応 {childrenSummary.needsAttention}</span>
        <span class="chip chip-blocked" class:zero={childrenSummary.blocked === 0} title="止まっていて親の対応が要る子"><span aria-hidden="true">■</span> blocked {childrenSummary.blocked}</span>
      {/if}
      {#if api && childrenSummary.total > 0}
        <button
          type="button"
          class="toggle"
          aria-expanded={isChildrenOpen}
          aria-label="子の一覧を{isChildrenOpen ? '閉じる' : '開く'}: {task.title}"
          onclick={() => (isChildrenOpen = !isChildrenOpen)}
        >{isChildrenOpen ? '▾' : '▸'} 子 {childrenSummary.total}</button>
      {/if}
    </div>
    {#if api && isChildrenOpen}
      <ChildTaskList {api} parentId={task.id} version={childrenVersion} {onOpenTerminal} />
    {/if}
  {/if}

  {#if issueHref || prHref}
    <div class="gh-links">
      {#if issueHref}
        <a class="gh-link" data-testid="issue-link" href={issueHref} target="_blank" rel="noopener noreferrer" title="Issue を開く">Issue #{task.issueNumber}</a>
      {/if}
      {#if prHref}
        <a class="gh-link" data-testid="pr-link" href={prHref} target="_blank" rel="noopener noreferrer" title="PR を開く">PR</a>
      {/if}
    </div>
  {/if}

  {#if githubError}
    <div class="gh-error" role="alert" data-testid="github-error">
      <span class="gh-error-text">{githubError.operation === 'issue' ? 'Issue 作成に失敗' : 'PR 作成に失敗'}: {githubError.message}</span>
      {#if onRetryGithub}
        <button type="button" class="retry" onclick={() => onRetryGithub(task.id)}>再実行</button>
      {/if}
    </div>
  {/if}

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
    background: var(--window-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
    box-shadow: var(--window-frame);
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
    box-shadow: var(--window-frame), var(--shadow-md);
  }

  /* 子の blocked は親の対応待ち。failed と同じ色でも、太い枠と記号付きバッジで区別できる */
  .card[data-blocked='true'] {
    border-color: var(--color-status-failed);
    box-shadow: 0 0 0 var(--border-width) var(--color-status-failed);
  }

  /* 子カードは親との関係が左の線で分かるようにする。親カードは線なしのまま */
  .card[data-child='true'] {
    border-inline-start: var(--space-1) solid var(--color-accent);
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

  .lineage {
    margin: 0;
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .role-badge {
    color: var(--color-text-muted);
    background: var(--color-surface-sunken);
    border: var(--border-width) solid var(--color-border);
  }
  .role-badge.parent {
    color: var(--color-accent-text);
    background: var(--color-accent);
    border-color: var(--color-accent);
    font-weight: var(--font-weight-bold);
  }

  .orch {
    font-weight: var(--font-weight-bold);
    border: var(--border-width) solid currentcolor;
  }
  .orch-running,
  .orch-rework {
    color: var(--color-status-running);
    background: var(--color-status-running-bg);
  }
  .orch-blocked,
  .orch-failed {
    color: var(--color-status-failed);
    background: var(--color-status-failed-bg);
  }
  .orch-merged {
    color: var(--color-status-exited);
    background: var(--color-status-exited-bg);
  }
  .orch-pending {
    color: var(--color-text-muted);
    background: var(--color-surface-sunken);
  }

  .summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1);
  }

  .summary-empty {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .chip {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: 0 var(--space-2);
    border-radius: var(--radius-pill);
    font-size: var(--font-size-xs);
    line-height: 1.6;
    font-weight: var(--font-weight-bold);
    white-space: nowrap;
  }
  .chip-running {
    color: var(--color-status-running);
    background: var(--color-status-running-bg);
  }
  .chip-attention {
    color: var(--color-status-waiting);
    background: var(--color-status-waiting-bg);
  }
  .chip-blocked {
    color: var(--color-status-failed);
    background: var(--color-status-failed-bg);
  }
  /* 0 件は目立たせない。件数が出ている枠だけが目に入るようにする */
  .chip.zero {
    color: var(--color-text-muted);
    background: transparent;
    font-weight: var(--font-weight-medium);
    opacity: 0.7;
  }

  .toggle {
    margin-left: auto;
    padding: 0 var(--space-2);
    color: var(--color-text-muted);
    background: transparent;
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-xs);
    line-height: 1.6;
    cursor: pointer;
  }

  .toggle:hover {
    background: var(--color-surface-hover);
    color: var(--color-text);
  }

  .toggle:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .gh-links {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
  }

  .gh-link {
    padding: 0 var(--space-2);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-pill);
    font-size: var(--font-size-xs);
    line-height: 1.6;
    color: var(--color-accent);
    text-decoration: none;
  }

  .gh-link:hover {
    background: var(--color-surface-hover);
  }

  .gh-link:focus-visible,
  .retry:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .gh-error {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-2);
    color: var(--color-status-failed);
    background: var(--color-status-failed-bg);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
  }

  .gh-error-text {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .retry {
    flex: none;
    padding: 0 var(--space-2);
    color: inherit;
    background: transparent;
    border: var(--border-width) solid currentcolor;
    border-radius: var(--radius-sm);
    font: inherit;
    cursor: pointer;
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
