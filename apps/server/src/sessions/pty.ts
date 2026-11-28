import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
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
 * PATH の相対エントリ（`.` や空文字）は、サーバの cwd で解決されてしまうので使わない。
 */
export function resolveExecutable(command: string, env: Record<string, string>, cwd: string): string {
  const candidates = command.includes('/')
    ? [path.resolve(cwd, command)]
    : (env.PATH ?? '').split(path.delimiter).filter((dir) => path.isAbsolute(dir)).map((dir) => path.join(dir, command))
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

/**
 * node-pty の pid はセッションリーダーで、プロセスグループ ID でもある。
 * 子だけに送ると、SIGHUP を無視する孫（nohup など）が残るので、グループ全体に送る。
 * 親の終了後でも、グループに生き残りがいればシグナルは届く。いなければ ESRCH なので無視してよい。
 * macOS は、すでに終了した（ゾンビだけ残った）グループへの kill(-pgid) に ESRCH ではなく EPERM を返すことがある。
 * 対象は自分が起動した子のグループなので、権限が無いのではなく「グループが既に無い」ことを意味する。
 * それ以外（EACCES など）は想定外なので握りつぶさず再 throw する。
 */
export function killProcessGroup(pid: number, signal: 'SIGHUP' | 'SIGKILL'): void {
  try {
    process.kill(-pid, signal)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ESRCH' && code !== 'EPERM') throw error
  }
}

/** ps の lstart は秒精度で、起動直後に session を作るまでの遅れも含むため、余裕を持たせる */
const ORPHAN_START_TOLERANCE_MS = 5000

/**
 * 前回のサーバが落ちて残った PTY を回収する。pid は再利用されるので、無関係なプロセスを殺さないよう
 * 「プロセスグループのリーダー（node-pty の子は必ずそう）」かつ「session の開始時刻と同時期に起動した」ものだけを対象にする。
 * コマンド名では照合しない: claude は実体がバージョン番号名のバイナリで、argv0 が一致するとは限らないため。
 * 戻り値は SIGKILL を送ったかどうか。
 */
export function reapOrphanedProcessGroup(pid: number, sessionStartedAt: string): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'pgid=,lstart='], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
  if (result.status !== 0) return false
  const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(result.stdout)
  if (!match || Number(match[1]) !== pid) return false
  const processStartedMs = Date.parse(match[2]!)
  const sessionStartedMs = Date.parse(sessionStartedAt)
  if (Number.isNaN(processStartedMs) || Number.isNaN(sessionStartedMs)) return false
  if (Math.abs(processStartedMs - sessionStartedMs) > ORPHAN_START_TOLERANCE_MS) return false
  killProcessGroup(pid, 'SIGKILL')
  return true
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
    kill: (signal) => killProcessGroup(pty.pid, signal),
  }
}
