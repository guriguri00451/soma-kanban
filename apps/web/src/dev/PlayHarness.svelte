<script lang="ts">
  import { onDestroy } from 'svelte'
  import { createApiClient } from '../lib/api/client'
  import { createWsClient } from '../lib/api/ws'
  import { createStores } from '../lib/stores'
  import PlayPanel from '../features/play/PlayPanel.svelte'
  import { DEFAULT_PREVIEW_URL_PREFIXES } from '../features/play/preview-url'
  import { MOCK_FAILING_PLAY_TASK_ID } from './mock-play'

  /** `?mock&panel=play` 専用。PlayPanel だけを単独で表示して手触りを確かめる */
  const ws = createWsClient()
  const stores = createStores({ api: createApiClient(), ws })
  ws.connect()
  onDestroy(() => {
    stores.dispose()
    ws.close()
  })

  const tasks = [
    { id: 't-4', label: '成功するタスク' },
    { id: MOCK_FAILING_PLAY_TASK_ID, label: '失敗するタスク' },
  ]
  let taskId = $state(tasks[0]!.id)
  // モックの URL は blob: なので、ここでだけ許可する。本番の既定値は変えない
  const allowedUrlPrefixes = [...DEFAULT_PREVIEW_URL_PREFIXES, 'blob:']
</script>

<main>
  <div class="tabs" role="group" aria-label="モックのタスク">
    {#each tasks as task (task.id)}
      <button type="button" aria-pressed={taskId === task.id} onclick={() => (taskId = task.id)}>{task.label}</button>
    {/each}
  </div>
  {#key taskId}
    <PlayPanel {taskId} {stores} {allowedUrlPrefixes} onClose={() => {}} />
  {/key}
</main>

<style>
  :global(*, *::before, *::after) {
    box-sizing: border-box;
  }

  main {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    max-width: 80rem;
    margin: 0 auto;
    padding: var(--space-4);
  }

  .tabs {
    display: flex;
    gap: var(--space-2);
  }

  button {
    padding: var(--space-1) var(--space-3);
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  button[aria-pressed='true'] {
    color: var(--color-accent-text);
    background: var(--color-accent);
  }
</style>
