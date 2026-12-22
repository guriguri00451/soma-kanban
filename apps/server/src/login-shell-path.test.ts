import { describe, expect, it } from 'vitest'
import { extractMarkedPath, mergePaths } from './login-shell-path.js'

describe('mergePaths', () => {
  it('keeps the current PATH first and appends only missing shell entries', () => {
    expect(mergePaths('/usr/bin:/bin', '/Users/a/.local/bin:/usr/bin')).toBe('/usr/bin:/bin:/Users/a/.local/bin')
  })

  it('drops relative and empty entries', () => {
    expect(mergePaths('/usr/bin::.', 'bin:/opt/x')).toBe('/usr/bin:/opt/x')
  })
})

describe('extractMarkedPath', () => {
  it('ignores noise printed by rc files around the marker', () => {
    expect(extractMarkedPath('hello\n__SOMA_KANBAN_PATH__/a:/b__SOMA_KANBAN_PATH__\nbye')).toBe('/a:/b')
  })

  it('returns undefined when the marker is missing', () => {
    expect(extractMarkedPath('nothing')).toBeUndefined()
  })
})
