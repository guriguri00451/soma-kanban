<script lang="ts">
  // ?mock&panel=review 専用。App.svelte に結線される前（T-016）に、パネルだけを単独で確認するための画面。
  // main.ts が import.meta.env.DEV の中でだけ読み込むので、本番ビルドには入らない
  import { createApiClient } from '../../lib/api/client'
  import { createWsClient } from '../../lib/api/ws'
  import { createStores } from '../../lib/stores'
  import ReviewPanel from './ReviewPanel.svelte'

  const params = new URLSearchParams(location.search)
  // t-7: 画像 3 + 動画 1。t-8: 送信が session_not_running で失敗する。t-9: メディアなし
  const taskId = params.get('task') ?? 't-7'

  const api = createApiClient({})
  const ws = createWsClient()
  const stores = createStores({ api, ws })
  ws.connect()

  let isOpen = $state(true)
  let sentCount = $state(0)
</script>

<main>
  {#if isOpen}
    <ReviewPanel {taskId} {stores} {api} onClose={() => (isOpen = false)} onSent={() => (sentCount += 1)} />
  {:else}
    <button type="button" onclick={() => (isOpen = true)}>レビューを開く</button>
  {/if}
  <output class="sent">送信済み: {sentCount}</output>
</main>

<style>
  main {
    height: 100vh;
    box-sizing: border-box;
    padding: var(--space-4);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  main > :first-child {
    flex: 1;
    min-height: 0;
  }
  .sent {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }
</style>
