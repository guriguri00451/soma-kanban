<script lang="ts">
  import type { ApiClient } from '../../lib/api/client'
  import type { Stores } from '../../lib/stores'
  import { startTask } from './start-task'

  interface Props {
    taskId: string
    stores: Stores
    api: ApiClient
    label?: string
  }

  let { taskId, stores, api, label = '実行' }: Props = $props()

  let isStarting = $state(false)
  let errorMessage = $state<string | null>(null)

  async function run(): Promise<void> {
    // await の前に立てる。二重クリックを止めるため
    if (isStarting) return
    isStarting = true
    errorMessage = null
    const result = await startTask(taskId, stores, api)
    if (!result.ok) errorMessage = result.message
    isStarting = false
  }
</script>

<div class="run">
  <button type="button" class="task-button primary" data-testid="run-task" disabled={isStarting} onclick={run}>
    {isStarting ? '起動中…' : label}
  </button>
  {#if errorMessage}
    <p class="task-error" role="alert">{errorMessage}</p>
  {/if}
</div>

<style>
  .run {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-2);
  }
</style>
