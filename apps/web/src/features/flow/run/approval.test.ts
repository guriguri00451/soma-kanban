import { describe, expect, it } from 'vitest'
import type { ProgressEntry } from '../../../lib/stores/progress.svelte'
import { APPROVAL_RULES, approvalInput, resolveApprovalKeys } from './approval'

const CLAUDE_QUESTION = 'Do you want to make this edit to src/a.ts?'
const entry = (line: string, extra: Partial<ProgressEntry> = {}): ProgressEntry => ({ line, sessionId: 's1', permission: true, ...extra })
const resolve = (command: string | undefined, line: string, extra: Partial<ProgressEntry> = {}) =>
  resolveApprovalKeys(command === undefined ? undefined : { command }, entry(line, extra), 's1')

describe('APPROVAL_RULES', () => {
  it('sends exactly one character per action and never Enter', () => {
    for (const rule of APPROVAL_RULES) {
      if (!rule.keys) continue
      for (const key of [rule.keys.approve, rule.keys.deny]) {
        expect(key).toHaveLength(1)
        expect(key).not.toMatch(/[\r\n]/)
      }
    }
  })

  it('gives every rule a written reason (evidence or why it is unavailable)', () => {
    expect(APPROVAL_RULES.every((rule) => rule.evidence.length > 0)).toBe(true)
  })

  it('maps Claude Code to "1" for approve and Esc for deny', () => {
    const keys = resolve('claude', CLAUDE_QUESTION)
    expect(keys).toEqual({ approve: '1', deny: '\x1b' })
  })

  it('has no approval keys for codex and gemini', () => {
    expect(resolve('codex', CLAUDE_QUESTION)).toBeNull()
    expect(resolve('gemini', CLAUDE_QUESTION)).toBeNull()
  })
})

describe('resolveApprovalKeys', () => {
  it('matches the executable name even when the command is a path', () => {
    expect(resolve('/Users/me/.local/bin/claude', CLAUDE_QUESTION)).not.toBeNull()
  })

  it('returns null for an unknown preset', () => {
    expect(resolve(undefined, CLAUDE_QUESTION)).toBeNull()
  })

  it('returns null for an unknown command', () => {
    expect(resolve('my-agent', CLAUDE_QUESTION)).toBeNull()
  })

  it.each([
    ['an empty line', ''],
    ['a plan approval question', 'Would you like to proceed?'],
    ['a non-question line', 'Esc to cancel'],
    ['a question that does not start with the permission wording', 'Which library should I use?'],
  ])('returns null for %s', (_name, line) => {
    expect(resolve('claude', line)).toBeNull()
  })

  it('returns null without the permission mark', () => {
    expect(resolve('claude', CLAUDE_QUESTION, { permission: undefined })).toBeNull()
    expect(resolve('claude', CLAUDE_QUESTION, { permission: false })).toBeNull()
  })

  it('returns null when the line comes from another session or has no sessionId', () => {
    expect(resolve('claude', CLAUDE_QUESTION, { sessionId: 's2' })).toBeNull()
    expect(resolve('claude', CLAUDE_QUESTION, { sessionId: undefined })).toBeNull()
  })

  it('returns null without any progress entry', () => {
    expect(resolveApprovalKeys({ command: 'claude' }, undefined, 's1')).toBeNull()
  })

  it('accepts the permission question for a bash command', () => {
    expect(resolve('claude', 'Do you want to proceed?')).not.toBeNull()
  })
})

describe('approvalInput', () => {
  it('returns the single character for the action', () => {
    expect(approvalInput({ approve: '1', deny: '\x1b' }, 'approve')).toBe('1')
    expect(approvalInput({ approve: '1', deny: '\x1b' }, 'deny')).toBe('\x1b')
  })

  it('throws when the key would send more than one character', () => {
    expect(() => approvalInput({ approve: '1\r', deny: '\x1b' }, 'approve')).toThrow()
  })

  it('throws when the key is empty', () => {
    expect(() => approvalInput({ approve: '', deny: '\x1b' }, 'approve')).toThrow()
  })
})
