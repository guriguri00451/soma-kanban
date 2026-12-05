<script lang="ts">
  import { onMount } from 'svelte'
  import type { ChatDraft } from '../../lib/stores/ai.svelte'
  import { MAX_CHAT_INPUT_LENGTH } from '../board/chat/task-chat.svelte'
  import { modal } from '../board/modal'
  import type { ChatSlotProps } from '../shell/pane-props'
  import DraftList from './DraftList.svelte'
  import { formatTokens, usageTotal, USAGE_UNKNOWN } from './usage'

  let { stores, projectId }: ChatSlotProps = $props()

  // 呼び出し側が projectId を key にして作り直すので、最初の値だけでよい
  // svelte-ignore state_referenced_locally
  const chat = stores.ai.chat(projectId)

  let isConfirmingReset = $state(false)
  let logElement = $state<HTMLElement>()

  // 選んだプリセットが消えていたら先頭へ落とす
  const presetId = $derived(
    stores.ai.presets.some((preset) => preset.id === chat.chosenPresetId) ? chat.chosenPresetId : (stores.ai.presets[0]?.id ?? ''),
  )
  const existingTitles = $derived(
    new Set(stores.tasks.items.filter((task) => task.projectId === projectId).map((task) => task.title)),
  )
  const latestReply = $derived(chat.entries.findLast((entry) => entry.role === 'assistant'))
  const isInputDisabled = $derived(!chat.isLoaded || chat.isBusy)
  const canSend = $derived(!isInputDisabled && presetId !== '' && chat.input.trim() !== '')

  onMount(() => {
    void stores.ai.loadPresets()
    void chat.load()
  })

  $effect(() => {
    void chat.entries.length
    void chat.pendingContent
    if (logElement) logElement.scrollTop = logElement.scrollHeight
  })

  const usageText = (usage: Parameters<typeof usageTotal>[0] | undefined) =>
    usage ? formatTokens(usageTotal(usage)) : USAGE_UNKNOWN

  async function create(entryId: string, targets: ChatDraft[]): Promise<void> {
    await chat.createDrafts(entryId, targets, async (request) => {
      const task = await stores.tasks.create(request)
      // 失敗はこの画面で固定文言を出すので、上部のバナーとの二重表示を避ける
      if (!task) stores.tasks.lastError = null
      return task !== undefined
    })
  }

  function confirmReset(): void {
    isConfirmingReset = false
    void chat.reset()
  }

  function submit(event: Event): void {
    event.preventDefault()
    if (canSend) void chat.send(presetId)
  }

  function onKeydown(event: KeyboardEvent): void {
    // Enter は改行（日本語入力の確定と衝突しないため）
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) submit(event)
  }
</script>

