import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { chromium, type Browser } from 'playwright-core'

export const REPO_ROOT = path.resolve(import.meta.dirname, '..')
export const AGENT_DONE_MARKER = 'E2E_AGENT_DONE'
export const AGENT_READY_MARKER = 'E2E_AGENT_READY'
export const RECEIVED_FILE = path.join('.soma', 'e2e-received.txt')

/** 固定ポートは他のプロセスと衝突するので、OS に空きを選ばせてから閉じて使う */
export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => resolve(port))
    })
  })
}

export async function launchChrome(): Promise<Browser> {
  try {
    // WebGL を無効にして xterm を DOM レンダラーへ戻す。canvas 描画だと画面の文字を DOM から読めず、
    // ターミナル出力の検証ができない（アプリは WebGL 不可のとき DOM にフォールバックする）
    return await chromium.launch({ channel: 'chrome', args: ['--disable-3d-apis'] })
  } catch (error) {
    // 黙ってスキップすると「通ったように見える」ので、必ず失敗させる
    throw new Error(
      `E2E には システムの Google Chrome が必要です（chromium.launch({ channel: 'chrome' }) に失敗）。` +
        `Chrome をインストールしてから再実行してください。\n原因: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/** 最小の PNG（単色）。ダミーエージェントが .soma/review に置くための元データ */
export function createPng(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  const crc32 = (bytes: Buffer): number => {
    let c = 0xffffffff
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    return Buffer.concat([length, body, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8) // 8bit RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0xe6)])
  const raw = Buffer.concat(Array.from({ length: height }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/**
 * ダミーの CLI プリセット。1 回目は PNG を .soma/review に置いて数秒後に終了（→ Review へ）。
 * 2 回目以降は生きたまま標準入力の行を記録する（差し戻しはセッションが動いていないと送れないため）。
 */
export function writeDummyAgent(dir: string, pngPath: string): string {
  const scriptPath = path.join(dir, 'dummy-agent.sh')
  const script = `#!/bin/sh
marker=".soma/e2e-ran"
mkdir -p .soma/review
if [ ! -f "$marker" ]; then
  : > "$marker"
  cp '${pngPath}' .soma/review/e2e-shot.png
  echo ${AGENT_DONE_MARKER}
  sleep 3
  exit 0
fi
echo ${AGENT_READY_MARKER}
while IFS= read -r line; do
  printf '%s\\n' "$line" >> '${RECEIVED_FILE}'
  echo "E2E_GOT: $line"
done
`
  fs.writeFileSync(scriptPath, script, { mode: 0o755 })
  return scriptPath
}

export function createGitProject(parent: string, name: string): string {
  const projectDir = path.join(parent, name)
  fs.mkdirSync(projectDir)
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', ...args], {
      cwd: projectDir,
      stdio: 'pipe',
    })
  git('init', '-b', 'main')
  fs.writeFileSync(path.join(projectDir, 'README.md'), '# e2e\n')
  git('add', '.')
  git('commit', '-m', 'init')
  return projectDir
}

export interface RunningServer {
  openUrl: string
  stop: () => Promise<void>
}

export async function startServer(options: { home: string; port: number; env?: Record<string, string> }): Promise<RunningServer> {
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'apps/server/dist/main.js')], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      SOMA_KANBAN_HOME: options.home,
      // 呼び出し元のシェルで有効にしていてもテストではブラウザを開かない
      SOMA_KANBAN_OPEN: '0',
      PORT: String(options.port),
      ...options.env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    // 子孫（PTY の子）ごと確実に止めるため、独立したプロセスグループにする
    detached: true,
  })
  let output = ''
  const openUrl = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`サーバが起動しませんでした。出力:\n${output}`)), 30_000)
    const onData = (chunk: Buffer) => {
      output += chunk.toString()
      const match = /Open: (http:\/\/127\.0\.0\.1:\d+\/#\S+)/.exec(output)
      if (match) {
        clearTimeout(timer)
        resolve(match[1]!)
      }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`サーバが終了しました (code=${code})。出力:\n${output}`))
    })
  })
  return { openUrl, stop: () => stopProcessGroup(child) }
}

async function stopProcessGroup(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.pid === undefined) return
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  const killGroup = (signal: NodeJS.Signals) => {
    try {
      process.kill(-child.pid!, signal)
    } catch {
      // すでに終了している
    }
  }
  killGroup('SIGTERM')
  const timedOut = await Promise.race([exited.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), 20_000))])
  if (timedOut) {
    killGroup('SIGKILL')
    await exited
  }
  // サーバが先に終わっても、PTY の子孫が残っていれば止める
  killGroup('SIGKILL')
}

export function makeTempDir(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
}

export interface ChatInvocation {
  argv: string[]
  stdin: string
}

/**
 * チャット用のダミー `claude`（basename が claude でないとサーバが非対応として拒否する）。
 * argv と stdin を JSON Lines で記録し、failFile があれば非ゼロ終了、無ければ drafts 2 件を返す。
 * プロジェクト概要の生成にも同じコマンドが呼ばれるので、記録からは <user_input> を含むものだけを見る
 */
export function writeDummyChatCli(dir: string): { commandPath: string; logPath: string; failFilePath: string } {
  const binDir = path.join(dir, 'chat-bin')
  fs.mkdirSync(binDir)
  const commandPath = path.join(binDir, 'claude')
  const logPath = path.join(dir, 'chat-invocations.jsonl')
  const failFilePath = path.join(dir, 'chat-fail')
  const script = `#!${process.execPath}
const fs = require('node:fs')
const stdin = fs.readFileSync(0, 'utf8')
fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ argv: process.argv.slice(2), stdin }) + '\\n')
if (fs.existsSync(${JSON.stringify(failFilePath)})) {
  process.stderr.write('E2E_SECRET_STDERR /private/path\\n')
  process.exit(3)
}
if (!stdin.includes('<user_input>')) {
  process.stdout.write('E2E overview')
  process.exit(0)
}
const drafts = [
  { title: 'E2E 下書き A', description: 'A の説明' },
  { title: 'E2E 下書き B', description: 'B の説明' },
]
process.stdout.write('二つに分けて提案します。\\n\\n\`\`\`json\\n' + JSON.stringify({ drafts }) + '\\n\`\`\`\\n')
`
  fs.writeFileSync(commandPath, script, { mode: 0o755 })
  return { commandPath, logPath, failFilePath }
}

export function readChatInvocations(logPath: string): ChatInvocation[] {
  if (!fs.existsSync(logPath)) return []
  return fs
    .readFileSync(logPath, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as ChatInvocation)
    .filter((invocation) => invocation.stdin.includes('<user_input>'))
}
