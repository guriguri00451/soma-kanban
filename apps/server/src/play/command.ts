import fs from 'node:fs'
import path from 'node:path'

/** 引数・コマンド中の `{port}` は起動時に割り当てたポートへ置換される */
export const PORT_PLACEHOLDER = '{port}'

export type DetectedPlayCommand =
  | { kind: 'shell'; command: string }
  | { kind: 'npm-dev'; file: string; args: string[] }
  | { kind: 'static'; root: string }

export interface DetectOptions {
  /** PlayConfig.command */
  command?: string
}

function readDevScript(dir: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    const scripts = (parsed as { scripts?: Record<string, unknown> } | null)?.scripts
    const dev = scripts?.dev
    return typeof dev === 'string' ? dev : undefined
  } catch {
    return undefined
  }
}

export function detectPlayCommand(dir: string, options: DetectOptions = {}): DetectedPlayCommand | undefined {
  const configured = options.command?.trim()
  if (configured) return { kind: 'shell', command: configured }

  const devScript = readDevScript(dir)
  if (devScript !== undefined) {
    const args = ['run', 'dev']
    // Vite は PORT を読まず、localhost が IPv6 だけに bind されることもある。
    // --port を知らないツールを壊さないよう、Vite と分かるときだけ足す。
    if (devScript.includes('vite')) {
      args.push('--', '--host', '127.0.0.1', '--port', PORT_PLACEHOLDER, '--strictPort')
    }
    return { kind: 'npm-dev', file: 'npm', args }
  }

  if (fs.existsSync(path.join(dir, 'index.html'))) return { kind: 'static', root: dir }
  return undefined
}
