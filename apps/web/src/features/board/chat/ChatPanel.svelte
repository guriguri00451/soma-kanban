<script lang="ts">
  import { onMount } from 'svelte'
  import type { CreateTaskRequest } from '@soma-kanban/shared'
  import type { AiStore } from '../../../lib/stores/ai.svelte'
  import DraftCards from './DraftCards.svelte'
  import { MAX_CHAT_INPUT_LENGTH, TaskChat, type DraftCreator } from './task-chat.svelte'

  interface Props {
    ai: AiStore
    projectId: string
    createWorktree: boolean
    createTask: DraftCreator
    /** 下書きを全部作り終えたとき（ダイアログを閉じる合図） */
    onAllCreated: () => void
    /** Compose のように縦に余裕がある場所では、会話欄を高さいっぱいに広げる */
    isFill?: boolean
  }

  let { ai, projectId, createWorktree, createTask, onAllCreated, isFill = false }: Props = $props()

  const chat = new TaskChat()
  let input = $state('')
  // 選択が空のままなら先頭を使う。プリセットが消えても壊れないよう $derived で解決する
  let chosenPresetId = $state('')
  const presetId = $derived(ai.presets.some((p) => p.id === chosenPresetId) ? chosenPresetId : (ai.presets[0]?.id ?? ''))
  let messagesElement = $state<HTMLElement>()

  onMount(() => {
    void ai.loadPresets()
  })

  // 新しい発言や送信中表示が出たら末尾へ。長い会話で入力欄が見えなくならないようにする
  $effect(() => {
    void chat.messages.length
    void chat.isSending
    if (messagesElement) messagesElement.scrollTop = messagesElement.scrollHeight
  })

  async function send(): Promise<void> {
    if (presetId === '' || input.trim() === '') return
    const text = input
    input = ''
    const isSent = await chat.send(text, (messages) => ai.taskChat(projectId, presetId, messages))
    if (!isSent) input = text
  }

  async function createSelected(): Promise<void> {
    const result = await chat.createSelected({ projectId, createWorktree } satisfies Pick<CreateTaskRequest, 'projectId' | 'createWorktree'>, createTask)
    if (result.failed === 0 && result.created > 0) onAllCreated()
  }

  function onKeydown(event: KeyboardEvent): void {
    // Enter は改行（日本語入力の確定と衝突しないため）。送信は Ctrl/Cmd+Enter
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
      event.preventDefault()
      void send()
    }
  }
</script>

<section class="chat" class:fill={isFill} aria-label="AIと相談">
  <label class="preset">
    <span>使う AI</span>
    <select value={presetId} onchange={(event) => (chosenPresetId = event.currentTarget.value)} disabled={ai.presets.length === 0 || chat.isSending}>
      {#each ai.presets as preset (preset.id)}
        <option value={preset.id}>{preset.name}</option>
      {/each}
    </select>
  </label>
  {#if ai.presets.length === 0}
    <p class="hint">設定からエージェントのプリセットを追加すると、AI に相談できます。</p>
  {/if}

  <div class="messages" bind:this={messagesElement} role="log" aria-live="polite" aria-label="会話">
    {#each chat.messages as message, index (index)}
      <p class="message {message.role}">{message.content}</p>
    {/each}
    {#if chat.isSending}
      <p class="message assistant pending" role="status">AI が考えています…</p>
    {/if}
  </div>

  <div class="composer">
    <textarea
      bind:value={input}
      rows="2"
      maxlength={MAX_CHAT_INPUT_LENGTH}
      placeholder="作りたいものを伝えてください（Ctrl/Cmd+Enter で送信）"
      aria-label="AI へのメッセージ"
      disabled={chat.isSending}
      onkeydown={onKeydown}
    ></textarea>
    <button type="button" class="primary" onclick={send} disabled={chat.isSending || presetId === '' || input.trim() === ''}>
      {chat.isSending ? '送信中…' : '送信'}
    </button>
  </div>

  {#if chat.drafts.length > 0}
    <DraftCards drafts={chat.drafts} isDisabled={chat.isCreating} />
    <div class="create">
      <button type="button" class="primary" onclick={createSelected} disabled={chat.isCreating || chat.selectedCount === 0}>
        {chat.isCreating ? '作成中…' : `選んだ ${chat.selectedCount} 件を作成`}
      </button>
    </div>
  {/if}

  {#if chat.errorMessage}
    <p class="error" role="alert">{chat.errorMessage}</p>
  {/if}
</section>

<style>
  .chat {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    min-width: 0;
  }

  .chat.fill {
    flex: 1;
    min-height: 0;
  }

  .chat.fill .messages {
    flex: 1;
    max-height: none;
    min-height: 6rem;
  }

  .preset {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  .hint {
    margin: 0;
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  .messages {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    max-height: 14rem;
    overflow-y: auto;
    min-width: 0;
  }

  .messages:empty {
    display: none;
  }

  .message {
    margin: 0;
    max-width: 90%;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-md);
    font-size: var(--font-size-md);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .message.user {
    align-self: flex-end;
    color: var(--color-accent-text);
    background: var(--color-accent);
  }

  .message.assistant {
    align-self: flex-start;
    background: var(--color-surface-sunken);
  }

  .message.pending {
    color: var(--color-text-muted);
  }

  .composer {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }

  textarea,
  select {
    width: 100%;
    min-width: 0;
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

  .create {
    display: flex;
    justify-content: flex-end;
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

  button {
    align-self: flex-end;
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
    cursor: not-allowed;
  }

  textarea:focus-visible,
  select:focus-visible,
  button:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
