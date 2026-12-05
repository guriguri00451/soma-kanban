<script lang="ts">
  import type { TaskPaneProps } from './pane-props'

  // N-012a が状態ごとの中身を足す。それまでは見出しだけ出して、どのタスクを開いたかを示す
  let { stores, taskId }: TaskPaneProps = $props()

  const task = $derived(stores.tasks.items.find((item) => item.id === taskId))
</script>

<section class="pane" aria-label="タスク">
  {#if task}
    <header class="head">
      <h2 data-testid="task-pane-title">{task.title}</h2>
    </header>
  {:else}
    <p class="guide" data-testid="task-pane-guide">タスクを選ぶと、ここに中身が出ます。</p>
  {/if}
</section>

<style>
  .pane {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--window-bg);
    border-radius: var(--radius-lg);
    box-shadow: var(--window-frame);
    overflow: auto;
  }

  .head {
    padding: var(--space-3) var(--space-4);
    border-bottom: var(--border-width) solid var(--color-border);
  }

  h2 {
    margin: 0;
    font-size: var(--font-size-lg);
    overflow-wrap: anywhere;
  }

  .guide {
    margin: 0;
    padding: var(--space-6) var(--space-4);
    color: var(--color-text-muted);
    text-align: center;
  }
</style>
