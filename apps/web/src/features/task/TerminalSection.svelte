<script lang="ts">
  import type { AgentPreset, Session } from '@soma-kanban/shared'
  import { onMount } from 'svelte'
  import TerminalPane from '../terminal/TerminalPane.svelte'
  import type { TaskBodyProps } from './body-props'

  let { task, stores, api, ws }: TaskBodyProps = $props()

  let presets = $state<AgentPreset[]>([])
  // 開いた時点で固定する。状態の変化に合わせて勝手に別のセッションへ切り替わると、入力先を取り違える
  let openSessionId = $state<string | undefined>()

  onMount(() => {
    api.listPresets().then((loaded) => (presets = loaded), () => {})
  })

  const sessions = $derived(stores.sessions.forTask(task.id))
  const openSession = $derived(sessions.find((session) => session.id === openSessionId))

  const isLive = (session: Session) => session.status !== 'exited' && session.status !== 'orphaned'
  // 人の対応を待っているもの → 動いているもの → 最後のもの
  const preferred = $derived(
    sessions.findLast((session) => session.status === 'waiting') ?? sessions.findLast(isLive) ?? sessions.at(-1),
  )

  const presetNameOf = (session: Session) => presets.find((preset) => preset.id === session.presetId)?.name ?? session.presetId
</script>

{#if preferred}
  <section class="terminal-section">
    <div class="bar">
      <button
        type="button"
        class="task-button"
        data-testid="terminal-toggle"
        aria-expanded={openSession !== undefined}
        onclick={() => (openSessionId = openSession ? undefined : preferred.id)}
      >
        {openSession ? 'ターミナルを閉じる' : 'ターミナルを開く'}
      </button>
      {#if openSession && sessions.length > 1}
        <select aria-label="表示するセッション" data-testid="terminal-session" bind:value={openSessionId}>
          {#each sessions as session, index (session.id)}
            <option value={session.id}>{index + 1}: {presetNameOf(session)}（{session.status}）</option>
          {/each}
        </select>
      {/if}
    </div>
    {#if openSession}
      <div class="terminal" data-testid="task-terminal">
        <!-- TerminalPane は mount 時の sessionId だけを購読するので、切り替えは作り直す -->
        {#key openSession.id}
          <TerminalPane sessionId={openSession.id} {ws} session={openSession} label={presetNameOf(openSession)} />
        {/key}
      </div>
    {/if}
  </section>
{/if}

<style>
  .terminal-section {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
  }

  .bar {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  select {
    min-width: 0;
    padding: var(--space-1) var(--space-2);
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
  }

  .terminal {
    height: 24rem;
    min-width: 0;
  }
</style>
