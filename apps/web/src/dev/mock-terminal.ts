import type { ClientMessage, ServerMessage } from '@soma-kanban/shared'

/**
 * ?mock 用の擬似 PTY。subscribe されたらサンプル出力（と、それまでのエコー）を `pty:data` で返し、
 * `pty:input` はエコーする。本物のサーバと同じく、subscribe のたびに全出力を replay し直す。
 */
const ESC = '\x1b['
const PROMPT = `${ESC}1;32muser@mock${ESC}0m:${ESC}1;34m~/space-shooter${ESC}0m$ `

function sampleOutput(): string {
  const lines: string[] = []
  lines.push(`${PROMPT}claude`)
  lines.push(`${ESC}1mWelcome to the mock terminal${ESC}0m  ${ESC}2m(?mock の擬似出力です)${ESC}0m`)
  lines.push('')
  lines.push('ANSI 16 色:')
  lines.push(
    Array.from({ length: 8 }, (_, i) => `${ESC}${40 + i}m  ${ESC}0m`).join('') +
      '  ' +
      Array.from({ length: 8 }, (_, i) => `${ESC}${100 + i}m  ${ESC}0m`).join(''),
  )
  lines.push(
    ['31', '32', '33', '34', '35', '36', '1;31', '1;32', '4;33', '7;36'].map((code) => `${ESC}${code}msample${ESC}0m`).join(' '),
  )
  lines.push(`256 色: ${[196, 208, 226, 46, 51, 21, 201].map((n) => `${ESC}38;5;${n}m■${ESC}0m`).join('')}  truecolor: ${ESC}38;2;255;128;0mオレンジ${ESC}0m`)
  lines.push('日本語の表示: 敵の弾幕パターンを追加します。全角と半角 abc ｱｲｳ が揃って表示されること 🎮')
  lines.push(
    'https://example.com/' + 'a-very-long-line-that-should-wrap-at-the-right-edge-of-the-terminal-without-overflowing-'.repeat(3),
  )
  lines.push(`${ESC}33m⚠${ESC}0m 警告の例  ${ESC}31m✖${ESC}0m エラーの例  ${ESC}32m✔${ESC}0m 成功の例`)
  lines.push('カーソル移動: [XXXXX]' + `${ESC}7D${ESC}32mOK${ESC}0m` + `${ESC}5C|`)
  // \r で同じ行を書き直す進捗バー。最後の 100% が残る
  const bar = (percent: number) => `ビルド中 [${'█'.repeat(percent / 5)}${'░'.repeat(20 - percent / 5)}] ${String(percent).padStart(3)}%`
  lines.push([0, 25, 50, 75, 100].map(bar).join('\r'))
  lines.push(`${PROMPT}`)
  return lines.join('\r\n')
}

export interface MockTerminal {
  handle(message: ClientMessage, reply: (message: ServerMessage) => void): void
}

export function createMockTerminal(): MockTerminal {
  // セッションごとの出力履歴。再接続の replay に使う
  const history = new Map<string, string>()

  const append = (sessionId: string, data: string): string => {
    history.set(sessionId, (history.get(sessionId) ?? sampleOutput()) + data)
    return data
  }

  return {
    handle(message, reply) {
      if (message.type === 'pty:subscribe') {
        const replay = history.get(message.sessionId) ?? sampleOutput()
        history.set(message.sessionId, replay)
        reply({ type: 'pty:data', sessionId: message.sessionId, data: replay })
        return
      }
      if (message.type !== 'pty:input') return
      // Enter は改行してプロンプトを出し直す。Backspace は 1 文字消す。それ以外はそのままエコー
      const echoed = message.data
        .replace(/\r/g, `\r\n${PROMPT}`)
        .replace(/\x7f/g, '\b \b')
      reply({ type: 'pty:data', sessionId: message.sessionId, data: append(message.sessionId, echoed) })
    },
  }
}
