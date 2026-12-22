<script lang="ts">
  import { onMount } from 'svelte'
  import type { AgentPreset, Session } from '@soma-kanban/shared'
  import type { ApiClient } from '../../../lib/api/client'
  import type { WsClient } from '../../../lib/api/ws'
  import type { Stores } from '../../../lib/stores'
  import { STATUS_VIEWS } from '../../board/status'
  import TerminalPane from '../../terminal/TerminalPane.svelte'
  import { approvalInput, resolveApprovalKeys, type ApprovalAction } from '../../task/approval'

  interface Props {
    taskId: string | null
    stores: Stores
    ws: WsClient
    api: ApiClient
  }

  let { taskId, stores, ws, api }: Props = $props()

  const IDLE_LINES = {
    none: 'まだ実行されていません',
    running: '作業を進めています…',
    waiting: '許可を待っています',
    exited: '完了しました',
    failed: '失敗しました',
  } as const

  let presets = $state<AgentPreset[]>([])
  let isDetailOpen = $state(false)
  let sentAction = $state<ApprovalAction | undefined>()
  // 送信済みのセッション。status が変わる（許可待ちでなくなる）まで再送を止める。連打で承認→拒否が続けて飛ぶのを防ぐ
  let lockedSessionId = $state<string | undefined>()

  onMount(() => {
    // 取れなければプリセット不明として扱い、承認ボタンは出ない（詳細から操作できる）
    api.listPresets().then((loaded) => (presets = loaded), () => {})
  })

  const task = $derived(stores.tasks.items.find((entry) => entry.id === taskId))
  const sessions = $derived(taskId === null ? [] : stores.sessions.forTask(taskId))
  const aggregate = $derived(taskId === null ? 'none' : stores.sessions.aggregateStatus(taskId))
  const isLive = (session: Session): boolean => session.status !== 'exited' && session.status !== 'orphaned'
  const liveSessions = $derived(sessions.filter(isLive))
  // 詳細で見せるのは、動いているものがあればその最新、無ければ最後のセッション
  const detailSession = $derived(liveSessions.at(-1) ?? sessions.at(-1))
  const progressLine = $derived(taskId === null ? '' : stores.progress.lineFor(taskId))
  const progressEntry = $derived(taskId === null ? undefined : stores.progress.entryFor(taskId))
  const statusView = $derived(aggregate === 'none' ? undefined : STATUS_VIEWS[aggregate])

  // どのセッションの許可待ちか特定できるときだけ承認の対象にする。
  // 動いているセッションが複数あると、一行がどれの質問か分からず別のセッションへ送ってしまう
  const approvalSession = $derived(
    aggregate === 'waiting' && liveSessions.length === 1 && liveSessions[0]!.status === 'waiting' ? liveSessions[0] : undefined,
  )
  const approvalKeys = $derived(
    approvalSession
      ? resolveApprovalKeys(presets.find((preset) => preset.id === approvalSession.presetId), progressEntry, approvalSession.id)
      : null,
  )

  // 一行が変わった = 次の質問になったので、「送りました」の表示は消す
  $effect(() => {
    void progressLine
    void approvalSession?.id
    sentAction = undefined
  })

  const isApprovalLocked = $derived(approvalSession !== undefined && lockedSessionId === approvalSession.id)

  $effect(() => {
    if (!approvalSession) lockedSessionId = undefined
  })

  function respond(action: ApprovalAction): void {
    // クリックの瞬間に許可待ちでなくなっていたら送らない（別の入力欄へ 1 文字入れてしまうのを防ぐ）
    if (!approvalSession || !approvalKeys || isApprovalLocked) return
    const current = stores.sessions.items.find((session) => session.id === approvalSession.id)
    if (current?.status !== 'waiting') return
    ws.send({ type: 'pty:input', sessionId: approvalSession.id, data: approvalInput(approvalKeys, action) })
    sentAction = action
    lockedSessionId = approvalSession.id
  }

  const presetNameOf = (session: Session): string => presets.find((preset) => preset.id === session.presetId)?.name ?? session.presetId
</script>

