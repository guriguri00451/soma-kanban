<script lang="ts">
  import type { TaskBodyProps } from './body-props'
  import RunButton from './RunButton.svelte'

  interface Props extends TaskBodyProps {
    logLines: readonly string[]
  }

  let { task, stores, api, logLines }: Props = $props()

  const line = $derived(stores.progress.lineFor(task.id))
  const sessions = $derived(stores.sessions.forTask(task.id))
  const hasLiveSession = $derived(sessions.some((session) => session.status !== 'exited' && session.status !== 'orphaned'))
  const idleLine = $derived.by(() => {
    if (hasLiveSession) return '作業を進めています…'
    return sessions.length === 0 ? 'まだ実行されていません' : 'セッションが止まっています'
  })
</script>

<p class="now" role="status" aria-live="polite" data-testid="task-now">いま: {line || idleLine}</p>

<!-- 列が in_progress のままセッションが落ちると、ここからしか起動し直せない -->
{#if !hasLiveSession}
  <RunButton taskId={task.id} {stores} {api} label="もう一度実行" />
{/if}

<section class="task-section" data-testid="task-log">
  <h3>ログ</h3>
  {#if logLines.length > 0}
    <ol class="log">
      {#each logLines as entry, index (index)}
        <li>{entry}</li>
      {/each}
    </ol>
  {:else}
    <p class="task-muted">このタスクを開いてからの進捗がここに残ります。</p>
  {/if}
</section>

<style>
  .now {
    margin: 0;
    padding: var(--space-3) var(--space-4);
    color: var(--color-status-running);
    background: var(--color-status-running-bg);
    border-radius: var(--radius-md);
    font-weight: var(--font-weight-bold);
    overflow-wrap: anywhere;
  }

  .log {
    max-height: 12rem;
    margin: 0;
    padding: var(--space-3);
    overflow: auto;
    list-style: none;
    background: var(--color-surface-sunken);
    border-radius: var(--radius-md);
    font-family: var(--font-mono);
    font-size: var(--font-size-sm);
    overflow-wrap: anywhere;
  }
</style>
