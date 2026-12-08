import { describe, expect, it } from 'vitest'
import {
  createDevProxyProbe,
  DEV_PROBE_HEADER,
  DEV_PROBE_PATH,
  describeUnverifiedDevProxy,
  verifyDevProxy,
  type ProbeFetch,
} from './dev-proxy-probe.js'
import { createApp } from './http/app.js'

const ORIGIN = 'http://localhost:5173'
const NONCE = 'a'.repeat(32)

function connectionRefused(): Promise<never> {
  return Promise.reject(new TypeError('fetch failed'))
}

// 実時間を使わず、sleep で時計を進める
function fakeClock() {
  let current = 0
  return {
    now: () => current,
    sleep: async (ms: number) => {
      current += ms
    },
  }
}

describe('createDevProxyProbe', () => {
  it('is observed when the probe path arrives with the matching nonce', () => {
    const probe = createDevProxyProbe(NONCE)
    probe.observe(DEV_PROBE_PATH, NONCE)
    expect(probe.isObserved()).toBe(true)
  })

  it('is not observed when the nonce differs', () => {
    const probe = createDevProxyProbe(NONCE)
    probe.observe(DEV_PROBE_PATH, 'b'.repeat(32))
    expect(probe.isObserved()).toBe(false)
  })

  it('is not observed when the nonce header is missing', () => {
    const probe = createDevProxyProbe(NONCE)
    probe.observe(DEV_PROBE_PATH, undefined)
    expect(probe.isObserved()).toBe(false)
  })

  it('is not observed on another path even with the matching nonce', () => {
    const probe = createDevProxyProbe(NONCE)
    probe.observe('/api/health', NONCE)
    expect(probe.isObserved()).toBe(false)
  })

  it('generates a different nonce each time by default', () => {
    expect(createDevProxyProbe().nonce).not.toBe(createDevProxyProbe().nonce)
  })
})

describe('verifyDevProxy', () => {
  it('returns verified when the request reaches this server through the proxy', async () => {
    const probe = createDevProxyProbe(NONCE)
    const fetchThroughProxy: ProbeFetch = async (_url, init) => {
      probe.observe(DEV_PROBE_PATH, init.headers[DEV_PROBE_HEADER])
      return {}
    }
    const verdict = await verifyDevProxy({ origin: ORIGIN, probe, fetch: fetchThroughProxy, ...fakeClock() })
    expect(verdict).toBe('verified')
  })

  it('returns foreign when another process answers without forwarding', async () => {
    const probe = createDevProxyProbe(NONCE)
    const verdict = await verifyDevProxy({ origin: ORIGIN, probe, fetch: async () => ({}), ...fakeClock() })
    expect(verdict).toBe('foreign')
  })

  it('returns unreachable when nothing answers before the timeout', async () => {
    const probe = createDevProxyProbe(NONCE)
    const verdict = await verifyDevProxy({
      origin: ORIGIN,
      probe,
      fetch: connectionRefused,
      timeoutMs: 1_000,
      intervalMs: 100,
      ...fakeClock(),
    })
    expect(verdict).toBe('unreachable')
  })

  it('keeps retrying until the dev server starts', async () => {
    const probe = createDevProxyProbe(NONCE)
    let attempts = 0
    const startsOnThirdAttempt: ProbeFetch = async (_url, init) => {
      attempts += 1
      if (attempts < 3) return connectionRefused()
      probe.observe(DEV_PROBE_PATH, init.headers[DEV_PROBE_HEADER])
      return {}
    }
    const verdict = await verifyDevProxy({ origin: ORIGIN, probe, fetch: startsOnThirdAttempt, ...fakeClock() })
    expect(verdict).toBe('verified')
  })

  it('sends the probe to the dev origin with the nonce header', async () => {
    const probe = createDevProxyProbe(NONCE)
    const requests: Array<{ url: string; nonce: string | undefined }> = []
    await verifyDevProxy({
      origin: ORIGIN,
      probe,
      fetch: async (url, init) => {
        requests.push({ url, nonce: init.headers[DEV_PROBE_HEADER] })
        return {}
      },
      ...fakeClock(),
    })
    expect(requests).toEqual([{ url: `${ORIGIN}${DEV_PROBE_PATH}`, nonce: NONCE }])
  })
})

describe('describeUnverifiedDevProxy', () => {
  it('names the origin and says the launch URL is withheld for a foreign process', () => {
    const message = describeUnverifiedDevProxy('foreign', ORIGIN)
    expect(message).toMatch(/http:\/\/localhost:5173 is used by another process[\s\S]*not printing the launch URL/)
  })

  it('says the dev server may have failed to start when unreachable', () => {
    expect(describeUnverifiedDevProxy('unreachable', ORIGIN)).toMatch(/may have failed to start/)
  })
})

describe('createApp with devProxyProbe', () => {
  const PORT = 4317
  const TOKEN = 't'.repeat(64)
  const devOrigins = [ORIGIN]

  function probeRequest(nonce: string) {
    return new Request(`http://localhost:5173${DEV_PROBE_PATH}`, {
      headers: { host: 'localhost:5173', [DEV_PROBE_HEADER]: nonce },
    })
  }

  it('records the probe that arrives via the dev origin', async () => {
    const probe = createDevProxyProbe(NONCE)
    const app = createApp({ token: TOKEN, port: PORT, devOrigins, devProxyProbe: probe })
    await app.fetch(probeRequest(NONCE))
    expect(probe.isObserved()).toBe(true)
  })

  // 公開 API を増やさない: 目印が合っていても応答は未認証のまま
  it('still answers the probe with 401', async () => {
    const app = createApp({ token: TOKEN, port: PORT, devOrigins, devProxyProbe: createDevProxyProbe(NONCE) })
    const response = await app.fetch(probeRequest(NONCE))
    expect(response.status).toBe(401)
  })
})
