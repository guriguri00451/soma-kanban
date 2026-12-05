<script lang="ts">
  import type { AgentPreset } from '@soma-kanban/shared'
  import { onMount } from 'svelte'
  import { approvalInput, resolveApprovalKeys, type ApprovalAction } from './approval'
  import type { TaskBodyProps } from './body-props'

  let { task, stores, api, ws }: TaskBodyProps = $props()

  let presets = $state<AgentPreset[]>([])
  let sentAction = $state<ApprovalAction | undefined>()
  // 送信済みのセッション。status が変わる（許可待ちでなくなる）まで再送を止める。連打で承認→拒否が続けて飛ぶのを防ぐ
  let lockedSessionId = $state<string | undefined>()

  onMount(() => {
    // 取れなければプリセット不明として扱い、承認ボタンは出ない（ターミナルから操作できる）
    api.listPresets().then((loaded) => (presets = loaded), () => {})
  })

  const liveSessions = $derived(
    stores.sessions.forTask(task.id).filter((session) => session.status !== 'exited' && session.status !== 'orphaned'),
  )
  const progressEntry = $derived(stores.progress.entryFor(task.id))

  // どのセッションの許可待ちか特定できるときだけ承認の対象にする。
  // 動いているセッションが複数あると、一行がどれの質問か分からず別のセッションへ送ってしまう
  const approvalSession = $derived(
    stores.sessions.aggregateStatus(task.id) === 'waiting' && liveSessions.length === 1 && liveSessions[0]!.status === 'waiting'
      ? liveSessions[0]
      : undefined,
  )
  const approvalKeys = $derived(
    approvalSession
      ? resolveApprovalKeys(presets.find((preset) => preset.id === approvalSession.presetId), progressEntry, approvalSession.id)
      : null,
  )
  const isLocked = $derived(approvalSession !== undefined && lockedSessionId === approvalSession.id)

  // 一行が変わった = 次の質問になったので、「送りました」の表示は消す
  $effect(() => {
    void progressEntry?.line
    void approvalSession?.id
    sentAction = undefined
  })

  $effect(() => {
    if (!approvalSession) lockedSessionId = undefined
  })

  function respond(action: ApprovalAction): void {
    // クリックの瞬間に許可待ちでなくなっていたら送らない（別の入力欄へ 1 文字入れてしまうのを防ぐ）
    if (!approvalSession || !approvalKeys || isLocked) return
    const current = stores.sessions.items.find((session) => session.id === approvalSession.id)
    if (current?.status !== 'waiting') return
    ws.send({ type: 'pty:input', sessionId: approvalSession.id, data: approvalInput(approvalKeys, action) })
    sentAction = action
    lockedSessionId = approvalSession.id
  }
</script>

<section class="ask" data-testid="task-approval">
  <h3>{progressEntry?.permission ? '許可が必要です' : '入力を待っています'}</h3>
  {#if progressEntry?.line}
    <p class="command" data-testid="approval-line">{progressEntry.line}</p>
  {/if}

  {#if approvalKeys}
    <div class="actions">
      <button type="button" class="task-button primary" data-testid="approve-button" disabled={isLocked} onclick={() => respond('approve')}>許可して続ける</button>
      <button type="button" class="task-button" data-testid="deny-button" disabled={isLocked} onclick={() => respond('deny')}>拒否</button>
    </div>
    {#if sentAction}
      <p class="task-muted" data-testid="approval-sent">{sentAction === 'approve' ? '承認を送りました' : '拒否を送りました'}</p>
    {/if}
  {:else}
    <p class="task-muted" data-testid="approval-unavailable">ここからは承認できません。ターミナルを開いて操作してください。</p>
  {/if}
</section>

<style>
  .ask {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: var(--space-4);
    background: var(--color-warning-bg);
    border: var(--border-width) solid var(--color-warning);
    border-radius: var(--radius-md);
  }

  h3 {
    margin: 0;
    font-size: var(--font-size-md);
  }

  .command {
    margin: 0;
    font-family: var(--font-mono);
    font-size: var(--font-size-sm);
    overflow-wrap: anywhere;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .task-muted {
    margin: 0;
  }
</style>
