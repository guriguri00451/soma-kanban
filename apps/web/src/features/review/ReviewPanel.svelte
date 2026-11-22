<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import type { Annotation, Media, MediaKind } from '@soma-kanban/shared'
  import type { ApiClient } from '../../lib/api/client'
  import type { Stores } from '../../lib/stores'
  import Annotator from './Annotator.svelte'
  import MediaThumb from './MediaThumb.svelte'
  import MediaViewer from './MediaViewer.svelte'
  import { createMediaUrlLoader } from './media-url.svelte'
  import type { AnnotationTarget } from './types'
  import { syncVideos } from './video'

  interface Props {
    taskId: string
    stores: Stores
    api: ApiClient
    onClose: () => void
    onSent?: (annotation: Annotation) => void
  }

  let { taskId, stores, api, onClose, onSent }: Props = $props()

  type Filter = 'all' | MediaKind
  const FILTERS: ReadonlyArray<{ id: Filter; label: string }> = [
    { id: 'all', label: 'すべて' },
    { id: 'image', label: '画像' },
    { id: 'video', label: '動画' },
  ]
  const SOURCE_LABELS = { capture: '自動撮影', agent: 'エージェント' } as const

  // api はパネルの存続中ずっと同じものなので、初期値で足りる
  // svelte-ignore state_referenced_locally
  const loader = createMediaUrlLoader(api)
  onDestroy(() => loader.dispose())

  let isLoading = $state(true)
  let filter = $state<Filter>('all')
  let selectedId = $state<string | undefined>()
  let isComparing = $state(false)
  // 比較中の [左, 右]
  let pair = $state<string[]>([])
  let isSynced = $state(true)
  let leftVideo = $state<HTMLVideoElement | undefined>()
  let rightVideo = $state<HTMLVideoElement | undefined>()
  let annotating = $state<AnnotationTarget | undefined>()

  // 新しい順。WS で増えたものは createdAt が新しいので先頭に入る
  const items = $derived(
    [...stores.media.forTask(taskId)].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)),
  )
  const visibleItems = $derived(filter === 'all' ? items : items.filter((item) => item.kind === filter))
  const selected = $derived(items.find((item) => item.id === selectedId))
  const pairItems = $derived(pair.map((id) => items.find((item) => item.id === id)).filter((item): item is Media => !!item))
  const canCompare = $derived(items.length >= 2)
  const lastError = $derived(stores.media.lastError)

  onMount(() => {
    void stores.media.load(taskId).finally(() => (isLoading = false))
  })

  // 最初に出た 1 件を選ぶ。以後は選択を動かさない（新着が先頭に増えても、見ているものは変わらない）
  $effect(() => {
    if (selectedId === undefined && items[0]) selectedId = items[0].id
  })

  $effect(() => {
    if (isComparing && isSynced && leftVideo && rightVideo) return syncVideos(leftVideo, rightVideo)
  })

  function pick(item: Media): void {
    if (annotating) return
    if (!isComparing) {
      selectedId = item.id
      return
    }
    if (pair.includes(item.id)) return
    pair = [pair[1] ?? item.id, item.id]
  }

  function toggleCompare(): void {
    if (isComparing) {
      isComparing = false
      return
    }
    const first = selected ?? items[0]
    const second = items.find((item) => item.id !== first?.id)
    if (!first || !second) return
    pair = [first.id, second.id]
    isComparing = true
  }

  function backToSingle(item: Media): void {
    selectedId = item.id
    isComparing = false
  }

  function handleSent(annotation: Annotation): void {
    onSent?.(annotation)
  }

  const formatTime = (iso: string): string =>
    new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  const kindLabel = (item: Media): string => (item.kind === 'image' ? '画像' : '動画')
  const bothAreVideos = $derived(pairItems.length === 2 && pairItems.every((item) => item.kind === 'video'))
</script>

