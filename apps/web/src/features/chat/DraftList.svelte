<script lang="ts">
  import { MAX_TASK_DESCRIPTION_LENGTH, MAX_TASK_TITLE_LENGTH } from '@soma-kanban/shared'
  import type { ChatDraft } from '../../lib/stores/ai.svelte'

  interface Props {
    drafts: ChatDraft[]
    /** このプロジェクトに今あるタスクの件名。読み直し後に同じ案を二重に作らせないため */
    existingTitles: ReadonlySet<string>
    isDisabled: boolean
    isCreating: boolean
    onCreate: (targets: ChatDraft[]) => void
  }

  let { drafts, existingTitles, isDisabled, isCreating, onCreate }: Props = $props()

  const isDone = (draft: ChatDraft) => draft.isCreated || existingTitles.has(draft.proposedTitle.trim())
  const targets = $derived(drafts.filter((draft) => draft.isSelected && !isDone(draft)))
  const hasRemaining = $derived(drafts.some((draft) => !isDone(draft)))
</script>

<ul class="drafts" aria-label="タスク案">
  {#each drafts as draft, index (index)}
    {@const done = isDone(draft)}
    <li class="card" data-testid="chat-draft">
      <label class="pick">
        <input
          type="checkbox"
          checked={draft.isSelected && !done}
          onchange={(event) => (draft.isSelected = event.currentTarget.checked)}
          disabled={isDisabled || done}
        />
        <span>{done ? '作成済み' : '作成する'}</span>
      </label>
      <input type="text" bind:value={draft.title} maxlength={MAX_TASK_TITLE_LENGTH} disabled={isDisabled || done} aria-label="タスク案の件名" />
      <textarea bind:value={draft.description} rows="3" maxlength={MAX_TASK_DESCRIPTION_LENGTH} disabled={isDisabled || done} aria-label="タスク案の説明"></textarea>
      {#if draft.childTitles.length > 0}
        <div class="children" data-testid="chat-draft-children">
          <p>子の案（子タスクは作成されません）</p>
          <ul>
            {#each draft.childTitles as title, childIndex (childIndex)}
              <li>{title}</li>
            {/each}
          </ul>
        </div>
      {/if}
    </li>
  {/each}
</ul>

{#if hasRemaining}
  <button type="button" class="create" onclick={() => onCreate(targets)} disabled={isDisabled || targets.length === 0} data-testid="chat-create">
    {isCreating ? '作成中…' : `選んだ ${targets.length} 件を作成`}
  </button>
{/if}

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

  .pick {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--font-size-sm);
  }

  input[type='text'],
  textarea {
    width: 100%;
    box-sizing: border-box;
    min-width: 0;
    padding: var(--space-2);
    color: var(--color-text);
    background: var(--color-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
  }

  textarea {
    resize: vertical;
  }

  .children {
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
    overflow-wrap: anywhere;
  }

  .children p,
  .children ul {
    margin: 0;
  }

  .children ul {
    padding-left: var(--space-5);
  }

  .create {
    align-self: flex-end;
    min-height: 2rem;
    padding: var(--space-1) var(--space-4);
    color: var(--color-accent-text);
    background: var(--color-accent);
    border: var(--border-width) solid var(--color-accent);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  .create:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  input:focus-visible,
  textarea:focus-visible,
  button:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
