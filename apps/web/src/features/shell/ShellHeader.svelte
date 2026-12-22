<script lang="ts">
  import type { Snippet } from 'svelte'
  import { APP_NAME } from '@soma-kanban/shared'

  interface Props {
    onCleanupWorktrees: () => void
    onOpenSettings: () => void
    /** 通知ベルなど、ヘッダー右側に足す部品 */
    actions?: Snippet
  }

  let { onCleanupWorktrees, onOpenSettings, actions }: Props = $props()
</script>

<header class="bar">
  <h1>{APP_NAME}</h1>
  <div class="spacer"></div>
  {@render actions?.()}
  <button type="button" onclick={onCleanupWorktrees} title="Done のタスクの worktree を削除（ブランチは残る）">🧹 worktree 整理</button>
  <button type="button" onclick={onOpenSettings}>⚙ 設定</button>
</header>

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-4);
    background: var(--window-bg);
    border-bottom: var(--border-width) solid var(--color-border);
  }

  h1 {
    margin: 0;
    font-size: var(--font-size-lg);
    font-weight: var(--font-weight-bold);
  }

  .spacer {
    flex: 1;
  }

  button {
    min-height: 2rem;
    padding: var(--space-1) var(--space-3);
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  button:hover {
    background: var(--color-surface-hover);
  }

  button:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
