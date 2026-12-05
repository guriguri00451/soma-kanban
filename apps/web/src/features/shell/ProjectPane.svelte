<script lang="ts">
  import ChatPlaceholder from './ChatPlaceholder.svelte'
  // 一覧と相談の差し込みは別々の作業なので、import を離してマージの衝突を避ける
  import { PROJECT_TABS, PROJECT_TAB_LABELS, type ProjectTab } from './nav'
  import type { TaskListSlotProps } from './pane-props'
  import TaskListPlaceholder from './TaskListPlaceholder.svelte'

  interface Props extends TaskListSlotProps {
    tab: ProjectTab
    onSelectTab: (tab: ProjectTab) => void
  }

  let { stores, api, ws, projectId, selectedTaskId, onSelectTask, tab, onSelectTab }: Props = $props()

  const projectName = $derived(
    projectId === null ? 'すべて' : (stores.projects.items.find((project) => project.id === projectId)?.name ?? projectId),
  )
</script>

<section class="pane" aria-label="プロジェクト">
  <header class="head">
    <h2>{projectName}</h2>
    <div role="tablist" class="tabs" aria-label="プロジェクトの表示">
      {#each PROJECT_TABS as entry (entry)}
        <button
          type="button"
          role="tab"
          id="project-tab-{entry}"
          class="tab"
          aria-selected={tab === entry}
          aria-controls="project-tabpanel"
          onclick={() => onSelectTab(entry)}
        >
          {PROJECT_TAB_LABELS[entry]}
        </button>
      {/each}
    </div>
  </header>

  <div class="body" role="tabpanel" id="project-tabpanel" aria-labelledby="project-tab-{tab}">
    {#if tab === 'tasks'}
      <TaskListPlaceholder {stores} {api} {ws} {projectId} {selectedTaskId} {onSelectTask} />
    {:else if projectId === null}
      <p class="guide" data-testid="chat-needs-project">相談 AI はプロジェクトごとです。左でプロジェクトを選んでください。</p>
    {:else}
      <!-- key: 入力中の文章などを別のプロジェクトへ持ち越さない -->
      {#key projectId}
        <ChatPlaceholder {stores} {api} {ws} {projectId} {onSelectTask} />
      {/key}
    {/if}
  </div>
</section>

<style>
  .pane {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--window-bg);
    border-radius: var(--radius-lg);
    box-shadow: var(--window-frame);
    overflow: hidden;
  }

  .head {
    padding: var(--space-3) var(--space-4) 0;
    border-bottom: var(--border-width) solid var(--color-border);
  }

  h2 {
    margin: 0 0 var(--space-2);
    font-size: var(--font-size-lg);
    overflow-wrap: anywhere;
  }

  .tabs {
    display: flex;
    gap: var(--space-1);
  }

  .tab {
    min-height: 2.25rem;
    padding: var(--space-1) var(--space-3);
    color: var(--color-text-muted);
    background: transparent;
    border: none;
    border-bottom: 3px solid transparent;
    font: inherit;
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  .tab:hover {
    background: var(--color-surface-hover);
  }

  .tab:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .tab[aria-selected='true'] {
    color: var(--color-text);
    font-weight: var(--font-weight-bold);
    border-bottom-color: var(--color-accent);
  }

  .body {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
    overflow: auto;
  }

  .guide {
    margin: 0;
    padding: var(--space-4);
    color: var(--color-text-muted);
  }
</style>
