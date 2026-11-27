<script lang="ts">
  import { onMount } from 'svelte'
  import { Terminal } from '@xterm/xterm'
  import { FitAddon } from '@xterm/addon-fit'
  import { WebglAddon } from '@xterm/addon-webgl'
  import '@xterm/xterm/css/xterm.css'
  import { PTY_SIZE_MAX, PTY_SIZE_MIN, type Session } from '@soma-kanban/shared'
  import type { WsClient } from '../../lib/api/ws'
  import { splitInput } from './input'
  import { readTerminalFont, readTerminalTheme, watchThemeChanges } from './theme'

  interface Props {
    sessionId: string
    ws: WsClient
    /** false の間（タブの裏など）は fit しない。幅 0 のまま fit すると 1 列に潰れるため */
    active?: boolean
    /** 状態と終了コードの表示用。省略時は常に入力できるものとして扱う */
    session?: Session
    /** aria-label 用。省略時は sessionId */
    label?: string
    onRestart?: () => void
  }

  let { sessionId, ws, active = true, session, label, onRestart }: Props = $props()

  /** ResizeObserver はドラッグ中に連発するので、まとめてから fit する */
  const FIT_DEBOUNCE_MS = 100
  const HINT_TEXT = 'Esc のあと Tab でターミナルから抜けられます'
  const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'])

  let host: HTMLDivElement
  let terminal: Terminal | undefined
  let fitAddon: FitAddon | undefined
  let fitTimer: ReturnType<typeof setTimeout> | undefined
  let lastSentSize: { cols: number; rows: number } | undefined

  const isEnded = $derived(session?.status === 'exited' || session?.status === 'orphaned')
  const hintId = $derived(`terminal-hint-${sessionId}`)
  const endedMessage = $derived(
    session?.status === 'exited' ? `終了しました（終了コード ${session.exitCode}）` : 'プロセスが失われました（orphaned）',
  )

  const clampSize = (value: number): number => Math.min(PTY_SIZE_MAX, Math.max(PTY_SIZE_MIN, Math.trunc(value)))

  function sendSize(cols: number, rows: number): void {
    if (!Number.isFinite(cols) || !Number.isFinite(rows) || isEnded) return
    const next = { cols: clampSize(cols), rows: clampSize(rows) }
    if (lastSentSize?.cols === next.cols && lastSentSize.rows === next.rows) return
    lastSentSize = next
    ws.send({ type: 'pty:resize', sessionId, ...next })
  }

  function isVisible(): boolean {
    return active && host.clientWidth > 0 && host.clientHeight > 0
  }

  function fitNow(): void {
    if (!terminal || !fitAddon || !isVisible()) return
    fitAddon.fit()
    // fit() はサイズが変わらないと onResize を出さない。初回に PTY の既定サイズと食い違わないよう明示して送る
    sendSize(terminal.cols, terminal.rows)
  }

  function scheduleFit(): void {
    if (fitTimer !== undefined) clearTimeout(fitTimer)
    fitTimer = setTimeout(() => {
      fitTimer = undefined
      fitNow()
    }, FIT_DEBOUNCE_MS)
  }

  // 非表示から戻ったとき、裏にいる間に親が変わっていても追従させる
  $effect(() => {
    if (active) scheduleFit()
  })

  /**
   * DOM レンダラーは行間ぶんだけブロック文字（Claude のマスコットなど）に隙間ができる。
   * WebGL レンダラーはそれらをセルいっぱいに自前描画するので崩れない。使えない環境では DOM のまま動かす
   */
  function enableGlyphRenderer(term: Terminal): void {
    try {
      const webgl = new WebglAddon()
      // GPU コンテキストを失ったら DOM 描画へ戻す（戻さないと画面が固まる）
      webgl.onContextLoss(() => webgl.dispose())
      term.loadAddon(webgl)
    } catch (error) {
      console.warn('WebGL renderer unavailable, falling back to DOM:', error instanceof Error ? error.message : error)
    }
  }

  onMount(() => {
    const font = readTerminalFont()
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: font.fontFamily,
      fontSize: font.fontSize,
      lineHeight: font.lineHeight,
      scrollback: font.scrollback,
      theme: readTerminalTheme(),
      // OSC 8 のリンクは既定だと確認ダイアログ経由で window.open する。出力は信用できないので何もしない
      linkHandler: { activate: () => {}, allowNonHttpProtocols: false },
    })
    const fit = new FitAddon()
    terminal = term
    fitAddon = fit
    term.loadAddon(fit)
    term.open(host)
    enableGlyphRenderer(term)

    let isEscapePending = false
    // xterm は Tab を端末へ送ってしまいフォーカスが抜けられない。Esc → Tab のときだけブラウザの既定動作に任せる
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      if (event.key === 'Tab' && isEscapePending) {
        isEscapePending = false
        return false
      }
      if (event.key === 'Escape') isEscapePending = true
      else if (!MODIFIER_KEYS.has(event.key)) isEscapePending = false
      // タブ切り替え（TerminalPanel の Alt+←/→）を端末が食べないようにする
      if (event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        return false
      }
      return true
    })

    const disposables = [
      term.onData((data) => {
        if (isEnded) return
        for (const chunk of splitInput(data)) ws.send({ type: 'pty:input', sessionId, data: chunk })
      }),
      term.onResize(({ cols, rows }) => sendSize(cols, rows)),
    ]

    const offMessage = ws.on((message) => {
      if (message.type === 'pty:data' && message.sessionId === sessionId) term.write(message.data)
    })

    // サーバは subscribe 直後に全出力を replay し直す。再接続では画面を空にしてから受け直さないと二重に描かれる
    let isResyncNeeded = false
    const offStatus = ws.onStatus((status) => {
      if (status !== 'open') {
        isResyncNeeded = true
        return
      }
      if (!isResyncNeeded) return
      isResyncNeeded = false
      term.reset()
      ws.subscribe(sessionId)
    })

    ws.subscribe(sessionId)

    const stopWatchingTheme = watchThemeChanges(() => {
      term.options.theme = readTerminalTheme()
    })

    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(scheduleFit)
      observer.observe(host)
    }
    fitNow()

    return () => {
      if (fitTimer !== undefined) clearTimeout(fitTimer)
      fitTimer = undefined
      observer?.disconnect()
      stopWatchingTheme()
      offStatus()
      offMessage()
      for (const disposable of disposables) disposable.dispose()
      ws.unsubscribe(sessionId)
      term.dispose()
      terminal = undefined
      fitAddon = undefined
    }
  })
