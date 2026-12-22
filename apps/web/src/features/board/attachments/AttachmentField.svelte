<script lang="ts">
  import { ATTACHMENT_MIME_TYPES, MAX_ATTACHMENTS_PER_TASK, type TaskAttachment } from '@soma-kanban/shared'
  import { untrack } from 'svelte'
  import type { ApiClient } from '../../../lib/api/client'
  import type { AttachmentsStore, PendingAttachment } from '../../../lib/stores/attachments.svelte'
  import BlobImage from './BlobImage.svelte'
  import AttachmentEditor from './AttachmentEditor.svelte'
  import ImageLightbox from './ImageLightbox.svelte'
  import { attachmentImagePath as pathOf } from './paths'
  import { checkAttachmentFiles } from './validate'

  interface Props {
    api: ApiClient
    store: AttachmentsStore
    /** 編集時のタスク。無いとき（新規作成）は送らず `files` に溜め、作成後に親がアップロードする */
    taskId?: string
    files?: PendingAttachment[]
  }

  let { api, store, taskId, files = $bindable([]) }: Props = $props()

  type Entry =
    | { key: string; kind: 'saved'; attachment: TaskAttachment }
    | { key: string; kind: 'pending'; pending: PendingAttachment }
    | { key: string; kind: 'uploading'; file: File }

  let uploadingFiles = $state<File[]>([])
  let errors = $state<string[]>([])
  let isDragging = $state(false)
  let zoomed = $state<Entry | undefined>()
  let editing = $state<Entry | undefined>()
  let fileInput: HTMLInputElement | undefined = $state()

  // File には安定した ID が無いので、行の key はファイルの並び順で払い出した番号にする
  const fileKeys = new WeakMap<File, string>()
  let nextFileKey = 0
  const keyOf = (file: File) => {
    let key = fileKeys.get(file)
    if (!key) fileKeys.set(file, (key = `file-${nextFileKey++}`))
    return key
  }

  const entries = $derived<Entry[]>(
    taskId
      ? [
          ...store.forTask(taskId).map((attachment): Entry => ({ key: attachment.id, kind: 'saved', attachment })),
          ...uploadingFiles.map((file): Entry => ({ key: keyOf(file), kind: 'uploading', file })),
        ]
      : files.map((pending): Entry => ({ key: keyOf(pending.original), kind: 'pending', pending })),
  )
  const isFull = $derived(entries.length >= MAX_ATTACHMENTS_PER_TASK)

  $effect(() => {
    if (taskId) void untrack(() => store.load(taskId))
  })

  async function addFiles(incoming: readonly File[]): Promise<void> {
    if (incoming.length === 0) return
    const { accepted, errors: rejected } = checkAttachmentFiles(incoming, entries.length)
    errors = rejected
    if (accepted.length === 0) return
    if (!taskId) {
      files = [...files, ...accepted.map((original) => ({ original }))]
      return
    }
    // 先に全部「送信中」に並べる。1 枚ずつ待つ間も枠（上限）を押さえるため
    uploadingFiles = [...uploadingFiles, ...accepted]
    for (const file of accepted) {
      const result = await store.upload(taskId, file)
      if (!result.ok) errors = [...errors, `「${file.name}」を添付できませんでした: ${result.message}`]
      uploadingFiles = uploadingFiles.filter((candidate) => candidate !== file)
    }
  }

  async function remove(entry: Entry): Promise<void> {
    errors = []
    if (entry.kind === 'pending') {
      files = files.filter((pending) => pending !== entry.pending)
    } else if (entry.kind === 'saved' && taskId) {
      const result = await store.remove(taskId, entry.attachment.id)
      if (!result.ok) errors = [`「${entry.attachment.fileName}」を削除できませんでした: ${result.message}`]
    }
  }

  const imageFiles = (list: FileList | null | undefined): File[] =>
    Array.from(list ?? []).filter((file) => file.type.startsWith('image/') || file.type === '')

  function onPaste(event: ClipboardEvent): void {
    const pasted = Array.from(event.clipboardData?.files ?? [])
    if (pasted.length === 0) return
    // 画像が無い貼り付け（テキスト等）は入力欄の既定動作に任せる
    event.preventDefault()
    void addFiles(pasted)
  }

  const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false

  function onDragOver(event: DragEvent): void {
    if (!hasFiles(event)) return
    event.preventDefault()
    isDragging = true
  }

  function onDrop(event: DragEvent): void {
    if (!hasFiles(event)) return
    // ゾーン外に落としてもブラウザが画像を開いてしまわないよう、ウィンドウ全体で止める
    event.preventDefault()
    isDragging = false
    void addFiles(imageFiles(event.dataTransfer?.files))
  }

  function onInputChange(): void {
    if (!fileInput) return
    const selected = Array.from(fileInput.files ?? [])
    // 同じファイルをもう一度選んでも change が飛ぶように空に戻す
    fileInput.value = ''
    void addFiles(selected)
  }

  const replacePending = (target: PendingAttachment, next: PendingAttachment) => {
    files = files.map((pending) => (pending === target ? next : pending))
  }

  /** 添付の画像を編集後に置き換える（枚数は増えない）。元画像は残り、「元に戻す」で戻せる */
  async function saveEdited(entry: Entry, png: Blob): Promise<void> {
    const file = new File([png], `${nameOf(entry).replace(/\.[^.]+$/, '')}-edited.png`, { type: 'image/png' })
    // 置き換えなので自分の枠は数えない（上限ちょうどでも編集できる）
    const { accepted, errors: rejected } = checkAttachmentFiles([file], entries.length - 1)
    if (accepted.length === 0) throw new Error(rejected.join(' / '))
    if (entry.kind === 'pending') {
      replacePending(entry.pending, { ...entry.pending, edited: file })
    } else if (entry.kind === 'saved' && taskId) {
      const result = await store.replaceImage(taskId, entry.attachment.id, file)
      if (!result.ok) throw new Error(`画像を置き換えられませんでした: ${result.message}`)
    }
    editing = undefined
    zoomed = undefined
  }

  async function revert(entry: Entry): Promise<void> {
    errors = []
    if (entry.kind === 'pending') {
      replacePending(entry.pending, { original: entry.pending.original })
    } else if (entry.kind === 'saved' && taskId) {
      const result = await store.revertImage(taskId, entry.attachment.id)
      if (!result.ok) errors = [`「${entry.attachment.fileName}」を元に戻せませんでした: ${result.message}`]
    }
  }

  const nameOf = (entry: Entry) => (entry.kind === 'saved' ? entry.attachment.fileName : entry.kind === 'pending' ? entry.pending.original.name : entry.file.name)
  const isEdited = (entry: Entry) => (entry.kind === 'saved' ? entry.attachment.edited !== undefined : entry.kind === 'pending' && entry.pending.edited !== undefined)
  /** 未保存の添付で、いま見せる画像（編集後があればそちら） */
  const localFileOf = (entry: Exclude<Entry, { kind: 'saved' }>) => (entry.kind === 'pending' ? (entry.pending.edited ?? entry.pending.original) : entry.file)
