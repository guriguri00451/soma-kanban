<script lang="ts">
  import type { Snippet } from 'svelte'
  import { APP_NAME, type Project } from '@soma-kanban/shared'

  interface Props {
    projects: Project[]
    selectedProjectId: string | null
    onSelectProject: (projectId: string | null) => void
    onNewTask: () => void
    onCleanupWorktrees: () => void
    onOpenSettings: () => void
    /** 通知ベルなど、ヘッダー右側に足す部品 */
    actions?: Snippet
  }

  let { projects, selectedProjectId, onSelectProject, onNewTask, onCleanupWorktrees, onOpenSettings, actions }: Props = $props()
</script>

<header class="bar">
  <h1>{APP_NAME}</h1>

  <label class="filter">
    <span>プロジェクト</span>
    <select
      value={selectedProjectId ?? ''}
      onchange={(event) => onSelectProject(event.currentTarget.value === '' ? null : event.currentTarget.value)}
    >
      <option value="">すべて</option>
      {#each projects as project (project.id)}
        <option value={project.id}>{project.name}</option>
      {/each}
    </select>
  </label>

  <div class="spacer"></div>

  {@render actions?.()}
  <button type="button" class="primary" onclick={onNewTask}>＋ 新規タスク</button>
  <button type="button" onclick={onCleanupWorktrees} title="Done のタスクの worktree を削除（ブランチは残る）">🧹 worktree 整理</button>
  <button type="button" onclick={onOpenSettings}>⚙ 設定</button>
</header>

<style>
  .bar {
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
    font-weight: var(--font-weight-bold);
  }

  .filter {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  .spacer {
    flex: 1;
  }

  select,
  button {
    padding: var(--space-1) var(--space-3);
    min-height: 2rem;
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  button:hover {
    background: var(--color-surface-hover);
  }

  button.primary {
    color: var(--color-accent-text);
    background: var(--color-accent);
    border-color: var(--color-accent);
  }

  button.primary:hover {
    filter: brightness(1.1);
  }

  select:focus-visible,
  button:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
