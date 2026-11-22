import { afterEach, describe, expect, it, vi } from 'vitest'
import { killProcessGroup } from './pty.js'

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
