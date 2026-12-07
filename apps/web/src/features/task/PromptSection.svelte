<script lang="ts">
  import { API_PATHS, type TaskAttachment } from '@soma-kanban/shared'
  import { onMount, tick } from 'svelte'
  import MarkdownView from '../../lib/MarkdownView.svelte'
  import BlobImage from '../board/attachments/BlobImage.svelte'
  import ImageLightbox from '../board/attachments/ImageLightbox.svelte'
  import type { TaskBodyProps } from './body-props'

  let { task, stores, api }: TaskBodyProps = $props()

  let zoomed = $state<TaskAttachment | undefined>()
  const attachments = $derived(stores.attachments.forTask(task.id))

  let isEditing = $state(false)
  let isSaving = $state(false)
  let draft = $state('')
  let errorMessage = $state<string | null>(null)
  let textarea = $state<HTMLTextAreaElement | undefined>()

  // 長いプロンプトでも textarea の中でスクロールせずに全体を見渡せる高さにする
  const MIN_EDITOR_ROWS = 6
  const MAX_EDITOR_ROWS = 30
  const editorRows = $derived(Math.min(MAX_EDITOR_ROWS, Math.max(MIN_EDITOR_ROWS, draft.split('\n').length + 1)))

  onMount(() => {
    void stores.attachments.load(task.id)
  })

  const pathOf = (attachment: TaskAttachment) =>
    API_PATHS.taskAttachment(encodeURIComponent(attachment.taskId), encodeURIComponent(attachment.id))

  // 親の AI が概要に計画を書いても画面のストアには届かないので、取り直してから下書きにする。古い概要のまま保存すると計画が消えるため
  async function startEditing(): Promise<void> {
    await stores.tasks.load()
    draft = task.description
    errorMessage = null
    isEditing = true
    await tick()
    textarea?.focus()
  }

  function cancelEditing(): void {
    isEditing = false
    errorMessage = null
  }

  async function save(): Promise<void> {
    if (isSaving) return
    isSaving = true
    errorMessage = null
    try {
      const updated = await stores.tasks.update(task.id, { description: draft.trim() })
      if (updated) {
        isEditing = false
        return
      }
      // エラーは編集欄の下に出すので、画面上部のバナーとの二重表示を避ける
      errorMessage = stores.tasks.lastError?.message ?? 'プロンプトを保存できませんでした'
      stores.tasks.lastError = null
    } finally {
      isSaving = false
    }
  }

  function onEditorKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      void save()
    } else if (event.key === 'Escape') {
      // 外側の Esc（ペインを閉じる等）に伝わると下書きごと消えるので止める
      event.stopPropagation()
      cancelEditing()
    }
  }
</script>

<section class="task-section" data-testid="task-prompt">
  <div class="title-row">
    <h3>初期プロンプト</h3>
    {#if !isEditing}
      <button type="button" class="task-button small" data-testid="task-prompt-edit" onclick={startEditing}>編集</button>
    {/if}
  </div>

  {#if isEditing}
    <textarea
      bind:this={textarea}
      bind:value={draft}
      rows={editorRows}
      class="editor"
      aria-label="初期プロンプト"
      data-testid="task-prompt-editor"
      disabled={isSaving}
      onkeydown={onEditorKeydown}
    ></textarea>
    {#if errorMessage}
      <p class="task-error">{errorMessage}</p>
    {/if}
    <div class="editor-actions">
      <span class="hint">Markdown 可 · ⌘Enter で保存 · Esc で取り消し</span>
      <button type="button" class="task-button" onclick={cancelEditing} disabled={isSaving}>キャンセル</button>
      <button type="button" class="task-button primary" data-testid="task-prompt-save" onclick={save} disabled={isSaving}>
        {isSaving ? '保存中…' : '保存'}
      </button>
    </div>
  {:else if task.description}
    <div data-testid="task-prompt-view">
      <MarkdownView source={task.description} />
    </div>
  {:else}
    <p class="task-muted">まだ書かれていません。「編集」から書けます。</p>
  {/if}

  {#if attachments.length > 0}
    <ul class="thumbs" aria-label="添付画像">
      {#each attachments as attachment (attachment.id)}
        <li>
          <button type="button" class="thumb" aria-label="拡大: {attachment.fileName}" onclick={() => (zoomed = attachment)}>
            <BlobImage {api} path={pathOf(attachment)} alt={attachment.fileName} />
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

{#if zoomed}
  <ImageLightbox {api} path={pathOf(zoomed)} alt={zoomed.fileName} onClose={() => (zoomed = undefined)} />
{/if}

<style>
  .title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    margin-bottom: var(--space-2);
  }

  /* 共通の h3 余白は見出し単体向けなので、ボタンと並べる行では行側で持つ */
  .title-row :global(h3) {
    margin: 0;
  }

  .title-row .small {
    min-height: auto;
    padding: 0 var(--space-3);
    font-size: var(--font-size-xs);
  }

  .editor {
    box-sizing: border-box;
    width: 100%;
    padding: var(--space-2);
    color: var(--color-text);
    background: var(--color-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font-family: var(--font-mono);
    font-size: var(--font-size-sm);
    line-height: 1.6;
    resize: vertical;
  }

  .editor:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }

  .editor-actions {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-top: var(--space-2);
  }

  .hint {
    margin-right: auto;
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
  }

  .thumbs {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
    margin: var(--space-3) 0 0;
    padding: 0;
    list-style: none;
  }

  .thumb {
    width: var(--card-thumb-height);
    height: var(--card-thumb-height);
    padding: 0;
    overflow: hidden;
    background: var(--color-preview-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    cursor: zoom-in;
  }

  .thumb:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
