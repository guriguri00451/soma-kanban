<script lang="ts">
  import type { CreateTaskRequest, Project } from '@soma-kanban/shared'
  import type { ApiClient } from '../../lib/api/client'
  import type { AiStore } from '../../lib/stores/ai.svelte'
  import type { AttachmentsStore, PendingAttachment } from '../../lib/stores/attachments.svelte'
  import AttachmentField from './attachments/AttachmentField.svelte'
  import ChatPanel from './chat/ChatPanel.svelte'
  import type { DraftCreator } from './chat/task-chat.svelte'
  import { modal } from './modal'

  export type SubmitResult = { ok: true } | { ok: false; message: string }

  interface Props {
    projects: Project[]
    /** 絞り込み中ならそのプロジェクト。無ければ先頭のプロジェクトを選ぶ */
    initialProjectId: string | null
    /** files は添付する画像。タスク ID が要るので、作成後に親が送る（添付が無いときは渡さない） */
    onSubmit: (request: CreateTaskRequest, files?: PendingAttachment[]) => Promise<SubmitResult>
    /** 渡されたときだけ画像の添付欄を出す */
    attachments?: { api: ApiClient; store: AttachmentsStore }
    /** 渡されたときだけ「AIと相談」を出す。手入力だけでも使える */
    ai?: AiStore
    /** チャットの下書きを 1 件作る。onSubmit と違い、成功してもダイアログを閉じない */
    createDraftTask?: DraftCreator
    onClose: () => void
  }

  let { projects, initialProjectId, onSubmit, attachments, ai, createDraftTask, onClose }: Props = $props()

  // 初期値としてだけ使う（開いた後に絞り込みが変わっても入力中の選択を動かさない）
  // svelte-ignore state_referenced_locally
  let projectId = $state(initialProjectId ?? projects[0]?.id ?? '')
  let title = $state('')
  let description = $state('')
  let createWorktree = $state(true)
  let attachedFiles = $state<PendingAttachment[]>([])
  let isSubmitting = $state(false)
  let errorMessage = $state<string | null>(null)

  async function submit(event?: Event): Promise<void> {
    event?.preventDefault()
    // 送信中の Enter 連打や Ctrl+Enter でも二重に作らない（disabled だけでは key イベントを止められない）
    if (isSubmitting) return
    const trimmedTitle = title.trim()
    if (projectId === '') {
      errorMessage = 'プロジェクトを選んでください'
      return
    }
    if (trimmedTitle === '') {
      errorMessage = 'タイトルを入力してください'
      return
    }
    isSubmitting = true
    errorMessage = null
    try {
      const trimmedDescription = description.trim()
      const request: CreateTaskRequest = {
        projectId,
        title: trimmedTitle,
        description: trimmedDescription === '' ? undefined : trimmedDescription,
        createWorktree,
      }
      const result = await (attachedFiles.length > 0 ? onSubmit(request, [...attachedFiles]) : onSubmit(request))
      // 失敗時は閉じず、入力を残したままエラーだけ見せる
      if (!result.ok) errorMessage = result.message
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error)
    } finally {
      isSubmitting = false
    }
  }

  function onDescriptionKeydown(event: KeyboardEvent): void {
    // 説明は複数行なので Enter は改行。送信は Ctrl/Cmd+Enter
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) void submit(event)
  }
</script>

<div class="backdrop" role="presentation">
  <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="new-task-title" use:modal={{ onClose }}>
    <h2 id="new-task-title">新規タスク</h2>

    {#if ai && createDraftTask}
      <!-- form の外に置く: チャット内の Enter や送信ボタンが手入力の作成にならないようにする -->
      <details class="chat-toggle">
        <summary>AIと相談</summary>
        {#if projectId !== ''}
          <!-- key: プロジェクトを変えたら会話を持ち越さない（別リポジトリの文脈になるため） -->
          {#key projectId}
            <ChatPanel {ai} {projectId} {createWorktree} createTask={createDraftTask} onAllCreated={onClose} />
          {/key}
        {:else}
          <p class="hint">プロジェクトを選ぶと AI に相談できます。</p>
        {/if}
      </details>
      <p class="divider">または手入力で作成</p>
    {/if}

    <form onsubmit={submit}>
      <label>
        <span>プロジェクト</span>
        <select bind:value={projectId} disabled={projects.length === 0}>
          {#each projects as project (project.id)}
            <option value={project.id}>{project.name}</option>
          {/each}
        </select>
      </label>

      <label>
        <span>タイトル <em>（必須）</em></span>
        <input type="text" bind:value={title} required data-autofocus autocomplete="off" />
      </label>

      <label>
        <span>説明</span>
        <textarea bind:value={description} rows="4" onkeydown={onDescriptionKeydown}></textarea>
      </label>

      {#if attachments}
        <AttachmentField api={attachments.api} store={attachments.store} bind:files={attachedFiles} />
      {/if}

      <label class="check">
        <input type="checkbox" bind:checked={createWorktree} />
        <span>worktree を作る</span>
      </label>

      {#if errorMessage}
        <p class="error" role="alert">{errorMessage}</p>
      {/if}

      <div class="buttons">
        <button type="button" onclick={onClose}>キャンセル</button>
        <button type="submit" class="primary" disabled={isSubmitting}>
          {isSubmitting ? '作成中…' : '作成'}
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

  .chat-toggle {
    padding: var(--space-3);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
  }

  .chat-toggle summary {
    margin-bottom: var(--space-2);
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  .chat-toggle:not([open]) summary {
    margin-bottom: 0;
  }

  .hint,
  .divider {
    margin: 0;
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  .divider {
    margin: var(--space-3) 0;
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

  label.check {
    flex-direction: row;
    align-items: center;
    gap: var(--space-2);
    color: var(--color-text);
  }

  input[type='text'],
  textarea,
  select {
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
  select:focus-visible,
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
