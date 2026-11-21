<script lang="ts">
  import type { ScanRoot } from '@soma-kanban/shared'
  import { onMount } from 'svelte'
  import type { ApiClient } from '../../lib/api/client'
  import type { Stores } from '../../lib/stores'

  interface Props {
    api: ApiClient
    stores: Stores
  }

  let { api, stores }: Props = $props()

  let roots = $state<ScanRoot[]>([])
  let pathInput = $state('')
  let isBusy = $state(false)
  let errorMessage = $state<string | null>(null)

  const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

  async function reload(): Promise<void> {
    try {
      roots = await api.listScanRoots()
    } catch (error) {
      errorMessage = messageOf(error)
    }
  }

  async function run(action: () => Promise<void>): Promise<void> {
    if (isBusy) return
    isBusy = true
    errorMessage = null
    try {
      await action()
    } catch (error) {
      errorMessage = messageOf(error)
    } finally {
      isBusy = false
    }
  }

  const add = (event: Event) => {
    event.preventDefault()
    const path = pathInput.trim()
    if (path === '') {
      errorMessage = 'パスを入力してください'
      return Promise.resolve()
    }
    return run(async () => {
      await api.createScanRoot({ path })
      pathInput = ''
      await reload()
      // 追加したらすぐ検出結果が見られるようにする
      await stores.projects.rescan()
    })
  }

  const remove = (root: ScanRoot) =>
    run(async () => {
      await api.deleteScanRoot(root.id)
      await reload()
      await stores.projects.load()
    })

  const rescan = () => run(() => stores.projects.rescan())

  onMount(reload)
</script>

<section aria-labelledby="scan-roots-heading">
  <h3 id="scan-roots-heading">スキャン対象</h3>
  <p class="hint">配下の git リポジトリをプロジェクトとして自動検出します。</p>

  {#if roots.length === 0}
    <p class="empty">スキャン対象はまだありません。</p>
  {:else}
    <ul>
      {#each roots as root (root.id)}
        <li>
          <code>{root.path}</code>
          <button type="button" disabled={isBusy} aria-label="スキャン対象を削除: {root.path}" onclick={() => remove(root)}>削除</button>
        </li>
      {/each}
    </ul>
  {/if}

  <form onsubmit={add}>
    <input type="text" bind:value={pathInput} placeholder="~/orca/projects" aria-label="スキャン対象のパス" autocomplete="off" />
    <button type="submit" class="primary" disabled={isBusy}>追加</button>
    <button type="button" disabled={isBusy} onclick={rescan}>再スキャン</button>
  </form>

  {#if errorMessage}<p class="error" role="alert">{errorMessage}</p>{/if}
  {#if stores.projects.lastError}<p class="error" role="alert">{stores.projects.lastError.message}</p>{/if}
</section>
