<script lang="ts">
  import type { Media } from '@soma-kanban/shared'
  import type { AnnotationTarget } from './types'
  import { handleVideoKey } from './video'
  import type { MediaUrlLoader } from './media-url.svelte'
  import { useMediaUrl } from './media-url.svelte'

  interface Props {
    media: Media
    loader: MediaUrlLoader
    /** 「書き込む」ボタンを出すか。比較中は出さない */
    canAnnotate?: boolean
    onAnnotate?: (target: AnnotationTarget) => void
    videoElement?: HTMLVideoElement | undefined
  }

  let { media, loader, canAnnotate = true, onAnnotate, videoElement = $bindable() }: Props = $props()

  // loader はパネルの存続中ずっと同じものなので、初期値で足りる
  // svelte-ignore state_referenced_locally
  const view = useMediaUrl(loader, () => media.id)

  let isActualSize = $state(false)
  let imageElement = $state<HTMLImageElement | undefined>()
  let startError = $state<string | undefined>()

  // 別のメディアに切り替わったら、前の失敗メッセージは消す
  $effect(() => {
    void media.id
    startError = undefined
  })

  function snapshot(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement | undefined {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined
    ctx.drawImage(source, 0, 0, width, height)
    return canvas
  }

  function startImage(): void {
    const image = imageElement
    if (!image || image.naturalWidth === 0) {
      startError = '画像のサイズが分からないため、書き込みを始められません。読み込みが終わってからもう一度お試しください'
      return
    }
    const source = snapshot(image, image.naturalWidth, image.naturalHeight)
    if (!source) {
      startError = 'canvas を使えないため、書き込みを始められません'
      return
    }
    startError = undefined
    onAnnotate?.({ mediaId: media.id, source, width: image.naturalWidth, height: image.naturalHeight })
  }

  function startVideo(): void {
    const video = videoElement
    if (!video) return
    video.pause()
    if (video.videoWidth === 0 || video.videoHeight === 0) {
      startError =
        'この動画の現在のフレームを取り出せませんでした（動画の大きさが分かりません）。読み込みが終わるのを待つか、別の動画を選んでください'
      return
    }
    const source = snapshot(video, video.videoWidth, video.videoHeight)
    if (!source) {
      startError = 'canvas を使えないため、書き込みを始められません'
      return
    }
    startError = undefined
    onAnnotate?.({
      mediaId: media.id,
      frameMs: Math.round(video.currentTime * 1000),
      source,
      width: video.videoWidth,
      height: video.videoHeight,
    })
  }

  function onVideoKeydown(event: KeyboardEvent): void {
    if (videoElement) handleVideoKey(event, videoElement)
  }
</script>

<div class="viewer">
  <div class="stage" class:actual={isActualSize} data-testid="viewer-stage">
    {#if view.status === 'loading'}
      <div class="skeleton" role="status" aria-label="読み込み中"></div>
    {:else if view.status === 'error'}
      <div class="failure" role="alert">
        <p>読み込めませんでした</p>
        {#if view.error}<p class="detail">{view.error}</p>{/if}
        <button type="button" onclick={() => view.retry()}>再試行</button>
      </div>
    {:else if media.kind === 'image'}
      <img bind:this={imageElement} src={view.url} alt="撮影した画像（{media.source === 'capture' ? '自動撮影' : 'エージェント'}）" />
    {:else}
      <!-- svelte-ignore a11y_media_has_caption -->
      <video
        bind:this={videoElement}
        src={view.url}
        controls
        playsinline
        preload="metadata"
        tabindex="0"
        aria-label="撮影した動画。左右キーで 1 フレーム、スペースで再生と停止"
        onkeydown={onVideoKeydown}
      ></video>
    {/if}
  </div>

  {#if view.status === 'ready'}
    <div class="controls">
      {#if media.kind === 'image'}
        <div class="segmented" role="group" aria-label="表示サイズ">
          <button type="button" aria-pressed={!isActualSize} onclick={() => (isActualSize = false)}>ウィンドウに合わせる</button>
          <button type="button" aria-pressed={isActualSize} onclick={() => (isActualSize = true)}>100%</button>
        </div>
      {:else}
        <span class="hint">← → で 1 コマ / Space で再生・停止</span>
      {/if}
      {#if canAnnotate}
        <button type="button" class="primary" onclick={media.kind === 'image' ? startImage : startVideo}>
          {media.kind === 'image' ? '書き込む' : 'このフレームに書き込む'}
        </button>
      {/if}
    </div>
  {/if}
  {#if startError}<p class="error" role="alert">{startError}</p>{/if}
</div>

<style>
  .viewer {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-width: 0;
    min-height: 0;
    height: 100%;
  }
  .stage {
    flex: 1;
    min-height: 0;
    display: grid;
    place-items: center;
    overflow: auto;
    background: var(--color-surface-sunken);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
  }
  img,
  video {
    display: block;
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
  }
  /* auto トラックだと内容の高さで伸びて max-height:100% が効かないので、枠の大きさに固定する */
  .stage:not(.actual) {
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  }
  .stage.actual {
    place-items: start;
  }
  .stage.actual img {
    max-width: none;
    max-height: none;
  }
  .skeleton {
    width: 100%;
    height: 100%;
    background: linear-gradient(90deg, var(--color-surface-sunken), var(--color-surface-hover), var(--color-surface-sunken));
    background-size: 200% 100%;
    animation: shimmer 1.4s linear infinite;
  }
  @keyframes shimmer {
    from {
      background-position: 200% 0;
    }
    to {
      background-position: -200% 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .skeleton {
      animation: none;
    }
  }
  .failure {
    display: grid;
    gap: var(--space-2);
    justify-items: center;
    color: var(--color-text-muted);
  }
  .failure p {
    margin: 0;
  }
  .detail {
    font-size: var(--font-size-sm);
  }
  .controls {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    flex-wrap: wrap;
  }
  .segmented {
    display: inline-flex;
  }
  .segmented button:first-child {
    border-radius: var(--radius-sm) 0 0 var(--radius-sm);
  }
  .segmented button:last-child {
    border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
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
  button:hover {
    background: var(--color-surface-hover);
  }
  button[aria-pressed='true'] {
    background: var(--color-accent-bg);
    border-color: var(--color-accent);
    color: var(--color-accent);
  }
  button.primary {
    background: var(--color-accent);
    border-color: var(--color-accent);
    color: var(--color-accent-text);
    font-weight: var(--font-weight-medium);
  }
  button:focus-visible,
  video:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
  .hint {
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }
  .error {
    margin: 0;
    padding: var(--space-2) var(--space-3);
    background: var(--color-danger-bg);
    color: var(--color-danger);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
  }
</style>