</script>

<div class="pane" role="region" aria-label="ターミナル: {label ?? sessionId}" aria-describedby={hintId}>
  <div class="screen">
    <div class="host" bind:this={host}></div>
  </div>
  <div class="footer">
    {#if isEnded}
      <span class="ended" class:is-failure={session?.status !== 'exited' || session.exitCode !== 0} role="status"><span aria-hidden="true">■</span> {endedMessage}</span>
      {#if onRestart}
        <button type="button" class="restart" onclick={onRestart}>再起動</button>
      {/if}
    {/if}
    <span class="hint" id={hintId} title={HINT_TEXT}>{HINT_TEXT}</span>
  </div>
</div>

<style>
  .pane {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    background: var(--terminal-background);
    border: var(--border-width) solid var(--color-border);
    border-radius: var(--radius-md);
    overflow: hidden;
  }

  .pane:focus-within {
    border-color: var(--color-focus-ring);
  }

  .screen {
    position: relative;
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  /* 絶対配置にして、中身（xterm の行数ぶんの高さ）が親を押し広げないようにする。fit は親の大きさだけを見る */
  .host {
    position: absolute;
    inset: var(--space-2);
  }

  .footer {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-1) var(--space-3);
    background: var(--color-surface-sunken);
    border-top: var(--border-width) solid var(--color-border);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    min-width: 0;
  }

  .hint {
    margin-left: auto;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }

  /* 幅が足りないときは hint だけが縮む。終了コードと再起動ボタンは常に全部見せる */
  .ended {
    flex-shrink: 0;
    color: var(--color-status-exited);
    font-weight: var(--font-weight-bold);
    white-space: nowrap;
  }

  .ended.is-failure {
    color: var(--color-status-failed);
  }

  .restart {
    flex-shrink: 0;
    white-space: nowrap;
    padding: 0 var(--space-3);
    font: inherit;
    line-height: 1.8;
    color: var(--color-accent-text);
    background: var(--color-accent);
    border: var(--border-width) solid var(--color-accent);
    border-radius: var(--radius-sm);
    cursor: pointer;
  }

  .restart:hover {
    filter: brightness(1.1);
  }

  .restart:focus-visible {
    outline: var(--focus-ring-width) solid var(--color-focus-ring);
    outline-offset: var(--focus-ring-offset);
  }
</style>
