<script lang="ts">
  import type { TaskListSlotProps } from './pane-props'

  // N-011 がタスク一覧に差し替える
  let _props: TaskListSlotProps = $props()
</script>

<p class="placeholder" data-testid="task-list-slot">タスク一覧はここに入ります</p>

<style>
  .placeholder {
    margin: 0;
    padding: var(--space-4);
    color: var(--color-text-muted);
  }
</style>
