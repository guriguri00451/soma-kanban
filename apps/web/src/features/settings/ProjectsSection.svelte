<script lang="ts">
  import { DEFAULT_SHARED_FILES, FINISH_MODES, validateSharedFiles, type FinishMode, type Project } from '@soma-kanban/shared'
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

  const FINISH_MODE_OPTION_LABELS: Record<FinishMode, string> = { pr: 'PR を作る', merge: 'base にマージして push' }

  async function changeFinishMode(project: Project, select: HTMLSelectElement): Promise<void> {
    errorMessage = null
    await stores.projects.setFinishMode(project.id, select.value as FinishMode)
    errorMessage = stores.projects.lastError?.message ?? null
    // 保存に失敗したときに、選んだままの見た目を残さない
    select.value = stores.projects.items.find((item) => item.id === project.id)?.finishMode ?? 'pr'
  }

  let sharedFileInputs = $state<Record<string, string>>({})

  const sharedFilesOf = (project: Project): readonly string[] => project.sharedFiles ?? DEFAULT_SHARED_FILES

  async function saveSharedFiles(project: Project, sharedFiles: string[]): Promise<boolean> {
    // サーバと同じ検証を先にかけ、理由をその場で見せる
    const result = validateSharedFiles(sharedFiles)
    if (!result.ok) {
      errorMessage = result.reason
      return false
    }
    errorMessage = null
    await stores.projects.setSharedFiles(project.id, result.value)
    errorMessage = stores.projects.lastError?.message ?? null
    return errorMessage === null
  }

  async function addSharedFile(event: Event, project: Project): Promise<void> {
    event.preventDefault()
    const relativePath = (sharedFileInputs[project.id] ?? '').trim()
    if (relativePath === '') return
    if (await saveSharedFiles(project, [...sharedFilesOf(project), relativePath])) sharedFileInputs[project.id] = ''
  }

  function removeSharedFile(project: Project, relativePath: string): Promise<boolean> {
    return saveSharedFiles(project, sharedFilesOf(project).filter((entry) => entry !== relativePath))
  }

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
          <label class="finish-mode">
            完了処理
            <select value={project.finishMode ?? 'pr'} onchange={(event) => void changeFinishMode(project, event.currentTarget)}>
              {#each FINISH_MODES as mode (mode)}
                <option value={mode}>{FINISH_MODE_OPTION_LABELS[mode]}</option>
              {/each}
            </select>
          </label>
          <label class="active-toggle">
            <input
              type="checkbox"
              checked={project.isActive}
              onchange={(event) => void stores.projects.setActive(project.id, event.currentTarget.checked)}
            />
            Active
          </label>
          <div class="shared-files">
            <span>共有するファイル</span>
            <p class="hint">新しく作るタスクの worktree に、メインのチェックアウトのファイルへのリンクを作ります。worktree を消しても元のファイルは残ります</p>
            {#if sharedFilesOf(project).length === 0}
              <p class="empty">共有するファイルはありません。</p>
            {:else}
              <ul class="shared-file-list" aria-label="{project.name} の共有するファイル">
                {#each sharedFilesOf(project) as relativePath (relativePath)}
                  <li>
                    <code>{relativePath}</code>
                    <button type="button" aria-label="{relativePath} を共有から外す" onclick={() => void removeSharedFile(project, relativePath)}>削除</button>
                  </li>
                {/each}
              </ul>
            {/if}
            <form onsubmit={(event) => void addSharedFile(event, project)}>
              <input
                type="text"
                value={sharedFileInputs[project.id] ?? ''}
                oninput={(event) => (sharedFileInputs[project.id] = event.currentTarget.value)}
                placeholder=".env.local"
                aria-label="{project.name} に共有するファイルのパス"
                autocomplete="off"
              />
              <button type="submit">追加</button>
            </form>
          </div>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .shared-files {
    display: flex;
    flex-direction: column;
    flex-basis: 100%;
    gap: var(--space-2);
  }

  .finish-mode {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  select {
    min-height: 2rem;
    padding: var(--space-1) var(--space-2);
    color: var(--color-text);
    background: var(--color-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
  }

  select:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
