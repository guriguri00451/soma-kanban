<script lang="ts">
  import { PLAN_START_MARKER, type Task, type UpdateTaskRequest } from '@soma-kanban/shared'
  import type { ApiClient } from '../../lib/api/client'
  import type { AttachmentsStore } from '../../lib/stores/attachments.svelte'
  import AttachmentField from './attachments/AttachmentField.svelte'
  import { modal } from './modal'
  import type { SubmitResult } from './NewTaskDialog.svelte'

  interface Props {
    task: Task
    onSubmit: (request: UpdateTaskRequest) => Promise<SubmitResult>
    /** 渡されたときだけ画像の添付欄を出す。追加・削除は保存を待たず即時に反映する */
    attachments?: { api: ApiClient; store: AttachmentsStore }
    onClose: () => void
  }

  let { task, onSubmit, attachments, onClose }: Props = $props()

  // 開いた時点の値を初期値にする（編集中に WS 等で task が更新されても入力を上書きしない）
  // svelte-ignore state_referenced_locally
  let title = $state(task.title)
  // svelte-ignore state_referenced_locally
  let description = $state(task.description)
  // 親が計画欄を書いた概要は長いので、人が計画を読んで直せる高さにする
  const PLAIN_DESCRIPTION_ROWS = 4
  const PLAN_DESCRIPTION_ROWS = 16
  // svelte-ignore state_referenced_locally
  const hasPlan = task.description.includes(PLAN_START_MARKER)
  let isSubmitting = $state(false)
  let errorMessage = $state<string | null>(null)

  async function submit(event?: Event): Promise<void> {
    event?.preventDefault()
    if (isSubmitting) return
    const trimmedTitle = title.trim()
    if (trimmedTitle === '') {
      errorMessage = 'タイトルを入力してください'
      return
    }
    isSubmitting = true
    errorMessage = null
    try {
      // 空文字を送って説明を消せるようにする（undefined だと「変更なし」になる）
      const result = await onSubmit({ title: trimmedTitle, description: description.trim() })
      if (!result.ok) errorMessage = result.message
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error)
    } finally {
      isSubmitting = false
    }
  }

  function onDescriptionKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void submit(event)
  }
</script>

<div class="backdrop" role="presentation">
  <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="edit-task-title" use:modal={{ onClose }}>
    <h2 id="edit-task-title">タスクを編集</h2>

    <form onsubmit={submit}>
      <label>
        <span>タイトル <em>（必須）</em></span>
        <input type="text" bind:value={title} required data-autofocus autocomplete="off" />
      </label>

      <label>
        <span>説明</span>
        <textarea bind:value={description} rows={hasPlan ? PLAN_DESCRIPTION_ROWS : PLAIN_DESCRIPTION_ROWS} onkeydown={onDescriptionKeydown}></textarea>
        {#if hasPlan}
          <small>&lt;!-- plan:start --&gt; と &lt;!-- plan:end --&gt; の間が親の計画。中身は自由に直せます。目印は消さないでください</small>
        {/if}
      </label>

      {#if attachments}
        <AttachmentField api={attachments.api} store={attachments.store} taskId={task.id} />
      {/if}

      {#if errorMessage}
        <p class="error" role="alert">{errorMessage}</p>
      {/if}

      <div class="buttons">
        <button type="button" onclick={onClose}>キャンセル</button>
        <button type="submit" class="primary" disabled={isSubmitting}>
          {isSubmitting ? '保存中…' : '保存'}
        </button>
      </div>
    </form>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    display: grid;
    place-items: center;
    background: var(--color-overlay);
    z-index: var(--z-modal);
  }

  .dialog {
    width: min(var(--dialog-width), calc(100vw - var(--space-5) * 2));
    max-height: calc(100vh - var(--space-5) * 2);
    overflow-y: auto;
    padding: var(--space-5);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-md);
  }

  h2 {
    margin: 0 0 var(--space-4);
    font-size: var(--font-size-lg);
  }

  form {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  label {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  label em {
    font-style: normal;
    color: var(--color-danger);
  }

  input[type='text'],
  textarea {
    padding: var(--space-2);
    color: var(--color-text);
    background: var(--color-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-md);
  }

  textarea {
    resize: vertical;
  }

  input:focus-visible,
  textarea:focus-visible,
  button:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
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

  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-2);
  }

  button {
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

  button.primary {
    color: var(--color-accent-text);
    background: var(--color-accent);
    border-color: var(--color-accent);
  }

  button:disabled {
    opacity: 0.6;
    cursor: progress;
  }
</style>
