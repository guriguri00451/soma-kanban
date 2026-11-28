<script lang="ts">
  import type { ApiClient } from '../../../lib/api/client'
  import BlobImage from './BlobImage.svelte'

  interface Props {
    alt: string
    api?: ApiClient
    path?: string
    file?: Blob
    onClose: () => void
  }

  let { alt, api, path, file, onClose }: Props = $props()

  let closeButton: HTMLButtonElement | undefined = $state()

  $effect(() => closeButton?.focus())

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return
    // 親ダイアログの Esc（ダイアログごと閉じる）に渡さず、拡大表示だけ閉じる
    event.preventDefault()
    event.stopPropagation()
    onClose()
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="lightbox" role="dialog" aria-modal="true" aria-label="画像の拡大: {alt}" tabindex="-1" onkeydown={onKeydown}>
  <button type="button" class="backdrop" aria-label="拡大を閉じる" tabindex="-1" onclick={onClose}></button>
  <div class="frame">
    <BlobImage {alt} {api} {path} {file} />
  </div>
  <button type="button" class="close" bind:this={closeButton} onclick={onClose}>閉じる</button>
</div>

<style>
  .lightbox {
    position: fixed;
    inset: 0;
    display: grid;
    place-items: center;
    z-index: var(--z-modal);
  }

  .backdrop {
    position: absolute;
    inset: 0;
    padding: 0;
    border: 0;
    background: var(--color-overlay);
    cursor: zoom-out;
  }

  .frame {
    position: relative;
    width: calc(100vw - var(--space-5) * 2);
    height: calc(100vh - var(--space-6) * 3);
    background: var(--color-preview-bg);
    border-radius: var(--radius-md);
    overflow: hidden;
    pointer-events: none;
  }

  .close {
    position: absolute;
    bottom: var(--space-4);
    padding: var(--space-1) var(--space-4);
    min-height: 2rem;
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  .close:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
