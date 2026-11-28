<script lang="ts">
  import type { ApiClient } from '../../../lib/api/client'
  import Annotator from '../../review/Annotator.svelte'
  import type { AnnotationTarget } from '../../review/types'

  interface Props {
    api?: ApiClient
    path?: string
    file?: Blob
    /** 編集後の PNG を別の添付として保存する。失敗は throw（Annotator が理由を出し、書き込みは残る） */
    onSave: (png: Blob) => Promise<void>
    /** あるあいだは保存を止めて、この理由を見せる（枚数上限など） */
    blockedReason?: string
    onClose: () => void
  }

  let { api, path, file, onSave, blockedReason, onClose }: Props = $props()

  let target = $state<AnnotationTarget | undefined>()
  let loadError = $state<string | undefined>()
  let root: HTMLDivElement | undefined = $state()

  $effect(() => {
    let isCancelled = false
    const blobPromise = file ? Promise.resolve(file) : api && path ? api.getBlob(path) : Promise.reject(new Error('画像の取得元がありません'))
    blobPromise
      .then(async (blob) => {
        const bitmap = await createImageBitmap(blob)
        // Annotator は等倍の静止画を canvas で受ける契約なので、bitmap を canvas に落とす
        const source = document.createElement('canvas')
        source.width = bitmap.width
        source.height = bitmap.height
        source.getContext('2d')?.drawImage(bitmap, 0, 0)
        const { width, height } = bitmap
        bitmap.close?.()
        if (!isCancelled) target = { mediaId: '', source, width, height }
      })
      .catch((error: unknown) => {
        if (!isCancelled) loadError = `画像を読み込めませんでした: ${error instanceof Error ? error.message : String(error)}`
      })
    return () => {
      isCancelled = true
    }
  })

  $effect(() => root?.focus())

  // ImageLightbox と同じ理由で素のリスナーにする（親ダイアログの Esc より先に止める）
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

<div class="editor" role="dialog" aria-modal="true" aria-label="添付画像を赤ペンで編集" tabindex="-1" bind:this={root} use:handleEscape>
  {#if target}
    <Annotator
      {target}
      {onClose}
      saver={{ label: '編集後の画像を追加', blockedReason, save: onSave }}
    />
  {:else if loadError}
    <div class="failure" role="alert">
      <p>{loadError}</p>
      <button type="button" onclick={onClose}>閉じる</button>
    </div>
  {:else}
    <p class="loading" role="status">読み込み中…</p>
  {/if}
</div>

<style>
  .editor {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: flex;
    flex-direction: column;
    padding: var(--space-3);
    background: var(--color-surface);
    outline: none;
  }

  .loading {
    margin: auto;
    color: var(--color-text-muted);
  }

  .failure {
    margin: auto;
    display: grid;
    gap: var(--space-2);
    justify-items: center;
    padding: var(--space-3);
    color: var(--color-danger);
    background: var(--color-danger-bg);
    border-radius: var(--radius-sm);
  }

  .failure button {
    font: inherit;
    font-size: var(--font-size-sm);
    padding: var(--space-1) var(--space-3);
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    cursor: pointer;
  }
</style>
