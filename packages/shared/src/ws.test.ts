import { describe, expect, it } from 'vitest'
import { TASK_PROGRESS_MAX_LENGTH } from './constants.js'
import { isClientMessage, isServerMessage } from './ws.js'

const session = { id: 's1', taskId: 't1', presetId: 'p1', status: 'running', startedAt: '2026-01-01T00:00:00Z' }
const media = { id: 'm1', taskId: 't1', kind: 'image', source: 'capture', path: '/x.png', createdAt: '2026-01-01T00:00:00Z' }

const validServer: unknown[] = [
  { type: 'pty:data', sessionId: 's1', data: 'hi' },
  { type: 'session:status', session },
  { type: 'session:status', session: { ...session, status: 'exited', exitCode: 0 } },
  { type: 'task:moved', taskId: 't1', column: 'review', order: 0 },
  { type: 'task:progress', taskId: 't1', line: 'editing a.ts' },
  { type: 'task:progress', taskId: 't1', line: '' },
  { type: 'task:progress', taskId: 't1', line: 'Do you want to proceed?', sessionId: 's1', permission: true },
  { type: 'task:progress', taskId: 't1', line: 'x'.repeat(TASK_PROGRESS_MAX_LENGTH) },
  { type: 'media:added', media },
  { type: 'play:state', play: { taskId: 't1', status: 'ready', url: 'http://localhost:5000', port: 5000 } },
  { type: 'notify', title: 'a', body: 'b', level: 'info' },
  { type: 'notify', title: 'a', body: 'b', level: 'error', taskId: 't1' },
]

const validClient: unknown[] = [
  { type: 'pty:input', sessionId: 's1', data: 'ls\n' },
  { type: 'pty:resize', sessionId: 's1', cols: 80, rows: 24 },
  { type: 'pty:subscribe', sessionId: 's1' },
  { type: 'pty:unsubscribe', sessionId: 's1' },
]

const nonObjects: unknown[] = [null, undefined, 'pty:data', '{"type":"pty:data"}', [], [{ type: 'pty:data' }], 0, true]

describe('isServerMessage', () => {
  it.each(validServer)('returns true for a valid message %j', (message) => {
    expect(isServerMessage(message)).toBe(true)
  })

  it('returns false when type is unknown', () => {
    expect(isServerMessage({ type: 'nope' })).toBe(false)
  })

  it('returns false when type is missing', () => {
    expect(isServerMessage({ sessionId: 's1', data: 'x' })).toBe(false)
  })

  it('returns false when a required field is missing', () => {
    expect(isServerMessage({ type: 'pty:data', sessionId: 's1' })).toBe(false)
  })

  it('returns false when a field has the wrong type', () => {
    expect(isServerMessage({ type: 'pty:data', sessionId: 1, data: 'x' })).toBe(false)
  })

  it('returns false for an unknown column in task:moved', () => {
    expect(isServerMessage({ type: 'task:moved', taskId: 't1', column: 'x', order: 0 })).toBe(false)
  })

  it('returns false for a negative order in task:moved', () => {
    expect(isServerMessage({ type: 'task:moved', taskId: 't1', column: 'todo', order: -1 })).toBe(false)
  })

  it('returns false for a task:progress line over the max length', () => {
    expect(isServerMessage({ type: 'task:progress', taskId: 't1', line: 'x'.repeat(TASK_PROGRESS_MAX_LENGTH + 1) })).toBe(false)
  })

  it('returns false for a task:progress with a missing or non-string field', () => {
    expect(isServerMessage({ type: 'task:progress', taskId: 't1' })).toBe(false)
    expect(isServerMessage({ type: 'task:progress', line: 'x' })).toBe(false)
    expect(isServerMessage({ type: 'task:progress', taskId: 't1', line: 1 })).toBe(false)
  })

  it('returns false for a task:progress with a non-string sessionId or non-boolean permission', () => {
    expect(isServerMessage({ type: 'task:progress', taskId: 't1', line: 'x', sessionId: 1 })).toBe(false)
    expect(isServerMessage({ type: 'task:progress', taskId: 't1', line: 'x', permission: 'true' })).toBe(false)
  })

  it('returns false for an unknown notify level', () => {
    expect(isServerMessage({ type: 'notify', title: 'a', body: 'b', level: 'fatal' })).toBe(false)
  })

  it('returns false when exitCode is set on a non-exited session', () => {
    expect(isServerMessage({ type: 'session:status', session: { ...session, exitCode: 0 } })).toBe(false)
  })

  it('returns false when an exited session has no exitCode', () => {
    expect(isServerMessage({ type: 'session:status', session: { ...session, status: 'exited' } })).toBe(false)
  })

  it('returns false for an out-of-range play port', () => {
    expect(isServerMessage({ type: 'play:state', play: { taskId: 't1', status: 'ready', port: 70000 } })).toBe(false)
  })

  it.each(nonObjects)('returns false without throwing for %j', (value) => {
    expect(isServerMessage(value)).toBe(false)
  })
})

describe('isClientMessage', () => {
  it.each(validClient)('returns true for a valid message %j', (message) => {
    expect(isClientMessage(message)).toBe(true)
  })

  it('returns false when type is unknown', () => {
    expect(isClientMessage({ type: 'pty:nope', sessionId: 's1' })).toBe(false)
  })

  it('returns false for a server-only message type', () => {
    expect(isClientMessage({ type: 'pty:data', sessionId: 's1', data: 'x' })).toBe(false)
  })

  it('returns false when a required field is missing', () => {
    expect(isClientMessage({ type: 'pty:input', sessionId: 's1' })).toBe(false)
    expect(isClientMessage({ type: 'pty:subscribe' })).toBe(false)
  })

  it('returns false when a field has the wrong type', () => {
    expect(isClientMessage({ type: 'pty:input', sessionId: 's1', data: 1 })).toBe(false)
  })

  it('accepts the cols/rows boundary values 1 and 1000', () => {
    expect(isClientMessage({ type: 'pty:resize', sessionId: 's1', cols: 1, rows: 1 })).toBe(true)
    expect(isClientMessage({ type: 'pty:resize', sessionId: 's1', cols: 1000, rows: 1000 })).toBe(true)
  })

  it.each([0, -1, 1.5, 1001, NaN, Infinity, '80'])('returns false for pty:resize cols=%j', (cols) => {
    expect(isClientMessage({ type: 'pty:resize', sessionId: 's1', cols, rows: 24 })).toBe(false)
  })

  it.each([0, -1, 1.5, 1001, NaN, Infinity, '24'])('returns false for pty:resize rows=%j', (rows) => {
    expect(isClientMessage({ type: 'pty:resize', sessionId: 's1', cols: 80, rows })).toBe(false)
  })

  it.each(nonObjects)('returns false without throwing for %j', (value) => {
    expect(isClientMessage(value)).toBe(false)
  })
})
