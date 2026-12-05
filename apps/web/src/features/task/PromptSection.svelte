<script lang="ts">
  import { API_PATHS, type TaskAttachment } from '@soma-kanban/shared'
  import { onMount } from 'svelte'
  import BlobImage from '../board/attachments/BlobImage.svelte'
  import ImageLightbox from '../board/attachments/ImageLightbox.svelte'
  import type { TaskBodyProps } from './body-props'

  let { task, stores, api }: TaskBodyProps = $props()

  let zoomed = $state<TaskAttachment | undefined>()
  const attachments = $derived(stores.attachments.forTask(task.id))

  onMount(() => {
    void stores.attachments.load(task.id)
  })

  const pathOf = (attachment: TaskAttachment) =>
    API_PATHS.taskAttachment(encodeURIComponent(attachment.taskId), encodeURIComponent(attachment.id))
</script>

<section class="task-section" data-testid="task-prompt">
  <h3>初期プロンプト</h3>
  {#if task.description}
    <p class="prompt">{task.description}</p>
  {:else}
    <p class="task-muted">まだ書かれていません。「編集」から書けます。</p>
  {/if}

  {#if attachments.length > 0}
    <ul class="thumbs" aria-label="添付画像">
      {#each attachments as attachment (attachment.id)}
        <li>
          <button type="button" class="thumb" aria-label="拡大: {attachment.fileName}" onclick={() => (zoomed = attachment)}>
            <BlobImage {api} path={pathOf(attachment)} alt={attachment.fileName} />
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

{#if zoomed}
  <ImageLightbox {api} path={pathOf(zoomed)} alt={zoomed.fileName} onClose={() => (zoomed = undefined)} />
{/if}

<style>
  .prompt {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .thumbs {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    margin: var(--space-3) 0 0;
    padding: 0;
    list-style: none;
  }

  .thumb {
    width: var(--card-thumb-height);
    height: var(--card-thumb-height);
    padding: 0;
    overflow: hidden;
    background: var(--color-preview-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    cursor: zoom-in;
  }

  .thumb:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
