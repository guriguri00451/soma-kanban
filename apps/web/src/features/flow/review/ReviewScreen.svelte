<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import type { Annotation, Media } from '@soma-kanban/shared'
  import type { ApiClient } from '../../../lib/api/client'
  import type { Stores } from '../../../lib/stores'
  import Annotator from '../../review/Annotator.svelte'
  import MediaThumb from '../../review/MediaThumb.svelte'
  import MediaViewer from '../../review/MediaViewer.svelte'
  import { createMediaUrlLoader } from '../../review/media-url.svelte'
  import type { AnnotationTarget } from '../../review/types'

  interface Props {
    taskId: string
    stores: Stores
    api: ApiClient
    /** 「OK」。Done 段階へ進む */
    onApprove: () => void
    /** 差し戻しの送信が成功したあと。Run 段階へ戻る */
    onReject: (annotation: Annotation) => void
  }

  let { taskId, stores, api, onApprove, onReject }: Props = $props()

  // api は画面の存続中ずっと同じものなので、初期値で足りる
  // svelte-ignore state_referenced_locally
  const loader = createMediaUrlLoader(api)
  onDestroy(() => loader.dispose())

  let isLoading = $state(true)
  let selectedId = $state<string | undefined>()
  let annotating = $state<AnnotationTarget | undefined>()

  // 新しい順。WS で増えたものは先頭に入る
  const items = $derived(
    [...stores.media.forTask(taskId)].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)),
  )
  const selected = $derived(items.find((item) => item.id === selectedId))
  const lastError = $derived(stores.media.lastError)

  onMount(() => {
    void stores.media.load(taskId).finally(() => (isLoading = false))
  })

  // 最初の 1 件だけ自動で選ぶ。新着が増えても、見ているものは動かさない
  $effect(() => {
    if (selectedId === undefined && items[0]) selectedId = items[0].id
  })

  const kindLabel = (item: Media): string => (item.kind === 'image' ? '画像' : '動画')
  const formatTime = (iso: string): string =>
    new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
</script>

<section class="screen" aria-label="レビュー">
  <header class="bar">
    <h2>レビュー</h2>
    <span class="count">{items.length} 件</span>
    <button type="button" class="approve" data-testid="review-approve" disabled={!!annotating} onclick={onApprove}>OK</button>
  </header>
  <p class="guide">
    問題なければ「OK」で完了へ。直してほしい点があれば、画像（動画はフレーム）に赤ペンで書き込んで差し戻します
  </p>

  {#if lastError}
    <p class="banner" role="alert">メディア一覧を読み込めませんでした: {lastError.message}</p>
  {/if}

  {#if !isLoading && items.length === 0}
    <div class="empty">
      <p>まだ画像も動画もありません。エージェントの作業が終わると、自動で撮影されます</p>
      <button type="button" data-testid="review-approve-empty" onclick={onApprove}>確認なしで OK にする</button>
    </div>
  {:else}
    <div class="stage">
      <div class="main">
        {#if annotating}
          <Annotator target={annotating} {api} onSent={onReject} onClose={() => (annotating = undefined)} />
        {:else if selected}
          {#key selected.id}
            <MediaViewer media={selected} {loader} onAnnotate={(target) => (annotating = target)} />
          {/key}
        {/if}
      </div>
      {#if items.length > 1 && !annotating}
        <ul class="strip" aria-label="撮影一覧">
          {#each items as item (item.id)}
            <li>
              <button
                type="button"
                class="item"
                data-media-id={item.id}
                aria-pressed={item.id === selectedId}
                aria-label="{kindLabel(item)}・{formatTime(item.createdAt)}"
                disabled={!!annotating}
                onclick={() => (selectedId = item.id)}
              >
                <MediaThumb media={item} {loader} />
                <span class="meta">{kindLabel(item)}・{formatTime(item.createdAt)}</span>
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  {/if}
</section>

<style>
  .screen {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: var(--space-2);
    min-height: 0;
    min-width: 0;
    box-sizing: border-box;
    padding: var(--space-4);
  }
  .bar {
    display: flex;
    align-items: baseline;
    gap: var(--space-3);
  }
  h2 {
    margin: 0;
    font-size: var(--font-size-lg);
  }
  .count,
  .guide {
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }
  .guide {
    margin: 0;
  }
  .approve {
    margin-left: auto;
    align-self: center;
    padding-inline: var(--space-5);
    background: var(--color-accent);
    border-color: var(--color-accent);
    color: var(--color-accent-text);
    font-weight: var(--font-weight-bold);
  }
  .approve:hover:not(:disabled) {
    background: var(--color-accent);
    filter: brightness(1.1);
  }
  /* 大きく見せるのが目的なので、ビューアに残りの高さを全部渡し、一覧は下の細い帯にする */
  .stage {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: var(--space-3);
    min-height: 0;
  }
  .main {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }
  .main > :global(*) {
    flex: 1;
    min-height: 0;
  }
  .strip {
    display: flex;
    flex: none;
    gap: var(--space-2);
    margin: 0;
    padding: 0 0 var(--space-1);
    list-style: none;
    overflow-x: auto;
  }
  .item {
    display: grid;
    gap: var(--space-1);
    width: var(--review-gallery-width);
    max-width: 40vw;
    padding: var(--space-1);
    text-align: left;
    border-radius: var(--radius-md);
  }
  .meta {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }
  .empty {
    display: grid;
    flex: 1;
    place-content: center;
    justify-items: center;
    gap: var(--space-3);
    color: var(--color-text-muted);
    text-align: center;
  }
  .banner {
    margin: 0;
    padding: var(--space-2) var(--space-3);
    background: var(--color-danger-bg);
    color: var(--color-danger);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
  }
  button {
    font: inherit;
    font-size: var(--font-size-sm);
    padding: var(--space-1) var(--space-3);
    background: var(--color-surface);
    color: var(--color-text);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    cursor: pointer;
  }
  button:hover:not(:disabled) {
    background: var(--color-surface-hover);
  }
  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  button[aria-pressed='true'] {
    background: var(--color-accent-bg);
    border-color: var(--color-accent);
    color: var(--color-accent);
  }
  button:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
