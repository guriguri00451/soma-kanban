import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { API_PATHS, LAUNCH_CODE_FRAGMENT_KEY, WS_PATH, WS_TICKET_PARAM } from '@soma-kanban/shared'

const SERVER_DIR = fileURLToPath(new URL('../..', import.meta.url))
const STEP_TIMEOUT_MS = 20_000

let child: ChildProcess | undefined
let home: string | undefined
afterEach(() => {
  child?.kill('SIGKILL')
  if (home) fs.rmSync(home, { recursive: true, force: true })
})

async function freePort(): Promise<number> {
  const probe = net.createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as net.AddressInfo
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

function waitForLaunchUrl(proc: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not print its launch URL')), STEP_TIMEOUT_MS)
    let output = ''
    proc.stdout!.on('data', (chunk: Buffer) => {
      output += chunk.toString()
      const match = /Open: (http:\/\/\S+)/.exec(output)
      if (match) {
        clearTimeout(timer)
        resolve(match[1]!)
      }
    })
    proc.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`server exited early (code ${code})`))
    })
  })
}

describe('main.ts shutdown', { timeout: 60_000 }, () => {
  it('closes WebSocket connections with 1001 on SIGTERM and then exits', async () => {
    const port = await freePort()
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'soma-ws-main-'))
    child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      cwd: SERVER_DIR,
      env: { ...process.env, PORT: String(port), SOMA_KANBAN_HOME: home, SOMA_KANBAN_NO_OPEN: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const exited = new Promise<number | null>((resolve) => child!.once('exit', (code) => resolve(code)))
    const launchUrl = new URL(await waitForLaunchUrl(child))
    const code = new URLSearchParams(launchUrl.hash.slice(1)).get(LAUNCH_CODE_FRAGMENT_KEY)
    const origin = `http://127.0.0.1:${port}`
    const exchange = await fetch(`${origin}${API_PATHS.authExchange}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ code }),
    })
    const { token } = (await exchange.json()) as { token: string }
    const ticketResponse = await fetch(`${origin}${API_PATHS.authWsTicket}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, Origin: origin },
    })
    const { ticket } = (await ticketResponse.json()) as { ticket: string }

    const socket = new WebSocket(`ws://127.0.0.1:${port}${WS_PATH}?${WS_TICKET_PARAM}=${ticket}`, { origin })
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve())
      socket.once('error', reject)
    })
    const closeCode = new Promise<number>((resolve) => socket.once('close', (closed) => resolve(closed)))

    child.kill('SIGTERM')

    expect(await closeCode).toBe(1001)
    expect(await exited).toBe(0)
  })
})
