<script lang="ts">
  import type { AuthSession } from './lib/api/auth.svelte'

  interface Props {
    /** 起動時（App をマウントできなかったとき）の案内 */
    message?: string
    onRetry?: () => void
    /** 渡すと App の上に重ねる表示になり、unauthenticated の間だけ出る（App マウント後の 401 用） */
    session?: Pick<AuthSession, 'status' | 'message'>
  }
  let { message = '', onRetry, session }: Props = $props()
</script>

{#if session}
  {#if session.status === 'unauthenticated'}
    <div class="overlay">
      <main role="alert" class="panel">
        <h1>soma-kanban</h1>
        <p>{session.message ?? '認証が切れました'}</p>
      </main>
    </div>
  {/if}
{:else}
  <main role="alert">
    <h1>soma-kanban</h1>
    <p>{message}</p>
    {#if onRetry}
      <button type="button" onclick={onRetry}>もう一度試す</button>
    {/if}
  </main>
{/if}

<style>
  main {
    max-width: var(--dialog-width);
    margin: var(--space-6) auto;
    padding: var(--space-4);
    color: var(--color-text);
  }

  .overlay {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: var(--space-4);
    background: var(--color-overlay);
  }

  .panel {
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-md);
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
