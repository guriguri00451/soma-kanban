<script lang="ts">
  interface Props {
    message: string
    onRetry?: () => void
  }
  let { message, onRetry }: Props = $props()
</script>

<main role="alert">
  <h1>soma-kanban</h1>
  <p>{message}</p>
  {#if onRetry}
    <button type="button" onclick={onRetry}>もう一度試す</button>
  {/if}
</main>

<style>
  main {
    max-width: var(--dialog-width);
    margin: var(--space-6) auto;
    padding: var(--space-4);
    color: var(--color-text);
  }

  button {
    padding: var(--space-1) var(--space-3);
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    cursor: pointer;
  }
</style>
