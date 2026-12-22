import { randomBytes } from 'node:crypto'
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEV_AUTH_DIR_NAME, DEV_AUTH_STATE_FILE_NAME, MAX_PERSISTED_SESSIONS, MAX_STATE_FILE_BYTES,
  openDevAuthState, resolveDevRun,
} from './dev-auth.js'
import { shouldOpenBrowser, openInBrowser } from './launch-browser.js'

const RUN_A = 'a'.repeat(32)
const RUN_B = 'b'.repeat(32)
const NOW = 1_765_000_000_000
const LATER = NOW + 60_000

function hex64(): string {
  return randomBytes(32).toString('hex')
}

let home: string
let warnings: string[]
const warn = (message: string): void => { warnings.push(message) }

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'soma-dev-auth-'))
  warnings = []
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
})

function stateDir(): string {
  return path.join(home, DEV_AUTH_DIR_NAME)
}

function statePath(): string {
  return path.join(stateDir(), DEV_AUTH_STATE_FILE_NAME)
}

function open(runId = RUN_A, now = NOW) {
  return openDevAuthState({ home, runId, now: () => now, warn })
}

function writeRawState(content: string, mode = 0o600): void {
  mkdirSync(stateDir(), { recursive: true, mode: 0o700 })
  writeFileSync(statePath(), content, { mode })
  chmodSync(statePath(), mode)
}

describe('resolveDevRun', () => {
  it('returns null in production even with a valid run ID', () => {
    expect(resolveDevRun({ NODE_ENV: 'production', SOMA_KANBAN_DEV_RUN_ID: RUN_A }, warn)).toBeNull()
  })

  it('returns null when the run ID is missing', () => {
    expect(resolveDevRun({}, warn)).toBeNull()
  })

  it.each([
    ['31 digits', 'a'.repeat(31)],
    ['uppercase', 'A'.repeat(32)],
    ['empty', ''],
  ])('returns null for a malformed run ID (%s)', (_label, runId) => {
    expect(resolveDevRun({ SOMA_KANBAN_DEV_RUN_ID: runId }, warn)).toBeNull()
  })

  it('returns the run ID in dev when it is well formed', () => {
    expect(resolveDevRun({ NODE_ENV: 'development', SOMA_KANBAN_DEV_RUN_ID: RUN_A }, warn)).toEqual({ runId: RUN_A })
  })

  it('warns without the run ID value when it is set in production', () => {
    resolveDevRun({ NODE_ENV: 'production', SOMA_KANBAN_DEV_RUN_ID: RUN_A }, warn)
    expect(warnings.join('\n')).not.toContain(RUN_A)
  })
})

describe('shouldOpenBrowser', () => {
  const base = { platform: 'darwin' as const, openFlag: '1', devRun: { runId: RUN_A }, isFirstLaunchOfRun: true }

  it('does not open when SOMA_KANBAN_OPEN is unset', () => {
    expect(shouldOpenBrowser({ ...base, openFlag: undefined })).toBe(false)
  })

  it('does not open when SOMA_KANBAN_OPEN is not exactly 1', () => {
    expect(shouldOpenBrowser({ ...base, openFlag: 'true' })).toBe(false)
  })

  it('opens on the first launch of a dev run when SOMA_KANBAN_OPEN=1', () => {
    expect(shouldOpenBrowser(base)).toBe(true)
  })

  it('does not open on a restart within the same dev run even when SOMA_KANBAN_OPEN=1', () => {
    expect(shouldOpenBrowser({ ...base, isFirstLaunchOfRun: false })).toBe(false)
  })

  it('opens every launch outside a dev run when SOMA_KANBAN_OPEN=1', () => {
    expect(shouldOpenBrowser({ ...base, devRun: null, isFirstLaunchOfRun: false })).toBe(true)
  })

  it('does not open on non-darwin platforms', () => {
    expect(shouldOpenBrowser({ ...base, platform: 'linux' })).toBe(false)
  })
})

describe('openInBrowser', () => {
  it('passes the URL to `open` as a single argument', () => {
    const calls: { file: string; args: string[] }[] = []
    openInBrowser('http://127.0.0.1:4317/#code=x', (file, args) => { calls.push({ file, args }) })
    expect(calls).toEqual([{ file: 'open', args: ['http://127.0.0.1:4317/#code=x'] }])
  })
})

