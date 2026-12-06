<script lang="ts">
  import type { Annotation, Stroke } from '@soma-kanban/shared'
  import type { ApiClient } from '../../lib/api/client'
  import { fitScale, toDisplayPoint, toImagePoint, type Point } from './geometry'
  import {
    DEFAULT_PEN_COLOR,
    DEFAULT_PEN_WIDTH_INDEX,
    PEN_COLORS,
    PEN_WIDTHS,
    fontSizeFor,
    penWidthFor,
    TEXT_FONT_FAMILY,
  } from './palette'
  import { drawStroke, drawStrokes } from './render'
  import { renderAnnotatedPng } from './export'
  import { describeSendError, MAX_COMMENT_LENGTH, sendAnnotation } from './send'
  import {
    addStroke,
    appendThinned,
    canRedo,
    canUndo,
    clearAll,
    emptyHistory,
    finishThinned,
    redo,
    undo,
    type StrokeHistory,
  } from './strokes'
  import type { AnnotationTarget } from './types'

  interface Props {
    target: AnnotationTarget
    /** `saver` を渡さない通常の差し戻しでは必須 */
    api?: Pick<ApiClient, 'createAnnotation'>
    /**
     * 差し戻しではなく、合成した PNG を呼び出し側に渡して保存する（添付画像の編集用）。
     * コメント欄は出さず、`blockedReason` があるあいだは保存を止めて理由を見せる
     */
    saver?: { label: string; blockedReason?: string; save: (png: Blob, strokes: Stroke[]) => Promise<void> }
    onSent?: (annotation: Annotation) => void
    /** 書き込みをやめて、ビューアに戻る */
    onClose: () => void
  }

  let { target, api, saver, onSent, onClose }: Props = $props()

  type Tool = Stroke['tool']
  const TOOLS: ReadonlyArray<{ id: Tool; label: string; key: string }> = [
    { id: 'pen', label: 'ペン', key: 'P' },
    { id: 'arrow', label: '矢印', key: 'A' },
    { id: 'rect', label: '矩形', key: 'R' },
    { id: 'text', label: 'テキスト', key: 'T' },
  ]

  /** 画面上のこの距離（px）より近い点は捨てる */
  const THIN_DISTANCE_PX = 2
  /** 矢印・矩形がこれより小さいときは、誤クリックとみなして捨てる（画面上の px） */
  const MIN_SHAPE_PX = 4

  let tool = $state<Tool>('pen')
  let color = $state(DEFAULT_PEN_COLOR)
  let widthIndex = $state(DEFAULT_PEN_WIDTH_INDEX)
  let history = $state<StrokeHistory>(emptyHistory())
  let draft = $state<Stroke | undefined>()
  let textDraft = $state<{ point: Point } | undefined>()
  // bind:value を textDraft の中に置くと、確定で textDraft が消えた瞬間にバインドが undefined を読んで落ちる
  let textValue = $state('')
  let comment = $state('')
  let isSending = $state(false)
  let sendError = $state<string | undefined>()
  let sentMessage = $state<string | undefined>()
  let frameElement = $state<HTMLDivElement | undefined>()
  let frameSize = $state({ width: 0, height: 0 })
  let baseCanvas = $state<HTMLCanvasElement | undefined>()
  let overlayCanvas = $state<HTMLCanvasElement | undefined>()
  let textInput = $state<HTMLInputElement | undefined>()
  let lastRawPoint: Point | undefined
  let dragStart: Point | undefined

  const strokeWidth = $derived(penWidthFor(widthIndex, target.width, target.height))
  const scale = $derived(fitScale(frameSize.width, frameSize.height, target.width, target.height))
  const displayWidth = $derived(Math.round(target.width * scale))
  const displayHeight = $derived(Math.round(target.height * scale))
  const trimmedComment = $derived(comment.trim())
  const remaining = $derived(MAX_COMMENT_LENGTH - comment.length)
  const isLocked = $derived(isSending)

  // 枠の大きさに合わせて縮小表示する。座標変換は毎回 getBoundingClientRect を引くので、リサイズしてもずれない
  $effect(() => {
    const frame = frameElement
    if (!frame || typeof ResizeObserver === 'undefined') return
    const measure = () => (frameSize = { width: frame.clientWidth, height: frame.clientHeight })
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(frame)
    return () => observer.disconnect()
  })

  $effect(() => {
    const ctx = baseCanvas?.getContext('2d')
    if (!baseCanvas || !ctx) return
    baseCanvas.width = target.width
    baseCanvas.height = target.height
    ctx.drawImage(target.source, 0, 0)
  })

  $effect(() => {
    const canvas = overlayCanvas
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    drawStrokes(ctx, history.present)
    if (draft) drawStroke(ctx, draft)
  })

  $effect(() => {
    if (textDraft) textInput?.focus()
  })

  function pointerToImage(event: PointerEvent): Point {
    const canvas = overlayCanvas!
    return toImagePoint(event.clientX, event.clientY, canvas.getBoundingClientRect(), target.width, target.height)
  }

  function onPointerDown(event: PointerEvent): void {
    if (isLocked || event.button > 0 || tool === 'text') return
    event.preventDefault()
    try {
      overlayCanvas?.setPointerCapture(event.pointerId)
    } catch {
      // 合成イベントなど、捕捉できないポインタでも描画自体は続けられる（枠の外で途切れるだけ）
    }
    const point = pointerToImage(event)
    dragStart = point
    lastRawPoint = point
    draft = { tool, color, width: strokeWidth, points: [point] }
  }

  function onPointerMove(event: PointerEvent): void {
    if (!draft || !dragStart) return
    const point = pointerToImage(event)
    lastRawPoint = point
    if (draft.tool === 'pen') {
      draft = { ...draft, points: appendThinned(draft.points, point, THIN_DISTANCE_PX / scale) }
    } else {
      draft = { ...draft, points: [dragStart, point] }
    }
  }

  function onPointerUp(event: PointerEvent): void {
    if (tool === 'text' && !isLocked && event.button <= 0) {
      startText(pointerToImage(event))
      return
    }
    const current = draft
    if (!current || !dragStart) return
    const end = pointerToImage(event)
    draft = undefined
    const finished = finalize(current, dragStart, end)
    dragStart = undefined
    lastRawPoint = undefined
    if (finished) history = addStroke(history, finished)
  }

  function finalize(current: Stroke, start: Point, end: Point): Stroke | undefined {
    if (current.tool === 'pen') {
      return { ...current, points: finishThinned(current.points, lastRawPoint ?? end) }
    }
    const extent = Math.hypot(end.x - start.x, end.y - start.y) * scale
    if (extent < MIN_SHAPE_PX) return undefined
    return { ...current, points: [start, end] }
  }

  function onPointerCancel(): void {
    draft = undefined
    dragStart = undefined
    lastRawPoint = undefined
  }

  function startText(point: Point): void {
    commitText()
    textValue = ''
    textDraft = { point }
  }

  function commitText(): void {
    const current = textDraft
    textDraft = undefined
    const text = textValue.trim()
    if (!current || !text) return
    history = addStroke(history, { tool: 'text', color, width: strokeWidth, points: [current.point], text })
  }

  function cancelText(): void {
    textDraft = undefined
  }

  function onTextKeydown(event: KeyboardEvent): void {
    // Enter / Esc はここで終わらせる（送信やパネルのキー操作に流さない）
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      commitText()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      cancelText()
    }
  }

  function doUndo(): void {
    history = undo(history)
  }
  function doRedo(): void {
    history = redo(history)
  }
  function doClear(): void {
    history = clearAll(history)
  }

  function isTypingTarget(element: EventTarget | null): boolean {
    return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
  }

  function onWindowKeydown(event: KeyboardEvent): void {
    if (isLocked || isTypingTarget(event.target)) return
    const isMod = event.ctrlKey || event.metaKey
    if (isMod && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey) doRedo()
      else doUndo()
      return
    }
    if (isMod || event.altKey) return
    const next = TOOLS.find((candidate) => candidate.key === event.key.toUpperCase())
    if (next) {
      event.preventDefault()
      tool = next.id
    }
  }

  async function send(): Promise<void> {
    // await の前に立てる。二重クリック・Ctrl+Enter の連打で 2 回送らないため
    if (isSending) return
    commitText()
    isSending = true
    sendError = undefined
    sentMessage = undefined
    try {
      if (saver) {
        const strokes = $state.snapshot(history.present) as Stroke[]
        await saver.save(await renderAnnotatedPng(target.source, target.width, target.height, strokes), strokes)
        return
      }
      if (!api) throw new Error('差し戻し先の API が渡されていません')
      const annotation = await sendAnnotation({
        api,
        mediaId: target.mediaId,
        frameMs: target.frameMs,
        source: target.source,
        width: target.width,
        height: target.height,
        strokes: $state.snapshot(history.present) as Stroke[],
        comment: trimmedComment,
      })
      history = emptyHistory()
      comment = ''
      sentMessage = '送りました。カードを In Progress に戻しました'
      onSent?.(annotation)
    } catch (error) {
      // 書き込みとコメントは残す（直して再送できるように）
      sendError = describeSendError(error)
    } finally {
      isSending = false
    }
  }

  function onFormKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      void send()
    }
  }

  const textDisplay = $derived.by(() => {
    if (!textDraft || !overlayCanvas) return undefined
    const rect = overlayCanvas.getBoundingClientRect()
    const position = toDisplayPoint(textDraft.point, rect, target.width, target.height)
    return { left: position.x, top: position.y, fontSize: fontSizeFor(strokeWidth) * scale }
  })
