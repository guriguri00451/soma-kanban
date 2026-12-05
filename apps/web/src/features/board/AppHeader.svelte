<script lang="ts">
  import type { Snippet } from 'svelte'
  import { APP_NAME, type Project } from '@soma-kanban/shared'
  import type { ViewMode } from '../battle/view-mode'
  import { projectColor } from './project-color'

  interface Props {
    projects: Project[]
    selectedProjectId: string | null
    onSelectProject: (projectId: string | null) => void
    onCleanupWorktrees: () => void
    onOpenSettings: () => void
    /** バトル画面では戦場のタブを画面側に持つので、ここのタブは隠す */
    viewMode?: ViewMode
    onToggleViewMode?: () => void
    /** 通知ベルなど、ヘッダー右側に足す部品 */
    actions?: Snippet
  }

  let { projects, selectedProjectId, onSelectProject, onCleanupWorktrees, onOpenSettings, viewMode = 'kanban', onToggleViewMode, actions }: Props = $props()
</script>

<header class="bar">
  <h1>{APP_NAME}</h1>

  <div class="spacer"></div>

  {@render actions?.()}
  {#if onToggleViewMode}
    <button type="button" onclick={onToggleViewMode} aria-pressed={viewMode === 'battle'} data-testid="view-mode-toggle">
      {viewMode === 'battle' ? '📋 カンバン' : '⚔ バトル'}
    </button>
  {/if}
  <button type="button" onclick={onCleanupWorktrees} title="Done のタスクの worktree を削除（ブランチは残る）">🧹 worktree 整理</button>
  <button type="button" onclick={onOpenSettings}>⚙ 設定</button>
</header>

{#if viewMode === 'kanban'}
<nav class="tabs" aria-label="プロジェクト">
  <div role="tablist" class="tablist">
    <button
      type="button"
      role="tab"
      class="tab"
      aria-selected={selectedProjectId === null}
      onclick={() => onSelectProject(null)}
    >
      すべて
    </button>
    {#each projects as project (project.id)}
      <button
        type="button"
        role="tab"
        class="tab colored"
        style:--tab-color={projectColor(project.id)}
        aria-selected={selectedProjectId === project.id}
        onclick={() => onSelectProject(project.id)}
      >
        <span class="dot" aria-hidden="true"></span>{project.name}
      </button>
    {/each}
  </div>
</nav>
{/if}

<style>
  .bar {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-4);
    background: var(--window-bg);
    border-bottom: var(--border-width) solid var(--color-border);
  }

  h1 {
    margin: 0;
    font-size: var(--font-size-lg);
    font-weight: var(--font-weight-bold);
  }

  .tabs {
    padding: 0 var(--space-4);
    background: var(--color-surface);
    border-bottom: var(--border-width) solid var(--color-border);
    overflow-x: auto;
  }

  .tablist {
    display: flex;
    gap: var(--space-1);
  }

  /* 選択中のタブだけ色を濃くして、どのプロジェクトを見ているかを一目で分かるようにする */
  .tab {
    --tab-color: var(--color-text-muted);
    display: flex;
    align-items: center;
    gap: var(--space-2);
    flex: none;
    min-height: 2.25rem;
    padding: var(--space-1) var(--space-3);
    color: var(--color-text-muted);
    background: transparent;
    border: none;
    border-bottom: 3px solid transparent;
    border-radius: var(--radius-sm) var(--radius-sm) 0 0;
    white-space: nowrap;
  }

  .tab:hover {
    background: var(--color-surface-hover);
  }

  .tab[aria-selected='true'] {
    color: var(--color-text);
    font-weight: var(--font-weight-bold);
    border-bottom-color: var(--tab-color);
    background: color-mix(in srgb, var(--tab-color) 12%, transparent);
  }

  .dot {
    width: 0.5rem;
    height: 0.5rem;
    border-radius: var(--radius-pill);
    background: var(--tab-color);
  }

  .spacer {
    flex: 1;
  }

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

  button:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
