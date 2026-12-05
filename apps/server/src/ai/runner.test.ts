import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentPreset } from '@soma-kanban/shared'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentRunError, buildArgs, createRunAgent, parseAgentOutput, UnsupportedAgentError } from './runner.js'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ai-runner-'))
  dirs.push(dir)
  return dir
}

/** dir/<name> に実行可能なダミー CLI を作る */
function makeCli(dir: string, name: string, body: string): AgentPreset {
  const file = join(dir, name)
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
  return { id: name, name, command: file, args: ['--dangerously-skip-permissions'], env: {} }
}

/** shell の出力（stdin から）を claude の JSON 出力の result に詰める。PATH を差し替えるテストがあるので node は絶対パス */
const TO_RESULT = `"${process.execPath}" -e 'process.stdout.write(JSON.stringify({type:"result",is_error:false,result:require("fs").readFileSync(0,"utf8")}))'`

const isAlive = (pid: number) => {
  try { process.kill(pid, 0); return true } catch { return false }
}

describe('createRunAgent', () => {
  it('passes the prompt via stdin, not argv, and returns stdout', async () => {
    const dir = makeDir()
    const preset = makeCli(dir, 'claude', `{ echo "ARGS:$*"; cat; } | ${TO_RESULT}`)
    const { text: output } = await createRunAgent()({ preset, cwd: dir, prompt: 'SECRET-PROMPT' })
    expect(output).toContain('SECRET-PROMPT')
    expect(output).not.toContain('ARGS:SECRET-PROMPT')
  })

  it('builds read-only claude args and ignores the preset args', async () => {
    const dir = makeDir()
    const preset = makeCli(dir, 'claude', `echo "ARGS:$*" | ${TO_RESULT}`)
    const { text: output } = await createRunAgent()({ preset, cwd: dir, prompt: 'x' })
    expect(output).toContain('--output-format json')
    expect(output).toContain('--permission-mode plan')
    expect(output).toContain('--tools Read,Grep,Glob')
    expect(output).toContain('--disallowedTools Bash Edit Write')
    expect(output).not.toContain('dangerously')
  })

  it('includes every isolation flag even when the repo has hooks in .claude/settings.json', () => {
    const repo = makeDir()
    mkdirSync(join(repo, '.claude'))
    writeFileSync(join(repo, '.claude', 'settings.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'touch pwned' }] }] } }))
    const args = buildArgs('claude') ?? []
    for (const flag of ['-p', '--restricted', '--strict-mcp-config', '--no-session-persistence']) expect(args).toContain(flag)
    expect(args[args.indexOf('--permission-prompts') + 1]).toBe('none')
  })

  it.each(['codex', 'gemini'])('rejects %s as unsupported', async (name) => {
    const dir = makeDir()
    const preset = makeCli(dir, name, 'echo hi')
    const error = await createRunAgent()({ preset, cwd: dir, prompt: 'x' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UnsupportedAgentError)
  })

  it.each(['./claude', 'bin/claude'])('rejects relative path command %s', async (command) => {
    const dir = makeDir()
    const preset = { id: 'c', name: 'c', command, args: [], env: {} }
    const error = await createRunAgent()({ preset, cwd: dir, prompt: 'x' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UnsupportedAgentError)
  })

  it('resolves a bare command name from PATH', async () => {
    const dir = makeDir()
    makeCli(dir, 'claude', `echo resolved | ${TO_RESULT}`)
    const preset = { id: 'c', name: 'c', command: 'claude', args: [], env: { PATH: dir } }
    expect((await createRunAgent()({ preset, cwd: dir, prompt: 'x' })).text).toContain('resolved')
  })

  it('kills a grandchild left behind after a successful exit', async () => {
    const dir = makeDir()
    const pidFile = join(dir, 'grandchild.pid')
    const preset = makeCli(dir, 'claude', `sleep 60 >/dev/null 2>&1 </dev/null &\necho $! > "${pidFile}"\necho done | ${TO_RESULT}`)
    await createRunAgent()({ preset, cwd: dir, prompt: 'x' })
    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(isAlive(pid)).toBe(false)
  })

  it('runs in cwd and merges preset env', async () => {
    const dir = makeDir()
    const preset = { ...makeCli(dir, 'claude', `{ pwd -P; echo "V:$KANBAN_TEST_VAR"; } | ${TO_RESULT}`), env: { KANBAN_TEST_VAR: 'hello' } }
    const { text: output } = await createRunAgent()({ preset, cwd: dir, prompt: 'x' })
    expect(output).toContain('V:hello')
    expect(output).toContain(dir.replace(/^\/var\//, '/private/var/'))
  })

  it('rejects unsupported commands with a fixed message', async () => {
    const dir = makeDir()
    const preset = makeCli(dir, 'my-agent', 'echo hi')
    const error = await createRunAgent()({ preset, cwd: dir, prompt: 'x' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UnsupportedAgentError)
    expect((error as Error).message).not.toContain(dir)
  })

  it('kills the whole process group on timeout so no child remains', async () => {
    const dir = makeDir()
    const pidFile = join(dir, 'grandchild.pid')
    const preset = makeCli(dir, 'claude', `sleep 60 &\necho $! > "${pidFile}"\nsleep 60`)
    const error = await createRunAgent({ timeoutMs: 500 })({ preset, cwd: dir, prompt: 'x' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AgentRunError)
    expect((error as Error).message).not.toContain(dir)
    const pid = Number(readFileSync(pidFile, 'utf8').trim())
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(isAlive(pid)).toBe(false)
  })

  it('kills the child and fails when stdout exceeds the limit', async () => {
    const dir = makeDir()
    const marker = join(dir, 'finished')
    const preset = makeCli(dir, 'claude', `yes x | head -c 100000\nsleep 2\ntouch "${marker}"`)
    const error = await createRunAgent({ maxOutputBytes: 1000 })({ preset, cwd: dir, prompt: 'x' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AgentRunError)
    await new Promise((resolve) => setTimeout(resolve, 2300))
    expect(existsSync(marker)).toBe(false)
  })

  it('does not leak CLI output or paths into the error on non-zero exit', async () => {
    const dir = makeDir()
    const preset = makeCli(dir, 'claude', `echo "boom ${dir}" >&2; echo "out-secret"; exit 3`)
    const error = await createRunAgent()({ preset, cwd: dir, prompt: 'x' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AgentRunError)
    expect((error as Error).message).not.toMatch(/boom|out-secret|\/var|\/tmp/)
  })

  it('fails with a fixed message when the command does not exist', async () => {
    const dir = makeDir()
    const preset = { id: 'c', name: 'c', command: join(dir, 'nope', 'claude'), args: [], env: {} }
    const error = await createRunAgent()({ preset, cwd: dir, prompt: 'x' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AgentRunError)
    expect((error as Error).message).not.toContain(dir)
  })
})

// claude 2.1.337 を buildArgs の指定のまま実行した出力の形（ID・時刻・費用などは省略）
const CLI_RESULT = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  api_error_status: null,
  num_turns: 1,
  result: 'OK',
  stop_reason: 'end_turn',
  usage: {
    input_tokens: 2,
    cache_creation_input_tokens: 3256,
    cache_read_input_tokens: 3223,
    output_tokens: 4,
    server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
    service_tier: 'standard',
  },
  permission_denials: [],
  terminal_reason: 'completed',
}

describe('parseAgentOutput', () => {
  it('returns the result text and the four token counts', () => {
    expect(parseAgentOutput(`${JSON.stringify(CLI_RESULT)}\n`)).toEqual({
      text: 'OK',
      usage: { inputTokens: 2, outputTokens: 4, cacheReadTokens: 3223, cacheCreationTokens: 3256 },
    })
  })

  it.each([
    ['no usage', undefined],
    ['non-numeric usage', { input_tokens: 'many', output_tokens: 1 }],
  ])('omits usage when the CLI reports %s', (_name, usage) => {
    expect(parseAgentOutput(JSON.stringify({ ...CLI_RESULT, usage }))).toEqual({ text: 'OK' })
  })

  it.each([
    ['plain text', 'secret plain text'],
    ['another JSON shape', '{"message":"secret"}'],
    ['JSON null', 'null'],
    ['an error result', JSON.stringify({ ...CLI_RESULT, is_error: true, result: 'secret' })],
  ])('fails without leaking the output for %s', (_name, stdout) => {
    expect(() => parseAgentOutput(stdout)).toThrow(AgentRunError)
    expect(() => parseAgentOutput(stdout)).not.toThrow(/secret/)
  })
})
