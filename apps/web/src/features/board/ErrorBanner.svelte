<script lang="ts">
  export interface BannerError {
    /** 同じ原因の再表示を判別するための識別子 */
    source: string
    message: string
  }

  interface Props {
    errors: BannerError[]
    onDismiss: (source: string) => void
  }

  let { errors, onDismiss }: Props = $props()
</script>

{#if errors.length > 0}
  <div class="banners" role="alert" data-testid="error-banner">
    {#each errors as error (error.source)}
      <div class="banner">
        <span class="message"><strong>{error.source}</strong>: {error.message}</span>
        <button type="button" aria-label="{error.source}のエラーを閉じる" onclick={() => onDismiss(error.source)}>×</button>
      </div>
    {/each}
  </div>
{/if}

<style>
  .banners {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: var(--space-2) var(--space-4);
    background: var(--color-bg);
    z-index: var(--z-banner);
  }

  .banner {
    display: flex;
    align-items: flex-start;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);
    color: var(--color-danger);
    background: var(--color-danger-bg);
    border: var(--border-width) solid var(--color-danger);
    border-radius: var(--radius-md);
    font-size: var(--font-size-sm);
  }

  .message {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  button {
    padding: 0 var(--space-2);
    color: inherit;
    background: transparent;
    border: none;
    font-size: var(--font-size-lg);
    line-height: 1;
    cursor: pointer;
  }

  button:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
  }
</style>
