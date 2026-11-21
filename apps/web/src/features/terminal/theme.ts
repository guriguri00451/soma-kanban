import type { ITheme } from '@xterm/xterm'

const FALLBACK_FONT_SIZE = 13
const FALLBACK_LINE_HEIGHT = 1.2
const FALLBACK_SCROLLBACK = 5000

function cssVar(style: CSSStyleDeclaration, name: string): string | undefined {
  const value = style.getPropertyValue(name).trim()
  return value === '' ? undefined : value
}

const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const

/**
 * 色は tokens.css の `--terminal-*` から実行時に読む。xterm は canvas/DOM に直接色を
 * 描くので CSS の継承が効かず、テーマの切り替えのたびに作り直して渡す必要がある。
 * 変数が未定義の項目は undefined のままにして、xterm の既定色に任せる。
 */
export function readTerminalTheme(root: HTMLElement = document.documentElement): ITheme {
  const style = getComputedStyle(root)
  const v = (name: string) => cssVar(style, `--terminal-${name}`)
  return {
    background: v('background'),
    foreground: v('foreground'),
    cursor: v('cursor'),
    cursorAccent: v('cursor-accent'),
    selectionBackground: v('selection'),
    black: v('black'),
    red: v('red'),
    green: v('green'),
    yellow: v('yellow'),
    blue: v('blue'),
    magenta: v('magenta'),
    cyan: v('cyan'),
    white: v('white'),
    brightBlack: v('bright-black'),
    brightRed: v('bright-red'),
    brightGreen: v('bright-green'),
    brightYellow: v('bright-yellow'),
    brightBlue: v('bright-blue'),
    brightMagenta: v('bright-magenta'),
    brightCyan: v('bright-cyan'),
    brightWhite: v('bright-white'),
  }
}

export interface TerminalFontOptions {
  fontFamily: string | undefined
  fontSize: number
  lineHeight: number
  scrollback: number
}

export function readTerminalFont(root: HTMLElement = document.documentElement): TerminalFontOptions {
  const style = getComputedStyle(root)
  const number = (name: string, fallback: number) => {
    const parsed = Number.parseFloat(cssVar(style, name) ?? '')
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
  }
  return {
    fontFamily: cssVar(style, '--font-mono'),
    fontSize: number('--terminal-font-size', FALLBACK_FONT_SIZE),
    lineHeight: number('--terminal-line-height', FALLBACK_LINE_HEIGHT),
    scrollback: Math.trunc(number('--terminal-scrollback', FALLBACK_SCROLLBACK)),
  }
}

/** `prefers-color-scheme` と `<html data-theme>` の変化を購読する。解除関数を返す */
export function watchThemeChanges(onChange: () => void): () => void {
  const cleanups: Array<() => void> = []

  if (typeof matchMedia === 'function') {
    const query = matchMedia('(prefers-color-scheme: dark)')
    query.addEventListener('change', onChange)
    cleanups.push(() => query.removeEventListener('change', onChange))
  }
  if (typeof MutationObserver === 'function') {
    const observer = new MutationObserver(onChange)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] })
    cleanups.push(() => observer.disconnect())
  }
  return () => cleanups.forEach((cleanup) => cleanup())
}
