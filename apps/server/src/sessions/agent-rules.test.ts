import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_RULES_FILE, DEFAULT_AGENT_RULES, MAX_AGENT_RULES_CHARS, buildAgentRules, seedAgentRules } from './agent-rules.js'

const SINGLE_HEADER = '# このセッションは単体タスク（子タスクではない）\n\n'
const DEFAULT_RESULT = SINGLE_HEADER + DEFAULT_AGENT_RULES.trim()

let home: string
let rulesPath: string

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'soma-agent-rules-'))
  rulesPath = path.join(home, AGENT_RULES_FILE)
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('seedAgentRules', () => {
  it('creates the default file when it does not exist', () => {
    seedAgentRules(home)
    expect(fs.readFileSync(rulesPath, 'utf8')).toBe(DEFAULT_AGENT_RULES)
  })

  it.each([['edited', 'my rules'], ['empty', '']])('keeps an %s file', (_name, content) => {
    fs.writeFileSync(rulesPath, content)
    seedAgentRules(home)
    expect(fs.readFileSync(rulesPath, 'utf8')).toBe(content)
  })

  it('does not throw when the home directory is missing', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(() => seedAgentRules(path.join(home, 'missing'))).not.toThrow()
  })
})

describe('buildAgentRules', () => {
  it('returns the default rules when the file does not exist', () => {
    expect(buildAgentRules(home, undefined)).toBe(DEFAULT_RESULT)
  })

  it('returns the edited file on the next call', () => {
    fs.writeFileSync(rulesPath, 'first')
    buildAgentRules(home, undefined)
    fs.writeFileSync(rulesPath, 'second\n')
    expect(buildAgentRules(home, undefined)).toBe(`${SINGLE_HEADER}second`)
  })

  it('returns undefined for a normal task when the file is empty', () => {
    fs.writeFileSync(rulesPath, '\n')
    expect(buildAgentRules(home, undefined)).toBeUndefined()
  })

  it('returns undefined for a coordinator', () => {
    expect(buildAgentRules(home, 'coordinator')).toBeUndefined()
  })

  it.each(['worker', 'investigator'] as const)('puts the no-push rule before the edited rules for a %s', (role) => {
    fs.writeFileSync(rulesPath, 'my rules')
    expect(buildAgentRules(home, role)).toMatch(/push は禁止[\s\S]*\n\nmy rules$/)
  })

  it('keeps the child rules when the file is empty', () => {
    fs.writeFileSync(rulesPath, '')
    expect(buildAgentRules(home, 'worker')).toContain('push は禁止')
  })

  it('accepts a file at the length limit', () => {
    const rules = 'x'.repeat(MAX_AGENT_RULES_CHARS)
    fs.writeFileSync(rulesPath, rules)
    expect(buildAgentRules(home, undefined)).toBe(SINGLE_HEADER + rules)
  })

  it.each([
    ['is over the length limit', 'x'.repeat(MAX_AGENT_RULES_CHARS + 1)],
    ['contains NUL', 'a\0b'],
  ])('falls back to the default when the file %s', (_name, content) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    fs.writeFileSync(rulesPath, content)
    expect(buildAgentRules(home, undefined)).toBe(DEFAULT_RESULT)
  })
})
