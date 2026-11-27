<script lang="ts">
  import { onMount } from 'svelte'
  import type { Stores } from '../../lib/stores'
  import { DEFAULT_PREVIEW_URL_PREFIXES, isAllowedPreviewUrl } from './preview-url'
  import { fitScale, loadViewportId, saveViewportId, VIEWPORT_OPTIONS } from './viewports'

  interface Props {
    taskId: string
    stores: Pick<Stores, 'play'>
    onClose: () => void
    /** 開発用モックの blob: URL を通すためだけの口。本番は既定のまま */
    allowedUrlPrefixes?: string[]
  }

  let { taskId, stores, onClose, allowedUrlPrefixes = [...DEFAULT_PREVIEW_URL_PREFIXES] }: Props = $props()

  const play = $derived(stores.play)
  const playState = $derived(play.stateFor(taskId))
  const previewUrl = $derived(playState.url !== undefined && isAllowedPreviewUrl(playState.url, allowedUrlPrefixes) ? playState.url : undefined)

  let isBusy = $state(false)
  let elapsedSeconds = $state(0)
  let viewportId = $state(loadViewportId())
  let stageWidth = $state(0)
  let frame: HTMLIFrameElement | undefined = $state()
  let shouldFocusWhenReady = false

  const viewport = $derived(VIEWPORT_OPTIONS.find((option) => option.id === viewportId) ?? VIEWPORT_OPTIONS[0]!)
  const scale = $derived(viewport.size ? fitScale(stageWidth, viewport.size.width) : 1)

  onMount(() => {
    void play.load(taskId)
  })

  // starting の間だけ秒数を数える。経過時間は壁時計ではなく tick の数で持つ（再描画のたびに計算し直さないため）
  $effect(() => {
    if (playState.status !== 'starting') return
    elapsedSeconds = 0
    const timer = setInterval(() => (elapsedSeconds += 1), 1000)
    return () => clearInterval(timer)
  })

  // 失敗の原因はサーバ側に溜まった出力にしか無いので、failed になったら取りに行く
  $effect(() => {
    if (playState.status === 'failed') void play.loadOutput(taskId)
  })

  // 「▶ 起動」直後は、キー入力がすぐゲームに届くよう iframe にフォーカスする
  $effect(() => {
    if (playState.status === 'ready' && previewUrl && frame && shouldFocusWhenReady) {
      shouldFocusWhenReady = false
      frame.focus()
    }
  })

  async function run(action: () => Promise<void>, focusAfter = false): Promise<void> {
    if (isBusy) return
    isBusy = true
    shouldFocusWhenReady = focusAfter
    try {
      await action()
    } finally {
      isBusy = false
    }
  }

  const start = () => run(() => play.start(taskId), true)
  const stop = () => run(() => play.stop(taskId))

  function openInNewTab(): void {
    if (previewUrl) window.open(previewUrl, '_blank', 'noopener,noreferrer')
  }

  function enterFullscreen(): void {
    try {
      // 非対応・拒否は Promise の reject か例外で返る。どちらもプレビューの利用は続けられる
      void frame?.requestFullscreen?.()?.catch(() => undefined)
    } catch {
      // 同上
    }
  }

  function selectViewport(id: string): void {
    viewportId = id
    saveViewportId(id)
  }
</script>

