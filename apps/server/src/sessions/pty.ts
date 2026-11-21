import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node-pty'

export interface PtyExit {
  exitCode: number
  /** シグナルで終了したときだけ正の値 */
  signal?: number
}

export interface PtyProcess {
  readonly pid: number
  onData(listener: (data: string) => void): void
  onExit(listener: (exit: PtyExit) => void): void
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal: 'SIGHUP' | 'SIGKILL'): void
}

export interface PtySpawnOptions {
  cwd: string
  env: Record<string, string>
  cols: number
  rows: number
}

/** 起動できなければ同期的に throw する。`args` は配列のまま渡す（シェルを経由しない） */
export type PtyFactory = (command: string, args: string[], options: PtySpawnOptions) => PtyProcess

/**
 * node-pty は存在しないコマンドでも例外を出さず、無言で exit 1 になる。
 * 画面から原因が見えるよう、起動前に自分で解決して失敗させる。
 */
export function resolveExecutable(command: string, env: Record<string, string>, cwd: string): string {
  const candidates = command.includes('/')
    ? [path.resolve(cwd, command)]
    : (env.PATH ?? '').split(path.delimiter).filter(Boolean).map((dir) => path.join(dir, command))
  for (const candidate of candidates) {
    try {
      if (!fs.statSync(candidate).isFile()) continue
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // 候補が無い・実行権限が無いだけなので、次の候補を試す
    }
  }
  throw new Error(`command not found or not executable: ${command}`)
}

export const nodePtyFactory: PtyFactory = (command, args, options) => {
  const file = resolveExecutable(command, options.env, options.cwd)
  const pty = spawn(file, args, {
    name: options.env.TERM ?? 'xterm-256color',
    cols: options.cols,
    rows: options.rows,
    cwd: options.cwd,
    env: options.env,
    // マルチバイト文字の途中で切れた出力を node-pty 側で正しくつなげさせる
    encoding: 'utf8',
  })
  return {
    pid: pty.pid,
    onData: (listener) => void pty.onData(listener),
    onExit: (listener) => void pty.onExit((exit) => listener({ exitCode: exit.exitCode, signal: exit.signal })),
    write: (data) => pty.write(data),
    resize: (cols, rows) => pty.resize(cols, rows),
    kill: (signal) => pty.kill(signal),
  }
}
