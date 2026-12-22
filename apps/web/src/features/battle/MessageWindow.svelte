<script lang="ts">
  import { onMount } from 'svelte'
  import { textLength, typedText } from './battle-events'

  export interface BattleMessage {
    id: number
    text: string
    /** 利用者の操作への返事。順番待ちさせず、いま打っている文を飛ばして先に出す */
    isReply?: boolean
  }

  interface Props {
    messages: readonly BattleMessage[]
  }

  let { messages }: Props = $props()

  const CHAR_INTERVAL_MS = 40
  /** 1 文を打ち終えてから次の文へ進むまでの待ち（tick 数） */
  const HOLD_TICKS = 18
  /** 溜まりすぎたら途中を飛ばして最新へ。古い出来事を延々と読ませないため */
  const MAX_BACKLOG = 3

  let cursor = $state(0)
  let visibleCount = $state(0)
  let holdTicks = 0

  const current = $derived(messages[cursor])
  const previous = $derived(cursor > 0 ? messages[cursor - 1] : undefined)
  const isTyping = $derived(current !== undefined && visibleCount < textLength(current.text))

  function advance(): void {
    cursor += 1
    visibleCount = 0
    holdTicks = 0
  }

  function tick(): void {
    const latest = messages.at(-1)
    if (latest?.isReply && cursor < messages.length - 1) {
      cursor = messages.length - 1
      visibleCount = 0
      holdTicks = 0
      return
    }
    if (messages.length - 1 - cursor > MAX_BACKLOG) {
      cursor = messages.length - 1
      visibleCount = 0
      holdTicks = 0
      return
    }
    if (!current) return
    if (isTyping) {
      visibleCount += 1
      return
    }
    holdTicks += 1
    if (holdTicks >= HOLD_TICKS && cursor < messages.length - 1) advance()
  }

  // クリックで「いま打っている文を一気に出す → 次の文へ」。RPG のメッセージ送りと同じ操作感にする
  function skip(): void {
    if (!current) return
    if (isTyping) visibleCount = textLength(current.text)
    else if (cursor < messages.length - 1) advance()
  }

  onMount(() => {
    const timer = setInterval(tick, CHAR_INTERVAL_MS)
    return () => clearInterval(timer)
  })
</script>

<!-- 画面読み上げには打ち終わった全文を渡す。1 文字ずつの更新を読ませないため、見た目の方は aria-hidden -->
<!-- 文送りはマウス補助。キーボードの人はコマンドを直接使えるので、フォーカス対象にはしない -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<div class="message" role="log" data-testid="battle-message" onclick={skip}>
  <p class="sr-only" aria-live="polite">{current?.text ?? ''}</p>
  <p class="line previous" aria-hidden="true">{previous?.text ?? ''}</p>
  <p class="line current" aria-hidden="true" data-testid="battle-message-current">
    {current ? typedText(current.text, visibleCount) : ''}{#if isTyping}<span class="caret">▮</span>{:else if current && cursor < messages.length - 1}<span class="more">▼</span>{/if}
  </p>
</div>

<style>
  .message {
    min-height: calc(var(--battle-message-lines) * 1.6em + var(--space-4));
    padding: var(--space-2) var(--space-4);
    background: var(--window-bg);
    box-shadow: var(--window-frame);
    border-radius: var(--radius-md);
    color: var(--color-text);
    text-shadow: var(--text-shadow);
    cursor: pointer;
  }

  .line {
    margin: 0;
    min-height: 1.6em;
    line-height: 1.6;
    overflow-wrap: anywhere;
  }

  .previous {
    color: var(--color-text-muted);
  }

  .caret,
  .more {
    margin-inline-start: var(--space-1);
    color: var(--color-accent);
  }

  .more {
    animation: blink var(--battle-blink-duration) steps(2, start) infinite;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  @keyframes blink {
    to {
      visibility: hidden;
    }
  }
</style>
