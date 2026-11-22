<script lang="ts">
  import type { Media } from '@soma-kanban/shared'
  import { useMediaUrl, type MediaUrlLoader } from './media-url.svelte'

  interface Props {
    media: Media
    loader: MediaUrlLoader
  }

  let { media, loader }: Props = $props()

  let element = $state<HTMLElement | undefined>()
  // 画面に見えている間だけ取得して掴む。大量のメディアがあっても LRU が溢れないようにするため。
  // IntersectionObserver が無い環境（テスト）では、常に見えている扱い
  let isVisible = $state(typeof IntersectionObserver === 'undefined')

  $effect(() => {
    const target = element
    if (!target || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((records) => {
      for (const record of records) isVisible = record.isIntersecting
    })
    observer.observe(target)
    return () => observer.disconnect()
  })

  // loader はパネルの存続中ずっと同じものなので、初期値で足りる
  // svelte-ignore state_referenced_locally
  const view = useMediaUrl(loader, () => (media.kind === 'image' && isVisible ? media.id : undefined))
</script>

<span class="thumb" bind:this={element}>
  {#if media.kind === 'video'}
    <svg viewBox="0 0 24 24" class="icon" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor" /></svg>
  {:else if view.status === 'ready' && view.url}
    <img src={view.url} alt="" />
  {:else if view.status === 'error'}
    <span class="fallback">読込失敗</span>
  {:else}
    <span class="skeleton" aria-hidden="true"></span>
  {/if}
</span>

<style>
  .thumb {
    display: grid;
    place-items: center;
    width: 100%;
    height: var(--review-thumb-height);
    overflow: hidden;
    background: var(--color-surface-sunken);
    border-radius: var(--radius-sm);
    color: var(--color-text-muted);
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .icon {
    width: 2rem;
    height: 2rem;
  }
  .skeleton {
    width: 100%;
    height: 100%;
    background: var(--color-surface-hover);
  }
  .fallback {
    font-size: var(--font-size-xs);
  }
</style>