<section class="chat" aria-label="相談 AI" data-testid="chat-slot">
  <header class="toolbar">
    <label class="field">
      <span>使う AI</span>
      <select value={presetId} onchange={(event) => (chat.chosenPresetId = event.currentTarget.value)} disabled={stores.ai.presets.length === 0 || chat.isBusy}>
        {#each stores.ai.presets as preset (preset.id)}
          <option value={preset.id}>{preset.name}</option>
        {/each}
      </select>
    </label>
    <label class="field">
      <input type="checkbox" bind:checked={chat.isCreateWorktree} disabled={chat.isBusy} />
      <span>worktree を作る</span>
    </label>
    <div class="usage" data-testid="chat-usage">
      {#if latestReply}<div>直近 {usageText(latestReply.usage)} tokens</div>{/if}
      <div>会話全体 {formatTokens(chat.totalTokens)} tokens</div>
    </div>
    <button type="button" class="danger" onclick={() => (isConfirmingReset = true)} disabled={isInputDisabled || chat.entries.length === 0} data-testid="chat-reset">
      リセット
    </button>
  </header>

  <div class="log" bind:this={logElement} role="log" aria-live="polite" aria-label="会話">
    {#if chat.loadError}
      <p class="error" role="alert">{chat.loadError}</p>
      <button type="button" onclick={() => void chat.load()}>読み込み直す</button>
    {:else if !chat.isLoaded}
      <p class="hint">読み込み中…</p>
    {:else if chat.entries.length === 0 && chat.pendingContent === null}
      <p class="hint">作りたいものを伝えると、AI がタスク案を出します。</p>
    {/if}
    {#each chat.entries as entry (entry.id)}
      <div class="message {entry.role}" data-testid="chat-entry">
        <span class="content">{entry.content}</span>
        {#if entry.role === 'assistant'}
          <span class="tokens">{entry.usage ? `+${usageText(entry.usage)} tokens` : `使用量: ${USAGE_UNKNOWN}`}</span>
        {/if}
      </div>
      {#if chat.drafts[entry.id]}
        <DraftList
          drafts={chat.drafts[entry.id]!}
          {existingTitles}
          isDisabled={chat.isBusy}
          isCreating={chat.creatingEntryId === entry.id}
          onCreate={(targets) => void create(entry.id, targets)}
        />
      {/if}
    {/each}
    {#if chat.pendingContent !== null}
      <div class="message user"><span class="content">{chat.pendingContent}</span></div>
      <p class="message assistant hint" role="status">AI が考えています…</p>
    {/if}
  </div>

  {#if chat.errorMessage}
    <p class="error" role="alert" data-testid="chat-error">{chat.errorMessage}</p>
  {/if}
  {#if stores.ai.presets.length === 0}
    <p class="hint notice">設定からエージェントのプリセットを追加すると、AI に相談できます。</p>
  {/if}

  <form class="composer" onsubmit={submit}>
    <textarea
      bind:value={chat.input}
      rows="3"
      maxlength={MAX_CHAT_INPUT_LENGTH}
      placeholder="作りたいものを伝えてください（Ctrl/Cmd+Enter で送信）"
      aria-label="AI へのメッセージ"
      disabled={isInputDisabled}
      onkeydown={onKeydown}
    ></textarea>
    <button type="submit" class="primary" disabled={!canSend} data-testid="chat-send">
      {chat.pendingContent === null ? '送信' : '送信中…'}
    </button>
  </form>
</section>

{#if isConfirmingReset}
  <div class="overlay">
    <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="chat-reset-title" aria-describedby="chat-reset-body" use:modal={{ onClose: () => (isConfirmingReset = false) }}>
      <h3 id="chat-reset-title">会話をリセットしますか？</h3>
      <p id="chat-reset-body">このプロジェクトの相談の履歴を空にします。作ったタスクは消えません。</p>
      <div class="actions">
        <button type="button" onclick={() => (isConfirmingReset = false)} data-autofocus>やめる</button>
        <button type="button" class="danger" onclick={confirmReset} data-testid="chat-reset-confirm">リセットする</button>
      </div>
    </div>
  </div>
{/if}

<style>
  /* 伸びるのは会話欄だけ。案が増えても入力欄が枠の外へ押し出されないようにする */
  .chat {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-3);
    padding: var(--space-2) var(--space-4);
    border-bottom: var(--border-width) solid var(--color-border);
  }

  .field {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    min-width: 0;
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .usage {
    margin-left: auto;
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
    text-align: right;
  }

  .log {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: var(--space-3);
    min-height: 0;
    padding: var(--space-4);
    overflow-y: auto;
  }

  /* 縮むと中身が重なって読めなくなるので、あふれた分はスクロールさせる */
  .log > :global(*) {
    flex-shrink: 0;
  }

  .message {
    display: flex;
    align-self: flex-start;
    flex-direction: column;
    gap: var(--space-1);
    max-width: 85%;
    margin: 0;
    padding: var(--space-2) var(--space-3);
    background: var(--color-surface-sunken);
    border-radius: var(--radius-lg);
    overflow-wrap: anywhere;
  }

  .message.user {
    align-self: flex-end;
    color: var(--color-accent-text);
    background: var(--color-accent);
  }

  .content {
    white-space: pre-wrap;
  }

  .tokens {
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
  }

  .hint {
    margin: 0;
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
  }

  .notice {
    padding: 0 var(--space-4);
  }

  .composer {
    display: flex;
    align-items: flex-end;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
    border-top: var(--border-width) solid var(--color-border);
  }

  textarea,
  select {
    min-width: 0;
    padding: var(--space-2);
    color: var(--color-text);
    background: var(--color-bg);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: var(--font-size-sm);
  }

  textarea {
    flex: 1;
    resize: none;
  }

  button {
    min-height: 2rem;
    padding: var(--space-1) var(--space-3);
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

  button.danger {
    color: var(--color-danger);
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

  .error {
    margin: 0;
    padding: var(--space-2) var(--space-4);
    color: var(--color-danger);
    background: var(--color-danger-bg);
    font-size: var(--font-size-sm);
    overflow-wrap: anywhere;
  }

  .overlay {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: grid;
    place-items: center;
    padding: var(--space-4);
    background: var(--color-overlay);
  }

  .dialog {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    width: min(var(--dialog-width), 100%);
    padding: var(--space-4);
    background: var(--color-surface);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-md);
  }

  .dialog h3,
  .dialog p {
    margin: 0;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--space-2);
  }
</style>
