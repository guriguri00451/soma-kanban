<script lang="ts">
  import { MAX_TASK_DESCRIPTION_LENGTH, MAX_TASK_TITLE_LENGTH } from '@soma-kanban/shared'
  import type { DraftItem } from './task-chat.svelte'

  interface Props {
    drafts: DraftItem[]
    isDisabled: boolean
  }

  let { drafts, isDisabled }: Props = $props()
</script>

<ul class="drafts" aria-label="タスクの下書き">
  {#each drafts as draft (draft.key)}
    <li class="card" class:off={!draft.isSelected}>
      <label class="pick">
        <input type="checkbox" bind:checked={draft.isSelected} disabled={isDisabled} />
        <span>作成する</span>
      </label>
      <input type="text" class="title" bind:value={draft.title} maxlength={MAX_TASK_TITLE_LENGTH} disabled={isDisabled} aria-label="下書きのタイトル" />
      <textarea class="body" bind:value={draft.description} rows="3" maxlength={MAX_TASK_DESCRIPTION_LENGTH} disabled={isDisabled} aria-label="下書きの説明"></textarea>
    </li>
  {/each}
</ul>

<style>
  .drafts {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .card {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
    padding: var(--space-3);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
  }

  .card.off {
    opacity: 0.6;
  }

  .pick {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--font-size-sm);
    color: var(--color-text);
  }

  .title,
  .body {
    width: 100%;
    min-width: 0;
    padding: var(--space-2);
    color: var(--color-text);
    background: var(--color-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-md);
    overflow-wrap: anywhere;
  }

  .body {
    resize: vertical;
  }

  input:focus-visible,
  textarea:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
