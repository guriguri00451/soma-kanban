<script lang="ts">
  // ?mock&panel=terminal 専用。App.svelte に結線される前（T-016）に、パネルだけを単独で確認するための画面。
  // main.ts が import.meta.env.DEV の中でだけ読み込むので、本番ビルドには入らない
  import { createApiClient } from '../../lib/api/client'
  import { createWsClient } from '../../lib/api/ws'
  import { createStores } from '../../lib/stores'
  import TerminalPanel from './TerminalPanel.svelte'

  const params = new URLSearchParams(location.search)
  const taskId = params.get('task') ?? 't-4'

  const api = createApiClient({})
  const ws = createWsClient()
  const stores = createStores({ api, ws })
  ws.connect()
  void stores.sessions.load()

  let isOpen = $state(true)
</script>

<main>
  {#if isOpen}
    <TerminalPanel {taskId} {stores} {ws} {api} onClose={() => (isOpen = false)} />
  {:else}
    <button type="button" onclick={() => (isOpen = true)}>ターミナルを開く</button>
  {/if}
</main>

<style>
  main {
    height: 100vh;
    box-sizing: border-box;
    padding: var(--space-4);
  }
</style>
