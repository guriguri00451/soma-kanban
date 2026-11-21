<script lang="ts">
  import { onDestroy } from 'svelte'
  import type { NotifyLevel, ServerMessage } from '@soma-kanban/shared'
  import { createApiClient } from '../lib/api/client'
  import { createWsClient } from '../lib/api/ws'
  import { createStores } from '../lib/stores'
  import NotificationCenter from '../features/notify/NotificationCenter.svelte'
  import NotifySettings from '../features/notify/NotifySettings.svelte'
  import { startNotifyEffects } from '../features/notify/notify-effects'
  import { getNotifySettings } from '../features/notify/settings.svelte'

  interface Props {
    emit: (message: ServerMessage) => void
  }
  let { emit }: Props = $props()

  /** `?mock&notify` 専用。ベル・バッジ・音・タブのタイトルを確かめるため、通知を数秒おきに流す */
  const NOTIFY_INTERVAL_MS = 4000
  const LEVELS: NotifyLevel[] = ['success', 'warning', 'error', 'info']

  const ws = createWsClient()
  const stores = createStores({ api: createApiClient(), ws })
  ws.connect()

  const stopEffects = startNotifyEffects({
    stores,
    settings: getNotifySettings(),
    onOpenTask: (taskId) => console.info('open task', taskId),
  })

  let count = 0
  const timer = setInterval(() => {
    const level = LEVELS[count % LEVELS.length]!
    count += 1
    emit({ type: 'notify', title: `タスク ${count} が ${level}`, body: 'モックの通知です', level, taskId: `t-${(count % 8) + 1}` })
  }, NOTIFY_INTERVAL_MS)

  onDestroy(() => {
    clearInterval(timer)
    stopEffects()
    stores.dispose()
    ws.close()
  })
</script>

<header>
  <h1>soma-kanban（通知の確認）</h1>
  <div class="spacer"></div>
  <NotificationCenter notifications={stores.notifications} taskTitleOf={(id) => `タスク ${id}`} />
</header>
<main>
  <NotifySettings />
</main>

<style>
  :global(*, *::before, *::after) {
    box-sizing: border-box;
  }

  header {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-4);
    background: var(--color-surface);
    border-bottom: var(--border-width) solid var(--color-border);
  }

  h1 {
    margin: 0;
    font-size: var(--font-size-lg);
  }

  .spacer {
    flex: 1;
  }

  main {
    max-width: var(--dialog-width);
    padding: var(--space-4);
  }
</style>
