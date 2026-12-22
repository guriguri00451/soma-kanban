<script lang="ts">
  import TaskDetail from '../task/TaskDetail.svelte'
  import type { TaskPaneProps } from './pane-props'

  let { stores, api, ws, taskId, onSelectTask }: TaskPaneProps = $props()

  // 削除の応答待ちの間に別のタスクを選んだ場合は、その選択を外さない
  function clearSelectionIfDeleted(deletedId: string): void {
    if (taskId === deletedId) onSelectTask(null)
  }

  const task = $derived(stores.tasks.items.find((item) => item.id === taskId))
</script>

<section class="pane" aria-label="タスク">
  {#if task}
    <!-- 前のタスクのターミナル・入力中の内容・エラーを持ち越さないよう、タスクごとに作り直す -->
    {#key task.id}
      <TaskDetail {task} {stores} {api} {ws} onDeleted={clearSelectionIfDeleted} />
    {/key}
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

  .guide {
    margin: 0;
    padding: var(--space-6) var(--space-4);
    color: var(--color-text-muted);
    text-align: center;
  }
</style>
