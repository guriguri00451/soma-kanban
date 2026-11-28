import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { killProcessGroup, reapOrphanedProcessGroup } from './pty.js'

function failKillWith(code: string) {
  return vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error(code), { code })
  })
}

afterEach(() => { vi.restoreAllMocks() })

describe('killProcessGroup', () => {
  it.each(['ESRCH', 'EPERM'])('ignores %s because the process group is already gone', (code) => {
    const kill = failKillWith(code)

    expect(() => killProcessGroup(1234, 'SIGHUP')).not.toThrow()
    expect(kill).toHaveBeenCalledWith(-1234, 'SIGHUP')
  })

  it('rethrows other errors such as EACCES', () => {
    failKillWith('EACCES')

    expect(() => killProcessGroup(1234, 'SIGKILL')).toThrow('EACCES')
  })
})

describe('reapOrphanedProcessGroup', () => {
  const spawnGroupLeader = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
  const isAlive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
  const waitForExit = async (pid: number) => { for (let i = 0; i < 100 && isAlive(pid); i++) await new Promise((r) => setTimeout(r, 20)) }

  it('kills a process group leader that started around the session start time', async () => {
    const child = spawnGroupLeader()
    child.unref()

    expect(reapOrphanedProcessGroup(child.pid!, new Date().toISOString())).toBe(true)
    await waitForExit(child.pid!)
    expect(isAlive(child.pid!)).toBe(false)
  })

  it('leaves a process alone when its start time is far from the session start (pid reuse)', () => {
    const child = spawnGroupLeader()
    try {
      const longAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString()

      expect(reapOrphanedProcessGroup(child.pid!, longAgo)).toBe(false)
      expect(isAlive(child.pid!)).toBe(true)
    } finally {
      killProcessGroup(child.pid!, 'SIGKILL')
    }
  })

  it('leaves a process alone when it is not a process group leader', () => {
    expect(reapOrphanedProcessGroup(process.pid, new Date().toISOString())).toBe(false)
  })

  it('returns false when the pid no longer exists', () => {
    expect(reapOrphanedProcessGroup(2 ** 22 + 12345, new Date().toISOString())).toBe(false)
  })
})