</script>

<svelte:window onpaste={onPaste} ondragover={onDragOver} ondrop={onDrop} ondragleave={() => (isDragging = false)} />

<div class="field" data-testid="attachment-field">
  <div class="header">
    <span class="label">添付画像</span>
    <span class="count" data-testid="attachment-count">{entries.length} / {MAX_ATTACHMENTS_PER_TASK}</span>
  </div>

  {#if entries.length > 0}
    <ul class="thumbs">
      {#each entries as entry (entry.key)}
        <li class="thumb" class:is-uploading={entry.kind === 'uploading'} data-testid="attachment-item" data-kind={entry.kind}>
          <button type="button" class="open" aria-label="拡大: {nameOf(entry)}" onclick={() => (zoomed = entry)}>
            {#if entry.kind === 'saved'}
              <BlobImage {api} path={pathOf(entry.attachment)} alt={entry.attachment.fileName} />
            {:else}
              <BlobImage file={localFileOf(entry)} alt={nameOf(entry)} />
            {/if}
          </button>
          {#if entry.kind === 'uploading'}
            <span class="uploading" role="status">送信中…</span>
          {:else}
            <button type="button" class="remove" aria-label="削除: {nameOf(entry)}" title="削除" onclick={() => remove(entry)}>×</button>
          {/if}
          {#if isEdited(entry)}
            <span class="edited-mark">編集済み</span>
            <button type="button" class="revert" aria-label="元に戻す: {nameOf(entry)}" onclick={() => revert(entry)}>元に戻す</button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}

  <div class="dropzone" class:is-dragging={isDragging} class:is-full={isFull}>
    <button type="button" class="pick" disabled={isFull} onclick={() => fileInput?.click()}>画像を選択</button>
    <span class="hint">
      {isFull ? `上限の ${MAX_ATTACHMENTS_PER_TASK} 枚に達しています` : 'ドラッグ&ドロップ / ⌘V で貼り付け（PNG・JPEG、10MBまで）'}
    </span>
    <input
      bind:this={fileInput}
      type="file"
      hidden
      multiple
      accept={ATTACHMENT_MIME_TYPES.join(',')}
      data-testid="attachment-input"
      onchange={onInputChange}
    />
  </div>

  {#if errors.length > 0}
    <ul class="errors" role="alert">
      {#each errors as message}
        <li>{message}</li>
      {/each}
    </ul>
  {/if}
</div>

{#if zoomed}
  {@const current = zoomed}
  {@const onEdit = current.kind === 'uploading' ? undefined : () => (editing = current)}
  {#if current.kind === 'saved'}
    <ImageLightbox {api} path={pathOf(current.attachment)} alt={current.attachment.fileName} {onEdit} onClose={() => (zoomed = undefined)} />
  {:else}
    <ImageLightbox file={localFileOf(current)} alt={nameOf(current)} {onEdit} onClose={() => (zoomed = undefined)} />
  {/if}
{/if}

{#if editing}
  {@const current = editing}
  <!-- 編集済みなら編集後の画像に重ねて描く（人間の決定）。描き直したいときは先に「元に戻す」 -->
  {#if current.kind === 'saved'}
    <AttachmentEditor {api} path={pathOf(current.attachment)} onSave={(png) => saveEdited(current, png)} onClose={() => (editing = undefined)} />
  {:else}
    <AttachmentEditor file={localFileOf(current)} onSave={(png) => saveEdited(current, png)} onClose={() => (editing = undefined)} />
  {/if}
{/if}

<style>
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    font-size: var(--font-size-sm);
  }

  .header {
    display: flex;
    justify-content: space-between;
    color: var(--color-text-muted);
  }

  .thumbs {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(5rem, 1fr));
    gap: var(--space-2);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .thumb {
    position: relative;
    aspect-ratio: 1;
    background: var(--color-preview-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    overflow: hidden;
  }

  .thumb.is-uploading .open {
    opacity: 0.5;
  }

  .open {
    display: block;
    width: 100%;
    height: 100%;
    padding: 0;
    background: none;
    border: 0;
    cursor: zoom-in;
  }

  .remove {
    position: absolute;
    top: var(--space-1);
    right: var(--space-1);
    display: grid;
    place-items: center;
    width: 1.5rem;
    height: 1.5rem;
    padding: 0;
    color: var(--color-text);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-pill);
    font: inherit;
    line-height: 1;
    cursor: pointer;
  }

  .edited-mark {
    position: absolute;
    top: var(--space-1);
    left: var(--space-1);
    padding: 0 var(--space-1);
    color: var(--color-text);
    background: var(--color-surface);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    pointer-events: none;
  }

  .revert {
    position: absolute;
    inset: auto 0 0 0;
    padding: var(--space-1);
    color: var(--color-text);
    background: var(--color-surface);
    border: 0;
    border-top: var(--border-width) solid var(--color-border);
    font: inherit;
    font-size: var(--font-size-xs);
    cursor: pointer;
  }

  .uploading {
    position: absolute;
    inset: auto 0 0 0;
    padding: var(--space-1);
    color: var(--color-text);
    background: var(--color-surface);
    font-size: var(--font-size-xs);
    text-align: center;
  }

  .dropzone {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border: var(--border-width) dashed var(--color-border);
    border-radius: var(--radius-md);
  }

  .dropzone.is-dragging {
    background: var(--color-drop-target);
    border-color: var(--color-accent);
  }

  .hint {
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
  }

  .pick {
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

  .pick:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }

  .errors {
    margin: 0;
    padding: var(--space-2) var(--space-3);
    color: var(--color-danger);
    background: var(--color-danger-bg);
    border-radius: var(--radius-sm);
    list-style: none;
    overflow-wrap: anywhere;
  }

  .open:focus-visible,
  .remove:focus-visible,
  .revert:focus-visible,
  .pick:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
