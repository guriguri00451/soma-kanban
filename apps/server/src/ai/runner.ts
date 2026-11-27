import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import type { AgentPreset } from '@soma-kanban/shared'
import { killProcessGroup } from '../sessions/pty.js'

export const DEFAULT_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024

export interface RunAgentInput {
  preset: AgentPreset
  cwd: string
  prompt: string
}

/** 他モジュールがモックできるよう、実行器は関数型で公開する */
export type RunAgent = (input: RunAgentInput) => Promise<string>

export interface RunnerLimits {
  timeoutMs?: number
  maxOutputBytes?: number
}

/** メッセージは固定文言。絶対パスや CLI の出力は含めない */
export class UnsupportedAgentError extends Error {
  constructor() {
    super('このプリセットはチャットに対応していません')
    this.name = 'UnsupportedAgentError'
  }
}

export class AgentRunError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AgentRunError'
  }
}

/**
 * プリセット自身の args は使わない。--dangerously-skip-permissions 等が入っていても
 * 読み取り専用の指定を壊されないようにするため。プロンプトは常に stdin。
 */
function buildArgs(commandName: string): string[] | undefined {
  switch (commandName) {
    case 'claude':
      // plan モードに加え、使えるツールを読み取り系だけに絞り、書き込み・実行系は明示的に拒否する
      return [
        '-p',
        '--permission-mode', 'plan',
        '--tools', 'Read,Grep,Glob',
        '--disallowedTools', 'Bash', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch',
      ]
    case 'codex':
      // 末尾の "-" は stdin からプロンプトを読む指定
      return ['exec', '--sandbox', 'read-only', '-']
    case 'gemini':
      // 承認モードを指定しない非対話実行では、承認が要るツール（書き込み・シェル）は実行されない。stdin は -p に追記される
      return ['-p', '']
    default:
      return undefined
  }
}

export function createRunAgent(limits: RunnerLimits = {}): RunAgent {
  const timeoutMs = limits.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxOutputBytes = limits.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES

  return ({ preset, cwd, prompt }) => {
    const args = buildArgs(basename(preset.command))
    if (!args) return Promise.reject(new UnsupportedAgentError())

    return new Promise<string>((resolve, reject) => {
      // detached で新しいプロセスグループを作り、孫プロセスごと止められるようにする
      const child = spawn(preset.command, args, {
        cwd,
        env: { ...process.env, ...preset.env },
        detached: true,
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      })

      const chunks: Buffer[] = []
      let outputBytes = 0
      let settled = false

      const finish = (error: Error | undefined, output?: string) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(output ?? '')
      }
      const killGroup = () => {
        if (child.pid === undefined) return
        try {
          killProcessGroup(child.pid, 'SIGKILL')
        } catch {
          // 想定外のエラーでも呼び出し側には固定文言だけ返す
        }
      }
      const abort = (message: string) => {
        killGroup()
        finish(new AgentRunError(message))
      }

      const timer = setTimeout(() => abort('AI の応答がタイムアウトしました'), timeoutMs)

      child.on('error', () => abort('AI コマンドを起動できませんでした'))
      child.stdout.on('data', (chunk: Buffer) => {
        outputBytes += chunk.length
        if (outputBytes > maxOutputBytes) {
          abort('AI の出力が大きすぎます')
          return
        }
        chunks.push(chunk)
      })
      // 読み捨てないと子が stderr で詰まる。内容はエラー文言に出さない
      child.stderr.resume()
      child.on('close', (code) => {
        if (code === 0) finish(undefined, Buffer.concat(chunks).toString('utf8'))
        else finish(new AgentRunError('AI コマンドが失敗しました'))
      })

      // 子が stdin を読まずに終了すると EPIPE が出る。結果は close で判定する
      child.stdin.on('error', () => {})
      child.stdin.end(prompt)
    })
  }
}

export const runAgent: RunAgent = createRunAgent()
