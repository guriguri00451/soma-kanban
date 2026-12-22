<script lang="ts">
  import type { FinishResponse } from '@soma-kanban/shared'
  import { toSafeExternalUrl } from './finish-state'

  let { result }: { result: FinishResponse } = $props()

  const SHORT_SHA_LENGTH = 7
  const safePrUrl = $derived(result.mode === 'pr' ? toSafeExternalUrl(result.prUrl) : undefined)
</script>

<div class="result" role="status" data-testid="done-success">
  {#if result.mode === 'pr'}
    <p>push して PR を作りました</p>
    {#if safePrUrl}
      <a href={safePrUrl} target="_blank" rel="noopener noreferrer" data-testid="done-pr-link">{safePrUrl}</a>
    {:else}
      <p data-testid="done-pr-unsafe">PR の URL を安全に開けない形式だったので、リンクにしていません</p>
    {/if}
  {:else}
    <p data-testid="done-merged">
      <code>{result.baseBranch}</code> にマージして push しました（コミット
      <code title={result.mergedSha}>{result.mergedSha.slice(0, SHORT_SHA_LENGTH)}</code>）
    </p>
    {#if !result.isLocalBaseUpdated}
      <p class="stale" data-testid="done-local-stale">ローカルの {result.baseBranch} は更新していません。pull してください</p>
    {/if}
  {/if}
</div>

<style>
  .result {
    display: grid;
    gap: var(--space-2);
    padding: var(--space-3);
    color: var(--color-success);
    background: var(--color-success-bg);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
    overflow-wrap: anywhere;
  }

  p {
    margin: 0;
  }

  code {
    font-family: var(--font-mono);
  }

  a {
    color: inherit;
    font-weight: var(--font-weight-bold);
  }

  a:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .stale {
    padding: var(--space-2);
    color: var(--color-warning);
    background: var(--color-warning-bg);
    border-radius: var(--radius-sm);
  }
</style>
