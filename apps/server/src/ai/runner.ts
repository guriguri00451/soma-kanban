import { spawn } from 'node:child_process'
import { basename, isAbsolute } from 'node:path'
import { isTokenUsage, type AgentPreset, type TokenUsage } from '@soma-kanban/shared'
import { killProcessGroup, resolveExecutable } from '../sessions/pty.js'

export const DEFAULT_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024

export interface RunAgentInput {
  preset: AgentPreset
  cwd: string
  prompt: string
}

export interface RunAgentResult {
  text: string
  /** CLI が usage を返さないときは無い */
  usage?: TokenUsage
}

/** 他モジュールがモックできるよう、実行器は関数型で公開する */
export type RunAgent = (input: RunAgentInput) => Promise<RunAgentResult>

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
 * claude 以外は非対応。codex / gemini は、読み取り専用で非対話実行できる引数をこの環境の CLI で
 * 確認できていない（推測した引数を渡すと、書き込みが許可されたまま動くおそれがある）。
 * 再び対応させる条件: 実機で --help と読み取り専用の動作（書き込み・シェルが拒否されること）を確認し、
 * そのフラグ組み立てを単体テストで固定できたとき。
 * プリセット自身の args は使わない。--dangerously-skip-permissions 等が入っていても
 * 読み取り専用の指定を壊されないようにするため。プロンプトは常に stdin。
 */
export function buildArgs(commandName: string): string[] | undefined {
  switch (commandName) {
    case 'claude':
      return [
        '-p',
        // usage（トークン使用量）は text 出力には含まれない
        '--output-format', 'json',
        // cwd のリポジトリの .claude/settings.json の hooks を -p で走らせない・Read をリポジトリ内に閉じる・MCP を使わない
        '--restricted',
        '--strict-mcp-config',
        '--permission-prompts', 'none',
        '--no-session-persistence',
        // plan モードに加え、使えるツールを読み取り系だけに絞り、書き込み・実行系は明示的に拒否する
        '--permission-mode', 'plan',
        '--tools', 'Read,Grep,Glob',
        '--disallowedTools', 'Bash', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch',
      ]
    default:
      return undefined
  }
}

function parseUsage(value: unknown): TokenUsage | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const raw = value as Record<string, unknown>
  const usage = {
    inputTokens: raw.input_tokens,
    outputTokens: raw.output_tokens,
    // キャッシュを使わなかった回に項目ごと省かれても、使用量全体を「不明」にしない
    cacheReadTokens: raw.cache_read_input_tokens ?? 0,
    cacheCreationTokens: raw.cache_creation_input_tokens ?? 0,
  }
  return isTokenUsage(usage) ? usage : undefined
}

/** `claude -p --output-format json` の出力（type: "result" のオブジェクト 1 つ）を読む。形が違うときは生の出力を流さず失敗にする */
export function parseAgentOutput(stdout: string): RunAgentResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    throw new AgentRunError('AI の出力を読み取れませんでした')
  }
  const output = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<string, unknown>
  if (output.type !== 'result' || typeof output.result !== 'string') {
    throw new AgentRunError('AI の出力を読み取れませんでした')
  }
  // 終了コード 0 でも、API エラーなどは is_error で返り、result にはエラー文が入る
  if (output.is_error === true) throw new AgentRunError('AI コマンドが失敗しました')
  const usage = parseUsage(output.usage)
  return usage ? { text: output.result, usage } : { text: output.result }
}

/** 絶対パスか PATH 解決の素の名前だけ許可。cwd 基準の相対パスは、対象リポジトリ内の実行ファイルを起動しうるため拒否 */
function resolveCommand(command: string, env: Record<string, string>, cwd: string): string {
  if (command.includes('/')) {
    if (!isAbsolute(command)) throw new UnsupportedAgentError()
    return command
  }
  try {
    return resolveExecutable(command, env, cwd)
  } catch {
    throw new AgentRunError('AI コマンドを起動できませんでした')
  }
}

export function createRunAgent(limits: RunnerLimits = {}): RunAgent {
  const timeoutMs = limits.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxOutputBytes = limits.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES

  return ({ preset, cwd, prompt }) => {
    const args = buildArgs(basename(preset.command))
    if (!args) return Promise.reject(new UnsupportedAgentError())
    const env = { ...process.env, ...preset.env } as Record<string, string>
    let file: string
    try {
      file = resolveCommand(preset.command, env, cwd)
    } catch (error) {
      return Promise.reject(error)
    }

    const stdout = new Promise<string>((resolve, reject) => {
      // detached で新しいプロセスグループを作り、孫プロセスごと止められるようにする
      const child = spawn(file, args, {
        cwd,
        env,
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
        // stdio を閉じて残った孫がいてもここで止める
        killGroup()
        if (code === 0) finish(undefined, Buffer.concat(chunks).toString('utf8'))
        else finish(new AgentRunError('AI コマンドが失敗しました'))
      })

      // 子が stdin を読まずに終了すると EPIPE が出る。結果は close で判定する
      child.stdin.on('error', () => {})
      child.stdin.end(prompt)
    })
    return stdout.then(parseAgentOutput)
  }
}

export const runAgent: RunAgent = createRunAgent()
