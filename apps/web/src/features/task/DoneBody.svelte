<script lang="ts">
  import type { TaskBodyProps } from './body-props'
  import { finishRunFor } from './finish/finish-run.svelte'
  import FinishResult from './finish/FinishResult.svelte'

  let { task, stores }: TaskBodyProps = $props()

  const run = $derived(finishRunFor(stores, task.id))
</script>

<section class="task-section" data-testid="done-body">
  <h3>完了処理</h3>
  {#if run.result}
    <FinishResult result={run.result} />
  {:else if run.isSubmitting}
    <p class="task-muted">完了処理の結果を待っています…</p>
  {:else}
    <p class="task-muted">完了しました</p>
  {/if}
</section>