<section class="panel" aria-label="Play プレビュー">
  <header class="bar">
    <h2>▶ Play</h2>
    <span class="status" role="status" aria-live="polite">
      {#if playState.status === 'stopped'}停止中
      {:else if playState.status === 'starting'}起動中（{elapsedSeconds} 秒）
      {:else if playState.status === 'ready'}実行中
      {:else}起動に失敗{/if}
    </span>
    <div class="spacer"></div>
    <button type="button" aria-label="Play パネルを閉じる" onclick={onClose}>×</button>
  </header>

  {#if play.lastError}
    <p class="error" role="alert">{play.lastError.message}</p>
  {/if}

  {#if playState.status === 'stopped'}
    <div class="center">
      <button type="button" class="primary" disabled={isBusy} onclick={start}>▶ 起動</button>
    </div>
  {:else if playState.status === 'starting'}
    <div class="center">
      <span class="spinner" aria-hidden="true"></span>
      <span>起動しています… {elapsedSeconds} 秒</span>
      <button type="button" disabled={isBusy} onclick={stop}>停止</button>
    </div>
  {:else if playState.status === 'failed'}
    <div class="center">
      <p class="failed">起動に失敗しました</p>
      {#if play.outputFor(taskId)}
        <pre class="output" aria-label="起動ログ">{play.outputFor(taskId)}</pre>
      {/if}
      <button type="button" class="primary" disabled={isBusy} onclick={start}>▶ もう一度</button>
    </div>
  {:else}
    <div class="controls">
      <button type="button" disabled={isBusy} onclick={start}>⟳ 再起動</button>
      <button type="button" disabled={isBusy} onclick={stop}>■ 停止</button>
      <button type="button" disabled={!previewUrl} onclick={openInNewTab}>別タブで開く</button>
      <button type="button" disabled={!previewUrl} onclick={enterFullscreen}>全画面</button>
      <button type="button" disabled={!previewUrl} onclick={() => frame?.focus()}>キー入力をゲームへ</button>
      <label class="viewport">
        <span>サイズ</span>
        <select value={viewportId} onchange={(event) => selectViewport(event.currentTarget.value)}>
          {#each VIEWPORT_OPTIONS as option (option.id)}
            <option value={option.id}>{option.label}</option>
          {/each}
        </select>
      </label>
    </div>

    <div class="stage" bind:clientWidth={stageWidth}>
      {#if previewUrl}
        <!-- 幅の切り替えで iframe が作り直されてゲームが再読み込みされないよう、構造は固定して style だけ変える。
             固定サイズは iframe 自体を指定どおりに保ち、外側の枠を縮小後の大きさにして transform で縮める -->
        <div
          class="fit"
          class:is-fill={!viewport.size}
          style:width={viewport.size ? `${viewport.size.width * scale}px` : undefined}
          style:height={viewport.size ? `${viewport.size.height * scale}px` : undefined}
        >
          <div
            class="scaler"
            style:width={viewport.size ? `${viewport.size.width}px` : undefined}
            style:height={viewport.size ? `${viewport.size.height}px` : undefined}
            style:transform={viewport.size ? `scale(${scale})` : undefined}
          >
            {@render preview(previewUrl)}
          </div>
        </div>
      {:else}
        <p class="failed" role="alert">プレビューの URL が許可された形式ではないため表示しません</p>
      {/if}
    </div>
  {/if}
</section>

{#snippet preview(url: string)}
  <!-- allow-top-navigation は付けない: ゲームがこの画面を乗っ取れないようにする -->
  <iframe
    bind:this={frame}
    src={url}
    title="Play プレビュー"
    sandbox="allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-popups allow-modals"
    allow="fullscreen; gamepad; autoplay"
    referrerpolicy="no-referrer"
  ></iframe>
{/snippet}

<style>
  .panel {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    min-width: 0;
    padding: var(--space-3);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
  }

  .bar {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }

  h2 {
    margin: 0;
    font-size: var(--font-size-md);
  }

  .status {
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .spacer {
    flex: 1;
  }

  button,
  select {
    padding: var(--space-1) var(--space-3);
    min-height: 2rem;
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  button:hover:not(:disabled) {
    background: var(--color-surface-hover);
  }

  button:disabled {
    opacity: 0.6;
    cursor: default;
  }

  button.primary {
    color: var(--color-accent-text);
    background: var(--color-accent);
    border-color: var(--color-accent);
  }

  button:focus-visible,
  select:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .center {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-5);
  }

  .failed {
    margin: 0;
    color: var(--color-danger);
    font-size: var(--font-size-sm);
  }

  .output {
    align-self: stretch;
    margin: 0;
    padding: var(--space-2) var(--space-3);
    max-height: 40vh;
    overflow: auto;
    background: var(--color-surface-sunken);
    border-radius: var(--radius-sm);
    font-family: var(--font-mono);
    font-size: var(--font-size-sm);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .error {
    margin: 0;
    padding: var(--space-2) var(--space-3);
    color: var(--color-danger);
    background: var(--color-danger-bg);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
    overflow-wrap: anywhere;
  }

  .spinner {
    width: var(--play-spinner-size);
    height: var(--play-spinner-size);
    border: var(--focus-ring-width) solid var(--color-border);
    border-top-color: var(--color-accent);
    border-radius: 50%;
    animation: spin 0.9s linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .spinner {
      animation-duration: 3s;
    }
  }

  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
  }

  .viewport {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-left: auto;
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .stage {
    display: flex;
    justify-content: center;
    min-width: 0;
    overflow: hidden;
  }

  .fit {
    flex: none;
    overflow: hidden;
    background: var(--color-preview-bg);
  }

  .fit.is-fill {
    width: 100%;
    height: var(--play-fill-height);
  }

  .scaler {
    width: 100%;
    height: 100%;
    transform-origin: top left;
  }

  iframe {
    display: block;
    width: 100%;
    height: 100%;
    border: none;
    background: var(--color-preview-bg);
  }
</style>
