<script lang="ts">
  import type { ApiClient } from '../../../lib/api/client'
  import BlobImage from './BlobImage.svelte'

  interface Props {
    alt: string
    api?: ApiClient
    path?: string
    file?: Blob
    /** 渡したときだけ「赤ペンで編集」を出す（送信中など、編集できない画像では渡さない） */
    onEdit?: () => void
    onClose: () => void
  }

  let { alt, api, path, file, onEdit, onClose }: Props = $props()

  let closeButton: HTMLButtonElement | undefined = $state()

  $effect(() => closeButton?.focus())

  // Svelte の onkeydown は上位でまとめて受ける（委譲）ので、親ダイアログの素のリスナーより後に動いてしまう。
  // 親の Esc（ダイアログごと閉じる）より先に止めるため、素のリスナーで付ける
  function handleEscape(node: HTMLElement) {
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    node.addEventListener('keydown', onKeydown)
    return { destroy: () => node.removeEventListener('keydown', onKeydown) }
  }
</script>

<div class="lightbox" role="dialog" aria-modal="true" aria-label="画像の拡大: {alt}" tabindex="-1" use:handleEscape>
  <button type="button" class="backdrop" aria-label="拡大を閉じる" tabindex="-1" onclick={onClose}></button>
  <div class="frame">
    <BlobImage {alt} {api} {path} {file} />
  </div>
  <div class="actions">
    {#if onEdit}<button type="button" class="action" onclick={onEdit}>赤ペンで編集</button>{/if}
    <button type="button" class="action" bind:this={closeButton} onclick={onClose}>閉じる</button>
  </div>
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

  .actions {
    position: absolute;
    bottom: var(--space-4);
    display: flex;
    gap: var(--space-2);
  }

  .action {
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

  .action:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
