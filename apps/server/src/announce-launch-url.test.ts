import { describe, expect, it, vi } from 'vitest'
import { announceLaunchUrl, type AnnounceLaunchUrlOptions } from './announce-launch-url.js'
import type { DevOriginCheckResult } from './dev-origin-probe.js'

const DEV_ORIGIN = 'http://localhost:5173'
const LAUNCH_URL = `${DEV_ORIGIN}/#code=secret-launch-code`

function setup(overrides: Partial<AnnounceLaunchUrlOptions> & { result?: DevOriginCheckResult } = {}) {
  const { result = 'verified', ...rest } = overrides
  const options = {
    url: LAUNCH_URL,
    devOrigin: DEV_ORIGIN,
    shouldOpenBrowser: true,
    verifyDevOrigin: vi.fn(async () => result),
    openBrowser: vi.fn(),
    ...rest,
    log: vi.fn<(message: string) => void>(),
    logError: vi.fn<(message: string) => void>(),
  }
  return options
}

function everythingLogged(options: ReturnType<typeof setup>): string {
  return [...options.log.mock.calls, ...options.logError.mock.calls].flat().join('\n')
}

describe('announceLaunchUrl', () => {
  it('does not open the launch URL when another process holds the dev origin', async () => {
    const options = setup({ result: 'foreign' })

    await announceLaunchUrl(options)

    expect(options.openBrowser).not.toHaveBeenCalled()
  })

  it('does not print the launch code when another process holds the dev origin', async () => {
    const options = setup({ result: 'foreign' })

    await announceLaunchUrl(options)

    expect(everythingLogged(options)).not.toContain('secret-launch-code')
  })

  it('explains that another process is using the dev origin', async () => {
    const options = setup({ result: 'foreign' })

    await announceLaunchUrl(options)

    expect(options.logError).toHaveBeenCalledWith(expect.stringContaining(`Another process is using ${DEV_ORIGIN}`))
  })

  it('does not open the launch URL when the dev server cannot be reached', async () => {
    const options = setup({ result: 'unreachable' })

    await announceLaunchUrl(options)

    expect(options.openBrowser).not.toHaveBeenCalled()
  })

  it('does not open the launch URL when the check itself throws', async () => {
    const options = setup({ verifyDevOrigin: vi.fn(async () => { throw new Error('ENOTFOUND') }) })

    await announceLaunchUrl(options)

    expect(options.openBrowser).not.toHaveBeenCalled()
  })

  it('opens the launch URL once the dev origin is verified', async () => {
    const options = setup({ result: 'verified' })

    await announceLaunchUrl(options)

    expect(options.openBrowser).toHaveBeenCalledWith(LAUNCH_URL)
  })

  it('prints the launch URL once the dev origin is verified', async () => {
    const options = setup({ result: 'verified' })

    await announceLaunchUrl(options)

    expect(options.log).toHaveBeenCalledWith(expect.stringContaining(LAUNCH_URL))
  })

  it('opens the launch URL without checking when there is no dev origin (production)', async () => {
    const options = setup({ devOrigin: undefined, url: 'http://127.0.0.1:4317/#code=x' })

    await announceLaunchUrl(options)

    expect(options.verifyDevOrigin).not.toHaveBeenCalled()
  })

  it('does not open the browser when opening is disabled', async () => {
    const options = setup({ shouldOpenBrowser: false })

    await announceLaunchUrl(options)

    expect(options.openBrowser).not.toHaveBeenCalled()
  })
})
