<script lang="ts">
  import type { ApiClient } from '../../../lib/api/client'

  interface Props {
    alt: string
    /** `<img>` は Authorization を付けられないので、保存済みの画像は API 経由で取得して blob URL にする */
    api?: ApiClient
    path?: string
    /** まだ送っていないローカルのファイル */
    file?: Blob
  }

  let { alt, api, path, file }: Props = $props()

  let src = $state<string | undefined>()
  let hasFailed = $state(false)

  $effect(() => {
    let objectUrl: string | undefined
    let isCancelled = false
    src = undefined
    hasFailed = false
    const blobPromise = file ? Promise.resolve(file) : api && path ? api.getBlob(path) : Promise.reject(new Error('画像の取得元がありません'))
    blobPromise.then(
      (blob) => {
        if (isCancelled) return
        objectUrl = URL.createObjectURL(blob)
        src = objectUrl
      },
      () => {
        if (!isCancelled) hasFailed = true
      },
    )
    // 要素が消える・取得元が変わるたびに解放しないと、画像ぶんのメモリが残り続ける
    return () => {
      isCancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  })
</script>

{#if src}
  <img {src} {alt} draggable="false" />
{:else if hasFailed}
  <span class="state" role="img" aria-label="{alt}（読み込めませんでした）">読込失敗</span>
{:else}
  <span class="state" aria-hidden="true">…</span>
{/if}

<style>
  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .state {
    display: grid;
    place-items: center;
    width: 100%;
    height: 100%;
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
  }
</style>
