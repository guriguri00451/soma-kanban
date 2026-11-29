<script lang="ts">
  import { DEFAULT_GITHUB_SETTINGS, MAX_GITHUB_LABELS, type ProjectGithubSettings } from '@soma-kanban/shared'
  import type { ApiClient } from '../../lib/api/client'
  import type { Stores } from '../../lib/stores'

  interface Props {
    api: ApiClient
    stores: Stores
  }

  let { api, stores }: Props = $props()

  let selectedId = $state<string | undefined>(undefined)
  let isIssueEnabled = $state(false)
  let isPrEnabled = $state(false)
  let baseBranch = $state('')
  let labelsText = $state('')
  let isLoading = $state(false)
  let isSaving = $state(false)
  let message = $state<{ kind: 'saved' | 'error'; text: string } | null>(null)

  const projectId = $derived(selectedId ?? stores.projects.items[0]?.id)

  const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

  function apply(settings: ProjectGithubSettings): void {
    isIssueEnabled = settings.isIssueEnabled
    isPrEnabled = settings.isPrEnabled
    baseBranch = settings.baseBranch ?? ''
    labelsText = settings.labels.join(', ')
  }

  // プロジェクトを切り替えるたびに、そのプロジェクトの設定を読み直す
  $effect(() => {
    const id = projectId
    if (id === undefined) return
    isLoading = true
    message = null
    api.getGithubSettings(id).then(
      (settings) => { if (id === projectId) apply(settings) },
      (error: unknown) => {
        apply(DEFAULT_GITHUB_SETTINGS)
        message = { kind: 'error', text: `読み込めませんでした: ${messageOf(error)}` }
      },
    ).finally(() => { isLoading = false })
  })

  async function save(event: Event): Promise<void> {
    event.preventDefault()
    if (projectId === undefined || isSaving) return
    const labels = labelsText.split(',').map((label) => label.trim()).filter((label) => label !== '')
    if (labels.length > MAX_GITHUB_LABELS) {
      message = { kind: 'error', text: `ラベルは ${MAX_GITHUB_LABELS} 個までです` }
      return
    }
    isSaving = true
    message = null
    try {
      const saved = await api.updateGithubSettings(projectId, {
        isIssueEnabled, isPrEnabled, labels, ...(baseBranch.trim() !== '' && { baseBranch: baseBranch.trim() }),
      })
      apply(saved)
      message = { kind: 'saved', text: '保存しました' }
    } catch (error) {
      message = { kind: 'error', text: `保存できませんでした: ${messageOf(error)}` }
    } finally {
      isSaving = false
    }
  }
</script>

<section aria-labelledby="github-heading" data-testid="github-section">
  <h3 id="github-heading">GitHub 連携</h3>
  <p class="hint">プロジェクトごとの設定です。ON にしたプロジェクトだけ、ローカルの <code>gh</code> のログインを使って GitHub と通信します（既定はすべて OFF）。</p>

  {#if stores.projects.items.length === 0}
    <p class="empty">プロジェクトがありません。</p>
  {:else}
    <form onsubmit={save}>
      <label class="field">
        プロジェクト
        <select value={projectId} onchange={(event) => (selectedId = event.currentTarget.value)} disabled={isSaving}>
          {#each stores.projects.items as project (project.id)}
            <option value={project.id}>{project.name}</option>
          {/each}
        </select>
      </label>

      <label class="check"><input type="checkbox" bind:checked={isIssueEnabled} disabled={isLoading || isSaving} /> Issue 連携（タスク作成時に Issue を作る／Issue の URL からタスクを作る）</label>
      <label class="check"><input type="checkbox" bind:checked={isPrEnabled} disabled={isLoading || isSaving} /> PR 連携（Done にしたとき push して PR を作る。親タスクのみ）</label>

      <label class="field">
        base ブランチ
        <input type="text" bind:value={baseBranch} placeholder="空ならリポジトリの既定ブランチ" autocomplete="off" disabled={isLoading || isSaving} />
      </label>
      <label class="field">
        ラベル（カンマ区切り）
        <input type="text" bind:value={labelsText} placeholder="例: kanban, auto" autocomplete="off" disabled={isLoading || isSaving} />
      </label>

      <div class="actions">
        <button type="submit" class="primary" disabled={isLoading || isSaving}>保存</button>
        <span class="status" role="status" class:error={message?.kind === 'error'}>{message?.text ?? ''}</span>
      </div>
    </form>
  {/if}
</section>

<style>
  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    font-size: var(--font-size-sm);
  }

  .check {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--font-size-sm);
  }

  input[type='text'],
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

  input:focus-visible,
  select:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .actions {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }

  .status {
    font-size: var(--font-size-sm);
    color: var(--color-success);
  }

  .status.error {
    color: var(--color-danger);
  }
</style>