describe('openDevAuthState', () => {
  it('treats a missing state file as the first launch', () => {
    expect(open().isFirstLaunchOfRun).toBe(true)
  })

  it('treats reopening with the same run ID as a restart', () => {
    open()
    expect(open(RUN_A, LATER).isFirstLaunchOfRun).toBe(false)
  })

  it('restores the digest recorded before a restart with the same run ID', () => {
    const digest = hex64()
    open().recordSession(digest, NOW + 1_000_000)
    expect(open(RUN_A, LATER).restoredSessions).toEqual([{ digest, expiresAt: NOW + 1_000_000 }])
  })

  it('treats a different run ID as the first launch', () => {
    open()
    expect(open(RUN_B, LATER).isFirstLaunchOfRun).toBe(true)
  })

  it('discards sessions recorded under a different run ID', () => {
    open().recordSession(hex64(), NOW + 1_000_000)
    expect(open(RUN_B, LATER).restoredSessions).toEqual([])
  })

  it('does not restore expired sessions', () => {
    open().recordSession(hex64(), LATER - 1)
    expect(open(RUN_A, LATER).restoredSessions).toEqual([])
  })

  it('drops the oldest session when the 33rd is recorded', () => {
    const state = open()
    const digests = Array.from({ length: MAX_PERSISTED_SESSIONS + 1 }, hex64)
    digests.forEach((digest, index) => state.recordSession(digest, NOW + 1_000_000 + index))
    const restored = open(RUN_A, LATER).restoredSessions.map((session) => session.digest)
    expect(restored).toEqual(digests.slice(1))
  })

  it('creates the state file with mode 0600', () => {
    open()
    expect(statSync(statePath()).mode & 0o777).toBe(0o600)
  })

  it('creates the directory with mode 0700', () => {
    open()
    expect(statSync(stateDir()).mode & 0o777).toBe(0o700)
  })

  it('leaves no temporary files behind after writing', () => {
    open().recordSession(hex64(), NOW + 1_000_000)
    expect(readdirSync(stateDir())).toEqual([DEV_AUTH_STATE_FILE_NAME])
  })
})

describe('openDevAuthState file safety', () => {
  function validState(runId = RUN_A, digest = hex64()): string {
    return JSON.stringify({ version: 1, runId, sessions: [{ digest, expiresAt: NOW + 1_000_000 }] })
  }

  it('ignores a state file that is a symlink', () => {
    const target = path.join(home, 'target.json')
    writeFileSync(target, validState(), { mode: 0o600 })
    mkdirSync(stateDir(), { mode: 0o700 })
    symlinkSync(target, statePath())
    expect(open().restoredSessions).toEqual([])
  })

  it('does not overwrite the target of a symlinked state file', () => {
    const target = path.join(home, 'target.json')
    const original = validState()
    writeFileSync(target, original, { mode: 0o600 })
    mkdirSync(stateDir(), { mode: 0o700 })
    symlinkSync(target, statePath())
    open().recordSession(hex64(), NOW + 1_000_000)
    expect(readFileSync(target, 'utf8')).toBe(original)
  })

  it('ignores a state file readable by others (0644)', () => {
    writeRawState(validState(), 0o644)
    expect(open().isFirstLaunchOfRun).toBe(true)
  })

  it('does not persist when the directory is 0755', () => {
    mkdirSync(stateDir(), { mode: 0o755 })
    chmodSync(stateDir(), 0o755)
    open().recordSession(hex64(), NOW + 1_000_000)
    expect(existsSync(statePath())).toBe(false)
  })

  it('does not fix the mode of a 0755 directory', () => {
    mkdirSync(stateDir(), { mode: 0o755 })
    chmodSync(stateDir(), 0o755)
    open()
    expect(statSync(stateDir()).mode & 0o777).toBe(0o755)
  })

  it('starts empty from broken JSON', () => {
    writeRawState('{"version":1,')
    expect(open().restoredSessions).toEqual([])
  })

  it('starts empty from a state file over 64KiB', () => {
    const padding = ' '.repeat(MAX_STATE_FILE_BYTES)
    writeRawState(validState() + padding)
    expect(open().restoredSessions).toEqual([])
  })

  it('starts empty when a digest is malformed', () => {
    writeRawState(JSON.stringify({ version: 1, runId: RUN_A, sessions: [{ digest: 'zz', expiresAt: NOW + 1 }] }))
    expect(open().restoredSessions).toEqual([])
  })

  it('does not include digests or run IDs in warnings', () => {
    const digest = hex64()
    writeRawState(validState(RUN_A, digest), 0o644)
    open()
    writeRawState('{"version":1,"runId":"' + RUN_A + '","sessions":[{"digest":"' + digest + '"}]}')
    open()
    expect(warnings.length).toBeGreaterThan(0)
    const joined = warnings.join('\n')
    expect(joined.includes(digest) || joined.includes(RUN_A)).toBe(false)
  })
})
