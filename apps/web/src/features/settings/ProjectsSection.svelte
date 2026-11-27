<script lang="ts">
  import type { ApiClient } from '../../lib/api/client'
  import type { Stores } from '../../lib/stores'

  interface Props {
    api: ApiClient
    stores: Stores
  }

  let { api, stores }: Props = $props()

  let pathInput = $state('')
  let isBusy = $state(false)
  let errorMessage = $state<string | null>(null)

  async function add(event: Event): Promise<void> {
    event.preventDefault()
    if (isBusy) return
    const path = pathInput.trim()
    if (path === '') {
      errorMessage = 'パスを入力してください'
      return
    }
    isBusy = true
    errorMessage = null
    try {
      await api.createProject({ path })
      pathInput = ''
      await stores.projects.load()
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error)
    } finally {
      isBusy = false
    }
  }
</script>

<section aria-labelledby="projects-heading">
  <h3 id="projects-heading">プロジェクト</h3>

  <form onsubmit={add}>
    <input type="text" bind:value={pathInput} placeholder="/path/to/project" aria-label="プロジェクトのパス" autocomplete="off" />
    <button type="submit" class="primary" disabled={isBusy}>手動で追加</button>
  </form>
  {#if errorMessage}<p class="error" role="alert">{errorMessage}</p>{/if}

  {#if stores.projects.items.length === 0}
    <p class="empty">プロジェクトはまだありません。</p>
  {:else}
    <ul aria-label="登録済みプロジェクト">
      {#each stores.projects.items as project (project.id)}
        <li>
          <span class="name">{project.name}</span>
          <span class="badge source-{project.source}">{project.source === 'scan' ? '自動検出' : '手動'}</span>
          <code>{project.path}</code>
          <label class="active-toggle">
            <input
              type="checkbox"
              checked={project.isActive}
              onchange={(event) => void stores.projects.setActive(project.id, event.currentTarget.checked)}
            />
            Active
          </label>
        </li>
      {/each}
    </ul>
  {/if}
</section>
