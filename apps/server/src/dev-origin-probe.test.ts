import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp } from './http/app.js'
import { createDevOriginProbe, verifyDevOrigin, type SendProbe } from './dev-origin-probe.js'

const TOKEN = 'a'.repeat(64)
const LOOPBACK = [{ address: '127.0.0.1', family: 4 }]
const resolveLoopback = async () => LOOPBACK

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))))
})

function listen(server: Server): Promise<number> {
  servers.push(server)
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}

// Vite の proxy と同じく Host をそのまま渡して転送する。転送先はアプリ起動後に決まるので関数で受け取る
function createForwardingProxy(targetPort: () => number): Server {
  return createServer((clientReq: IncomingMessage, clientRes: ServerResponse) => {
    const upstream = request(
      { host: '127.0.0.1', port: targetPort(), method: clientReq.method, path: clientReq.url, headers: clientReq.headers },
      (upstreamRes) => {
        clientRes.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
        upstreamRes.pipe(clientRes)
      },
    )
    clientReq.pipe(upstream)
  })
}

async function startAppBehindProxy() {
  const probe = createDevOriginProbe()
  let appPort = 0
  const proxyPort = await listen(createForwardingProxy(() => appPort))
  // アプリの Host 検査を proxy の Host で通すため、proxy のオリジンを dev 許可オリジンにする
  const origin = `http://127.0.0.1:${proxyPort}`
  appPort = await freePort()
  const app = createApp({ token: TOKEN, port: appPort, devOrigins: [origin], devOriginProbe: probe })
  const appServer = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: appPort }) as Server
  servers.push(appServer)
  await new Promise((resolve) => appServer.once('listening', resolve))
  return { probe, origin }
}

describe('verifyDevOrigin', () => {
  it('returns verified when the origin proxies the probe to this server', async () => {
    const { probe, origin } = await startAppBehindProxy()

    const result = await verifyDevOrigin({ origin, probe, resolveAddresses: resolveLoopback, timeoutMs: 1_000 })

    expect(result).toBe('verified')
  })

  it('returns foreign when another process answers on the origin', async () => {
    const foreignPort = await listen(createServer((_req, res) => res.end('<html>other app</html>')))

    const result = await verifyDevOrigin({
      origin: `http://127.0.0.1:${foreignPort}`,
      probe: createDevOriginProbe(),
      resolveAddresses: resolveLoopback,
      timeoutMs: 1_000,
    })

    expect(result).toBe('foreign')
  })

  it('returns unreachable when nothing listens on the origin until the timeout', async () => {
    const port = await freePort()

    const result = await verifyDevOrigin({
      origin: `http://127.0.0.1:${port}`,
      probe: createDevOriginProbe(),
      resolveAddresses: resolveLoopback,
      timeoutMs: 100,
      retryIntervalMs: 20,
    })

    expect(result).toBe('unreachable')
  })

  it('returns foreign when one of the resolved addresses is held by another process', async () => {
    const probe = createDevOriginProbe()
    // IPv6 側はこのサーバに届き、IPv4 側は別プロセスが応答する
    const sendProbe: SendProbe = async ({ family, nonce }) => {
      if (family === 6) probe.receive(nonce)
      return 'answered'
    }

    const result = await verifyDevOrigin({
      origin: 'http://localhost:5173',
      probe,
      sendProbe,
      resolveAddresses: async () => [{ address: '::1', family: 6 }, { address: '127.0.0.1', family: 4 }],
      timeoutMs: 100,
    })

    expect(result).toBe('foreign')
  })

  it('returns verified when one address reaches this server and the other refuses connections', async () => {
    const probe = createDevOriginProbe()
    const sendProbe: SendProbe = async ({ family, nonce }) => {
      if (family === 4) return 'refused'
      probe.receive(nonce)
      return 'answered'
    }

    const result = await verifyDevOrigin({
      origin: 'http://localhost:5173',
      probe,
      sendProbe,
      resolveAddresses: async () => [{ address: '::1', family: 6 }, { address: '127.0.0.1', family: 4 }],
      timeoutMs: 100,
    })

    expect(result).toBe('verified')
  })

  it('retries until the dev server starts answering', async () => {
    const probe = createDevOriginProbe()
    let attempts = 0
    const sendProbe: SendProbe = async ({ nonce }) => {
      attempts += 1
      if (attempts < 3) return 'refused'
      probe.receive(nonce)
      return 'answered'
    }

    const result = await verifyDevOrigin({
      origin: 'http://127.0.0.1:5173',
      probe,
      sendProbe,
      resolveAddresses: resolveLoopback,
      timeoutMs: 1_000,
      retryIntervalMs: 1,
    })

    expect(result).toBe('verified')
  })
})

describe('createDevOriginProbe', () => {
  it('rejects a nonce it did not issue', () => {
    const probe = createDevOriginProbe()
    probe.issueNonce()

    expect(probe.receive('0'.repeat(32))).toBe(false)
  })

  it('accepts an issued nonce only once', () => {
    const probe = createDevOriginProbe()
    const nonce = probe.issueNonce()
    probe.receive(nonce)

    expect(probe.receive(nonce)).toBe(false)
  })
})
