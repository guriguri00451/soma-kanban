<script lang="ts">
  import { onMount } from 'svelte'
  import PlayPanel from '../play/PlayPanel.svelte'
  import { DEFAULT_PREVIEW_URL_PREFIXES } from '../play/preview-url'
  import type { TaskBodyProps } from './body-props'

  let { task, stores }: TaskBodyProps = $props()

  // ?mock のプレビューは blob: URL なので、開発時のモックに限って許可する
  const allowedUrlPrefixes =
    import.meta.env.DEV && new URLSearchParams(location.search).has('mock') ? [...DEFAULT_PREVIEW_URL_PREFIXES, 'blob:'] : undefined

  let isOpen = $state(false)

  const isActive = () => ['starting', 'ready'].includes(stores.play.stateFor(task.id).status)
  const isRunning = $derived(isActive())

  // 別のタスクから戻ったとき、起動したままの Play は開いて見せる（停止の操作がパネル内にしか無いため）
  onMount(async () => {
    await stores.play.load(task.id)
    // 応答の前に部品が壊れることがあるので、derived は読まない
    if (isActive()) isOpen = true
  })
</script>

{#if isOpen}
  <PlayPanel taskId={task.id} {stores} {allowedUrlPrefixes} onClose={() => (isOpen = false)} />
{:else}
  <div>
    <button type="button" class="task-button" data-testid="play-open" onclick={() => (isOpen = true)}>
      ▶ Play{isRunning ? '（実行中）' : ''}
    </button>
  </div>
{/if}