</script>

<svelte:window onkeydown={onWindowKeydown} />

<section class="annotator" aria-label="赤ペン">
  <div class="toolbar" role="toolbar" aria-label="書き込みツール">
    <div class="group" role="group" aria-label="ツール">
      {#each TOOLS as item (item.id)}
        <button
          type="button"
          aria-pressed={tool === item.id}
          aria-label={item.label}
          title="{item.label}（{item.key}）"
          disabled={isLocked}
          onclick={() => (tool = item.id)}
        >
          {item.label}<kbd>{item.key}</kbd>
        </button>
      {/each}
    </div>
    <div class="group" role="group" aria-label="色">
      {#each PEN_COLORS as swatch (swatch.value)}
        <button
          type="button"
          class="swatch"
          aria-pressed={color === swatch.value}
          aria-label="色: {swatch.label}"
          title={swatch.label}
          disabled={isLocked}
          style:background={swatch.value}
          onclick={() => (color = swatch.value)}
        ></button>
      {/each}
    </div>
    <div class="group" role="group" aria-label="太さ">
      {#each PEN_WIDTHS as level, index (level.label)}
        <button
          type="button"
          aria-pressed={widthIndex === index}
          aria-label="太さ: {level.label}"
          disabled={isLocked}
          onclick={() => (widthIndex = index)}
        >
          {level.label}
        </button>
      {/each}
    </div>
    <div class="group" role="group" aria-label="編集">
      <button type="button" aria-label="取り消し" title="取り消し（Ctrl/⌘+Z）" disabled={isLocked || !canUndo(history)} onclick={doUndo}>取り消し</button>
      <button type="button" aria-label="やり直し" title="やり直し（Ctrl/⌘+Shift+Z）" disabled={isLocked || !canRedo(history)} onclick={doRedo}>やり直し</button>
      <button type="button" aria-label="すべて消す" disabled={isLocked || history.present.length === 0} onclick={doClear}>すべて消す</button>
    </div>
    <button type="button" class="close" disabled={isLocked} onclick={onClose}>書き込みをやめる</button>
  </div>

  <div class="frame" bind:this={frameElement}>
    <div class="stage" style:width="{displayWidth}px" style:height="{displayHeight}px">
      <canvas bind:this={baseCanvas} width={target.width} height={target.height} class="layer" aria-hidden="true"></canvas>
      <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
      <canvas
        bind:this={overlayCanvas}
        width={target.width}
        height={target.height}
        class="layer overlay"
        class:text-tool={tool === 'text'}
        aria-label="書き込み用のキャンバス"
        onpointerdown={onPointerDown}
        onpointermove={onPointerMove}
        onpointerup={onPointerUp}
        onpointercancel={onPointerCancel}
      ></canvas>
      {#if textDraft && textDisplay}
        <input
          bind:this={textInput}
          class="text-input"
          type="text"
          aria-label="書き込む文字"
          bind:value={textValue}
          style:left="{textDisplay.left}px"
          style:top="{textDisplay.top}px"
          style:font-size="{textDisplay.fontSize}px"
          style:font-family={TEXT_FONT_FAMILY}
          style:color
          onkeydown={onTextKeydown}
          onblur={commitText}
        />
      {/if}
    </div>
  </div>

  {#if saver}
    <div class="form saver">
      {#if saver.blockedReason}<p class="notice" role="status">{saver.blockedReason}</p>{/if}
      <button type="button" class="primary" disabled={isSending || !!saver.blockedReason} onclick={() => void send()}>
        {isSending ? '保存中…' : saver.label}
      </button>
    </div>
  {:else}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="form" onkeydown={onFormKeydown}>
    <label class="comment">
      <span class="label">コメント</span>
      <textarea
        rows="2"
        maxlength={MAX_COMMENT_LENGTH}
        placeholder="エージェントへの指摘（空でも送れます）"
        disabled={isLocked}
        bind:value={comment}
      ></textarea>
      <span class="counter" class:low={remaining < 100}>残り {remaining} 文字</span>
    </label>
    <div class="submit">
      {#if trimmedComment === ''}<p class="notice">コメントなしで送ります</p>{/if}
      <button type="button" class="primary" disabled={isSending} onclick={() => void send()}>
        {isSending ? '送信中…' : '赤ペンを添えて差し戻す'}
      </button>
      <p class="hint">Ctrl/⌘+Enter でも送れます（Enter だけでは送りません）</p>
    </div>
  </div>
  {/if}
  {#if sendError}<p class="message error" role="alert">{sendError}</p>{/if}
  {#if sentMessage}<p class="message success" role="status">{sentMessage}</p>{/if}
</section>

<style>
  .annotator {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    min-height: 0;
    height: 100%;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-3);
  }
  .group {
    display: inline-flex;
    gap: var(--space-1);
    align-items: center;
  }
  .close {
    margin-left: auto;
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
  button:focus-visible,
  textarea:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
  kbd {
    margin-left: var(--space-1);
    font-family: var(--font-mono);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }
  .swatch {
    width: 1.5rem;
    height: 1.5rem;
    padding: 0;
    border-radius: var(--radius-pill);
  }
  .swatch[aria-pressed='true'] {
    outline: var(--focus-ring-width) solid var(--color-accent);
    outline-offset: var(--focus-ring-offset);
  }
  .frame {
    flex: 1;
    min-height: 0;
    display: grid;
    place-items: center;
    overflow: hidden;
    background: var(--color-surface-sunken);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
  }
  .stage {
    position: relative;
  }
  .layer {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  .overlay {
    cursor: crosshair;
    touch-action: none;
  }
  .overlay.text-tool {
    cursor: text;
  }
  .text-input {
    position: absolute;
    min-width: 6ch;
    margin: 0;
    padding: 0 var(--space-1);
    line-height: 1.2;
    background: var(--color-surface);
    border: var(--border-width) dashed var(--color-accent);
    border-radius: var(--radius-sm);
    outline: none;
  }
  .form {
    display: flex;
    gap: var(--space-3);
    align-items: flex-end;
  }
  .form.saver {
    justify-content: flex-end;
    align-items: center;
    flex-wrap: wrap;
  }
  .form.saver .notice {
    margin: 0;
  }
  .comment {
    flex: 1;
    display: grid;
    gap: var(--space-1);
  }
  .label,
  .counter,
  .hint {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }
  .counter {
    justify-self: end;
  }
  .counter.low {
    color: var(--color-warning);
  }
  textarea {
    font: inherit;
    font-size: var(--font-size-sm);
    padding: var(--space-2);
    resize: vertical;
    background: var(--color-surface);
    color: var(--color-text);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
  }
  .submit {
    display: grid;
    gap: var(--space-1);
    justify-items: end;
  }
  .submit p {
    margin: 0;
  }
  .notice {
    font-size: var(--font-size-sm);
    color: var(--color-warning);
  }
  .primary {
    padding: var(--space-2) var(--space-4);
    background: var(--color-accent);
    border-color: var(--color-accent);
    color: var(--color-accent-text);
    font-weight: var(--font-weight-medium);
  }
  .primary:hover:not(:disabled) {
    background: var(--color-accent);
    filter: brightness(1.08);
  }
  .message {
    margin: 0;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
  }
  .message.error {
    background: var(--color-danger-bg);
    color: var(--color-danger);
  }
  .message.success {
    background: var(--color-success-bg);
    color: var(--color-success);
  }
</style>