<section class="run" aria-label="Run 進捗" data-testid="run-view">
  {#if taskId === null || !task}
    <p class="empty">Compose でタスクを選んで「実行」を押すと、ここに進捗が出ます</p>
  {:else}
    <header class="head">
      <h2 class="title">{task.title}</h2>
      {#if statusView}
        <span class="badge status-{aggregate}" data-testid="run-status">
          <span aria-hidden="true">{statusView.glyph}</span>
          {statusView.label}
        </span>
      {/if}
    </header>

    <p class="line" class:muted={progressLine === ''} role="status" aria-live="polite" data-testid="run-line">
      {progressLine === '' ? IDLE_LINES[aggregate] : progressLine}
    </p>

    {#if aggregate === 'waiting'}
      <div class="approval" data-testid="run-approval">
        {#if approvalKeys}
          <div class="actions">
            <button type="button" class="approve" data-testid="approve-button" disabled={isApprovalLocked} onclick={() => respond('approve')}>承認</button>
            <button type="button" class="deny" data-testid="deny-button" disabled={isApprovalLocked} onclick={() => respond('deny')}>拒否</button>
          </div>
          {#if sentAction}
            <p class="hint" data-testid="approval-sent">{sentAction === 'approve' ? '承認を送りました' : '拒否を送りました'}</p>
          {/if}
        {:else}
          <p class="hint" data-testid="approval-unavailable">ここからは承認できません。詳細を開いて操作してください</p>
        {/if}
      </div>
    {/if}

    {#if detailSession}
      <div class="detail">
        <button
          type="button"
          class="detail-toggle"
          aria-expanded={isDetailOpen}
          aria-controls="run-terminal"
          data-testid="detail-toggle"
          onclick={() => (isDetailOpen = !isDetailOpen)}
        >
          {isDetailOpen ? '詳細を閉じる' : '詳細を開く'}
        </button>
        {#if isDetailOpen}
          <div class="terminal" id="run-terminal" data-testid="run-terminal">
            <TerminalPane sessionId={detailSession.id} {ws} session={detailSession} label={presetNameOf(detailSession)} />
          </div>
        {/if}
      </div>
    {/if}
  {/if}
</section>

<style>
  .run {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: var(--space-4);
    min-height: 0;
    min-width: 0;
    padding: var(--space-5) var(--space-4);
    overflow: auto;
  }

  .empty {
    margin: 0;
    color: var(--color-text-muted);
  }

  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-3);
  }

  .title {
    margin: 0;
    min-width: 0;
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-medium);
    color: var(--color-text-muted);
    overflow-wrap: anywhere;
  }

  .badge {
    padding: 0 var(--space-2);
    border: var(--border-width) solid currentColor;
    border-radius: var(--radius-pill);
    font-size: var(--font-size-sm);
    white-space: nowrap;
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

  /* 「今やっていること」が主役なので、見出しより大きく出す */
  .line {
    margin: 0;
    font-size: var(--font-size-xl);
    font-weight: var(--font-weight-bold);
    line-height: var(--line-height-tight);
    overflow-wrap: anywhere;
  }

  .line.muted {
    color: var(--color-text-muted);
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-3);
  }

  .approve,
  .deny,
  .detail-toggle {
    min-height: 2.75rem;
    padding: var(--space-2) var(--space-5);
    font: inherit;
    font-weight: var(--font-weight-bold);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
    cursor: pointer;
  }

  .approve {
    color: var(--color-accent-text);
    background: var(--color-accent);
    border-color: var(--color-accent);
  }

  .deny {
    color: var(--color-danger);
    background: var(--color-danger-bg);
    border-color: var(--color-danger);
  }

  .detail-toggle {
    color: var(--color-text);
    background: var(--color-surface);
    font-weight: var(--font-weight-medium);
  }

  .approve:hover:not(:disabled),
  .deny:hover:not(:disabled),
  .detail-toggle:hover {
    filter: brightness(1.08);
  }

  .approve:disabled,
  .deny:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .approve:focus-visible,
  .deny:focus-visible,
  .detail-toggle:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .hint {
    margin: var(--space-2) 0 0;
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .approval .actions + .hint {
    margin-top: var(--space-3);
  }

  .approval > .hint:only-child {
    margin: 0;
  }

  .detail {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-3);
    min-height: 0;
  }

  .terminal {
    display: flex;
    flex: 1;
    flex-direction: column;
    align-self: stretch;
    min-height: 16rem;
    background: var(--terminal-background);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
    overflow: hidden;
  }
</style>
