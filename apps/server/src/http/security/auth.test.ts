import { describe, expect, it } from 'vitest'
import { PERSISTED_SESSION_TTL_MS, createAuthContext, digestToken, type SessionDigest } from './auth.js'

const TOKEN = 'm'.repeat(64)
const PORT = 4317
const NOW = 1_765_000_000_000
const RESTORED_TOKEN = 'c'.repeat(64)

function createWithRestored(clock: { now: number }, expiresAt = NOW + 1_000) {
  return createAuthContext({
    token: TOKEN,
    port: PORT,
    now: () => clock.now,
    restoredSessions: [{ digest: digestToken(RESTORED_TOKEN), expiresAt }],
  })
}

describe('restored sessions', () => {
  it('authorizes the token matching a restored digest', () => {
    const auth = createWithRestored({ now: NOW })
    expect(auth.isAuthorizedToken(RESTORED_TOKEN)).toBe(true)
  })

  it('rejects a restored token once its expiry has passed', () => {
    const clock = { now: NOW }
    const auth = createWithRestored(clock)
    clock.now = NOW + 1_000
    expect(auth.isAuthorizedToken(RESTORED_TOKEN)).toBe(false)
  })

  it('does not authorize the digest itself as a token', () => {
    const auth = createWithRestored({ now: NOW })
    expect(auth.isAuthorizedToken(digestToken(RESTORED_TOKEN))).toBe(false)
  })

  it('ignores malformed restored digests instead of throwing', () => {
    const auth = createAuthContext({ token: TOKEN, port: PORT, restoredSessions: [{ digest: 'zz', expiresAt: NOW }] })
    expect(auth.isAuthorizedToken('zz')).toBe(false)
  })
})

describe('onSessionIssued', () => {
  function exchangeWithRecorder() {
    const issued: SessionDigest[] = []
    const auth = createAuthContext({
      token: TOKEN,
      port: PORT,
      now: () => NOW,
      onSessionIssued: (digest, expiresAt) => issued.push({ digest, expiresAt }),
    })
    const sessionToken = auth.exchangeLaunchCode(auth.launchCode)
    return { issued, sessionToken }
  }

  it('is called with the digest of the issued token', () => {
    const { issued, sessionToken } = exchangeWithRecorder()
    expect(issued.map((entry) => entry.digest)).toEqual([digestToken(sessionToken!)])
  })

  it('is never given the token itself', () => {
    const { issued, sessionToken } = exchangeWithRecorder()
    expect(JSON.stringify(issued)).not.toContain(sessionToken)
  })

  it('reports an absolute expiry 12 hours after issuance', () => {
    const { issued } = exchangeWithRecorder()
    expect(issued[0]?.expiresAt).toBe(NOW + PERSISTED_SESSION_TTL_MS)
  })

  it('is not called when the exchange fails', () => {
    const issued: string[] = []
    const auth = createAuthContext({ token: TOKEN, port: PORT, onSessionIssued: (digest) => issued.push(digest) })
    auth.exchangeLaunchCode('0'.repeat(32))
    expect(issued).toEqual([])
  })
})

describe('sessions without persistence options', () => {
  it('keeps an exchanged token valid with no expiry', () => {
    const clock = { now: NOW }
    const auth = createAuthContext({ token: TOKEN, port: PORT, now: () => clock.now })
    const sessionToken = auth.exchangeLaunchCode(auth.launchCode)!
    clock.now = NOW + PERSISTED_SESSION_TTL_MS * 10
    expect(auth.isAuthorizedToken(sessionToken)).toBe(true)
  })
})