<section class="panel" aria-label="レビュー">
  <header class="bar">
    <h2>レビュー</h2>
    <span class="count">{items.length} 件</span>
    <button type="button" class="close" onclick={onClose}>閉じる</button>
  </header>

  {#if lastError}
    <p class="banner" role="alert">メディア一覧を読み込めませんでした: {lastError.message}</p>
  {/if}

  {#if !isLoading && items.length === 0}
    <div class="empty">
      <p>まだ画像も動画もありません。エージェントの作業が終わると、自動で撮影されます</p>
    </div>
  {:else}
    <div class="body">
      <aside class="gallery" aria-label="ギャラリー">
        <div class="gallery-controls">
          <div class="segmented" role="group" aria-label="絞り込み">
            {#each FILTERS as option (option.id)}
              <button type="button" aria-pressed={filter === option.id} onclick={() => (filter = option.id)}>{option.label}</button>
            {/each}
          </div>
          <button type="button" class="compare" aria-pressed={isComparing} disabled={!canCompare || !!annotating} onclick={toggleCompare}>
            並べて比較
          </button>
        </div>
        {#if isComparing}<p class="gallery-hint">比較したい 2 つを選んでください（左・右）</p>{/if}
        {#if visibleItems.length === 0}
          <p class="gallery-hint">該当するものがありません</p>
        {/if}
        <ul class="items">
          {#each visibleItems as item (item.id)}
            {@const slot = pair.indexOf(item.id)}
            <li>
              <button
                type="button"
                class="item"
                data-media-id={item.id}
                aria-pressed={isComparing ? slot >= 0 : item.id === selectedId}
                aria-label="{kindLabel(item)}・{SOURCE_LABELS[item.source]}・{formatTime(item.createdAt)}"
                disabled={!!annotating}
                onclick={() => pick(item)}
              >
                <MediaThumb media={item} {loader} />
                <span class="meta">
                  <span class="kind">{kindLabel(item)}</span>
                  <span class="source">{SOURCE_LABELS[item.source]}</span>
                  <time datetime={item.createdAt}>{formatTime(item.createdAt)}</time>
                  {#if isComparing && slot >= 0}<span class="slot">{slot === 0 ? '左' : '右'}</span>{/if}
                </span>
              </button>
            </li>
          {/each}
        </ul>
      </aside>

      <div class="main">
        {#if annotating}
          <Annotator target={annotating} {api} onSent={handleSent} onClose={() => (annotating = undefined)} />
        {:else if isComparing && pairItems.length === 2}
          <div class="compare-bar">
            <span class="hint">比較中は書き込めません。書き込むには、片方を選んで戻ってください</span>
            {#if bothAreVideos}
              <label class="sync"><input type="checkbox" bind:checked={isSynced} /> 同期して再生</label>
            {/if}
          </div>
          <div class="compare-grid">
            {#each pairItems as item, index (index)}
              <div class="compare-cell" data-side={index === 0 ? 'left' : 'right'}>
                <div class="cell-head">
                  <span>{index === 0 ? '左' : '右'}: {SOURCE_LABELS[item.source]}・{formatTime(item.createdAt)}</span>
                  <button type="button" onclick={() => backToSingle(item)}>これを選んで書き込む</button>
                </div>
                {#if index === 0}
                  <MediaViewer media={item} {loader} canAnnotate={false} bind:videoElement={leftVideo} />
                {:else}
                  <MediaViewer media={item} {loader} canAnnotate={false} bind:videoElement={rightVideo} />
                {/if}
              </div>
            {/each}
          </div>
        {:else if selected}
          {#key selected.id}
            <MediaViewer media={selected} {loader} onAnnotate={(target) => (annotating = target)} />
          {/key}
        {/if}
      </div>
    </div>
  {/if}
</section>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    height: 100%;
    min-height: 0;
    box-sizing: border-box;
    padding: var(--space-4);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-lg);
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
  .count {
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }
  .close {
    margin-left: auto;
  }
  .body {
    flex: 1;
    min-height: 0;
    display: grid;
    grid-template-columns: var(--review-gallery-width) minmax(0, 1fr);
    gap: var(--space-4);
  }
  .gallery {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-height: 0;
  }
  .gallery-controls {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }
  .gallery-hint {
    margin: 0;
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }
  .items {
    list-style: none;
    margin: 0;
    padding: 0;
    overflow-y: auto;
    display: grid;
    gap: var(--space-2);
    align-content: start;
    min-height: 0;
  }
  .item {
    display: grid;
    gap: var(--space-1);
    width: 100%;
    padding: var(--space-1);
    text-align: left;
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-2);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }
  .kind {
    font-weight: var(--font-weight-medium);
    color: var(--color-text);
  }
  .slot {
    margin-left: auto;
    padding: 0 var(--space-2);
    border-radius: var(--radius-pill);
    background: var(--color-accent);
    color: var(--color-accent-text);
  }
  .main {
    min-width: 0;
    min-height: 0;
  }
  .compare-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    margin-bottom: var(--space-2);
  }
  .hint {
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }
  .sync {
    font-size: var(--font-size-sm);
    display: inline-flex;
    gap: var(--space-1);
    align-items: center;
  }
  .compare-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--space-3);
    height: calc(100% - var(--space-6));
    min-height: 0;
  }
  .compare-cell {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
    min-height: 0;
  }
  .cell-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }
  .empty {
    flex: 1;
    display: grid;
    place-items: center;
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
  .segmented {
    display: inline-flex;
  }
  .segmented button:first-child {
    border-radius: var(--radius-sm) 0 0 var(--radius-sm);
  }
  .segmented button:last-child {
    border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  }
  .segmented button + button {
    margin-left: calc(var(--border-width) * -1);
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
  .item {
    border-radius: var(--radius-md);
  }
</style>
