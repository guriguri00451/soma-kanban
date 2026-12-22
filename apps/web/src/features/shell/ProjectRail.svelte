<script lang="ts">
  import type { Project } from '@soma-kanban/shared'
  import { projectColor } from '../board/project-color'

  interface Props {
    projects: Project[]
    selectedProjectId: string | null
    unreadCounts: ReadonlyMap<string, number>
    totalUnread: number
    onSelectProject: (projectId: string | null) => void
  }

  let { projects, selectedProjectId, unreadCounts, totalUnread, onSelectProject }: Props = $props()
</script>

<nav class="rail" aria-label="プロジェクト一覧">
  {@render item(null, 'すべて', totalUnread)}
  {#each projects as project (project.id)}
    {@render item(project.id, project.name, unreadCounts.get(project.id) ?? 0)}
  {/each}
</nav>

{#snippet item(projectId: string | null, name: string, unread: number)}
  <button
    type="button"
    class="item"
    data-testid="project-{projectId ?? 'all'}"
    style:--item-color={projectId === null ? undefined : projectColor(projectId)}
    aria-current={selectedProjectId === projectId ? 'page' : undefined}
    title={name}
    onclick={() => onSelectProject(projectId)}
  >
    <span class="dot" aria-hidden="true"></span>
    <span class="name">{name}</span>
    {#if unread > 0}<span class="unread" aria-label="未読 {unread} 件">{unread}</span>{/if}
  </button>
{/snippet}

<style>
  .rail {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    min-width: 0;
    min-height: 0;
    overflow-y: auto;
  }

  .item {
    --item-color: var(--color-text-muted);
    display: flex;
    flex: none;
    align-items: center;
    gap: var(--space-2);
    min-height: 2.25rem;
    padding: var(--space-1) var(--space-2);
    color: var(--color-text-muted);
    background: transparent;
    border: none;
    border-left: 3px solid transparent;
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
    text-align: left;
    cursor: pointer;
  }

  .item:hover {
    background: var(--color-surface-hover);
  }

  .item:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: calc(var(--focus-ring-width) * -1);
  }

  .item[aria-current='page'] {
    color: var(--color-text);
    font-weight: var(--font-weight-bold);
    background: color-mix(in srgb, var(--item-color) 12%, transparent);
    border-left-color: var(--item-color);
  }

  .dot {
    flex: none;
    width: 0.5rem;
    height: 0.5rem;
    border-radius: var(--radius-pill);
    background: var(--item-color);
  }

  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .unread {
    flex: none;
    padding: 0 var(--space-2);
    color: var(--color-accent-text);
    background: var(--color-unread);
    border-radius: var(--radius-pill);
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-bold);
  }
</style>
