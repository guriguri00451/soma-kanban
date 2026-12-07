<script lang="ts">
  import type { Media } from '@soma-kanban/shared'
  import { onDestroy, onMount } from 'svelte'
  import MediaThumb from '../review/MediaThumb.svelte'
  import { createMediaUrlLoader } from '../review/media-url.svelte'
  import type { TaskBodyProps } from './body-props'
  import { finishRunFor } from './finish/finish-run.svelte'
  import FinishSection from './finish/FinishSection.svelte'
  import MediaDialog from './review/MediaDialog.svelte'
  import { reworkDraftFor } from './review/rework-draft.svelte'
  import ReworkPanel from './review/ReworkPanel.svelte'

  let { task, stores, api, ws }: TaskBodyProps = $props()

  // タスクごとに作り直される部品なので、初期値で足りる
  // svelte-ignore state_referenced_locally
  const loader = createMediaUrlLoader(api)
  onDestroy(() => loader.dispose())

  let isLoading = $state(true)
  // 送信中に別のタスクから戻ったときは完了処理を出し続け、その間に差し戻せないようにする
  // svelte-ignore state_referenced_locally
  let isFinishing = $state(finishRunFor(stores, task.id).isSubmitting)
  let openedId = $state<string | undefined>()

  const draft = $derived(reworkDraftFor(stores, task.id))
  const items = $derived(
    [...stores.media.forTask(task.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)),
  )
  const opened = $derived(items.find((item) => item.id === openedId))

  onMount(() => {
    void stores.media.load(task.id).finally(() => (isLoading = false))
  })

  const labelOf = (item: Media): string =>
    `${item.kind === 'image' ? '画像' : '動画'}・${new Date(item.createdAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
</script>

{#if isFinishing}
  <FinishSection {task} {stores} {api} {ws} onBack={() => (isFinishing = false)} />
{:else}
  <section class="task-section">
    <h3>成果物（クリックで拡大）</h3>
    {#if stores.media.lastError}
      <p class="task-error" role="alert">成果物を読み込めませんでした</p>
    {:else if !isLoading && items.length === 0}
      <p class="task-muted">画像も動画もありません。赤ペンの差し戻しはできないので、直す場合はターミナルから伝えてください。</p>
    {/if}
    <ul class="media">
      {#each items as item (item.id)}
        <li>
          <button type="button" class="item" data-media-id={item.id} onclick={() => (openedId = item.id)}>
            <MediaThumb media={item} {loader} />
            <span class="label">{labelOf(item)}</span>
          </button>
        </li>
      {/each}
    </ul>
  </section>

  <div class="actions">
    <button type="button" class="task-button primary" data-testid="review-approve" disabled={draft.isSending} onclick={() => (isFinishing = true)}>
      OK（完了処理へ）
    </button>
    <button type="button" class="task-button" data-testid="rework-toggle" aria-expanded={draft.isOpen} onclick={() => (draft.isOpen = !draft.isOpen)}>
      差し戻し
    </button>
  </div>

  {#if draft.isOpen}
    <ReworkPanel {task} {stores} {api} {ws} />
  {/if}
{/if}

{#if opened}
  <MediaDialog media={opened} {loader} {draft} onClose={() => (openedId = undefined)} />
{/if}

<style>
  .media {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--space-3);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .item {
    display: grid;
    gap: var(--space-1);
    width: 100%;
    padding: var(--space-1);
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
    font: inherit;
    text-align: left;
    cursor: pointer;
  }

  .item:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .label {
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }
</style>
