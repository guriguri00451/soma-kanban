import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import NotifySettings from './NotifySettings.svelte'
import { NotifySettingsStore } from './settings.svelte'

let component: ReturnType<typeof mount> | undefined

class FakeNotification {
  static permission: NotificationPermission = 'default'
  static requestPermission = vi.fn(async () => {
    FakeNotification.permission = 'granted'
    return 'granted' as NotificationPermission
  })
  static instances: FakeNotification[] = []
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    FakeNotification.instances.push(this)
  }
}

function render(settings = new NotifySettingsStore()) {
  component = mount(NotifySettings, { target: document.body, props: { settings } })
  flushSync()
  return settings
}
const button = (text: string) =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined

beforeEach(() => {
  FakeNotification.permission = 'default'
  FakeNotification.requestPermission.mockClear()
  FakeNotification.instances = []
  vi.stubGlobal('Notification', FakeNotification)
  vi.stubGlobal('localStorage', { getItem: vi.fn(() => null), setItem: vi.fn() })
})

afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('NotifySettings', () => {
  it('does not ask for permission just by being rendered', () => {
    render()
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
  })

  it('asks for permission only after pressing the enable button, then enables browser notifications', async () => {
    const settings = new NotifySettingsStore()
    settings.update({ browser: false })
    render(settings)
    button('通知を有効にする')!.click()
    await tick()
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1)
    expect(settings.value.browser).toBe(true)
  })

  it('explains how to unblock when permission is denied, without offering the request', () => {
    FakeNotification.permission = 'denied'
    render()
    expect(document.body.textContent).toContain('ブラウザのサイトの設定で通知を許可')
    expect(button('通知を有効にする')).toBeUndefined()
  })

  it('works when Notification is unsupported', () => {
    vi.stubGlobal('Notification', undefined)
    render()
    expect(document.body.textContent).toContain('対応していません')
  })

  it('toggles sound and changes the volume through the stored settings', () => {
    const settings = render()
    const checkbox = document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!
    checkbox.click()
    expect(settings.value.sound).toBe(false)
    checkbox.click()
    const slider = document.querySelector<HTMLInputElement>('[aria-label="音量"]')!
    slider.value = '0.8'
    slider.dispatchEvent(new Event('input', { bubbles: true }))
    expect(settings.value.volume).toBe(0.8)
  })

  it('mentions that macOS notifications are always on and offers no toggle for them', () => {
    render()
    expect(document.body.textContent).toContain('macOS 通知は常に有効')
    expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(2)
  })

  it('shows a test notification when permission is granted', () => {
    FakeNotification.permission = 'granted'
    render()
    button('テスト通知')!.click()
    expect(FakeNotification.instances).toHaveLength(1)
  })

  it('names every control', () => {
    render()
    for (const b of document.querySelectorAll('button')) expect(b.textContent?.trim()).toBeTruthy()
    expect(document.querySelector('section')?.getAttribute('aria-labelledby')).toBe('notify-settings-heading')
  })
})
