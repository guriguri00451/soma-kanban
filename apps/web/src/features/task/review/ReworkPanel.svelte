<script lang="ts">
  import type { TaskAnnotation } from '@soma-kanban/shared'
  import { MAX_COMMENT_LENGTH } from '../../review/send'
  import type { TaskBodyProps } from '../body-props'
  import { loadReworkHistory } from './history'
  import { reworkDraftFor } from './rework-draft.svelte'

  let { task, stores, api }: TaskBodyProps = $props()

  const draft = $derived(reworkDraftFor(stores, task.id))
  const canSend = $derived(!draft.isSending && draft.hasContent)

  let history = $state.raw<readonly TaskAnnotation[]>([])
  let hasHistoryError = $state(false)

  // 1 件送れるたびに取り直す
  $effect(() => {
    void draft.sentCount
    loadReworkHistory(api, task.id).then(
      (loaded) => {
        history = loaded
        hasHistoryError = false
      },
      () => (hasHistoryError = true),
    )
  })

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
    // IME の変換確定の Enter で送らない（Safari は isComposing が false のことがあるので keyCode も見る）
    if (event.isComposing || event.keyCode === 229) return
    event.preventDefault()
    void draft.send(api, task.id)
  }

  // object URL は表示している間だけ持つ
  function blobSource(node: HTMLImageElement, blob: Blob) {
    const url = URL.createObjectURL(blob)
    node.src = url
    return { destroy: () => URL.revokeObjectURL(url) }
  }

  const formatTime = (iso: string): string =>
    new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  const formatFrame = (frameMs: number): string => `動画の ${(frameMs / 1000).toFixed(1)} 秒`
</script>

<section class="task-section rework" data-testid="rework-panel">
  <h3>差し戻し: このタスクの AI に直す点を伝える</h3>

  {#if hasHistoryError}
    <p class="task-muted" role="alert">指示の履歴を読み込めませんでした</p>
  {:else if history.length > 0}
    <ol class="history" aria-label="送った指示の履歴">
      {#each history as entry (entry.id)}
        <li>
          <span class="when">{formatTime(entry.sentAt)}{entry.frameMs !== undefined ? `・${formatFrame(entry.frameMs)}` : ''}</span>
          <span>{entry.comment || '（コメントなし）'}</span>
        </li>
      {/each}
    </ol>
  {/if}

  {#if draft.attachments.length > 0}
    <ul class="attachments" aria-label="差し戻しに添付する画像">
      {#each draft.attachments as attachment, index (attachment.key)}
        <li>
          <img use:blobSource={attachment.png} alt="添付 {index + 1}" />
          <span class="when">{attachment.frameMs !== undefined ? formatFrame(attachment.frameMs) : `書き込み ${attachment.strokes.length} 件`}</span>
          <button type="button" class="task-button" aria-label="添付 {index + 1} を外す" disabled={draft.isSending} onclick={() => draft.remove(attachment.key)}>外す</button>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="task-muted">文章だけでも差し戻せます。画像を付けるときは、成果物を開いて「差し戻しに添付」を押してください。</p>
  {/if}

  <textarea
    rows="3"
    aria-label="直す点"
    placeholder="どこをどう直すか（Cmd+Enter で差し戻す）"
    maxlength={MAX_COMMENT_LENGTH}
    disabled={draft.isSending}
    bind:value={draft.comment}
    onkeydown={onKeydown}
  ></textarea>

  {#if draft.error}
    <p class="task-error" role="alert">{draft.error}</p>
  {/if}

  <button type="button" class="task-button primary send" data-testid="rework-send" disabled={!canSend} onclick={() => void draft.send(api, task.id)}>
    {draft.isSending ? '送信中…' : '差し戻す'}
  </button>
</section>

<style>
  .rework {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3);
    background: var(--color-surface-sunken);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
  }

  .rework h3,
  .rework p {
    margin: 0;
  }

  .history,
  .attachments {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .history {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    max-height: 12rem;
    overflow: auto;
  }

  .history li {
    display: flex;
    flex-direction: column;
    padding: var(--space-2) var(--space-3);
    background: var(--color-surface);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-sm);
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }

  .when {
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
  }

  .attachments {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .attachments li {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--space-1);
    width: var(--review-gallery-width);
    max-width: 100%;
  }

  img {
    width: 100%;
    height: var(--review-thumb-height);
    object-fit: contain;
    background: var(--color-surface);
    border-radius: var(--radius-sm);
  }

  textarea {
    box-sizing: border-box;
    width: 100%;
    padding: var(--space-2);
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
    resize: vertical;
  }

  textarea:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .send {
    align-self: flex-end;
  }
</style>
