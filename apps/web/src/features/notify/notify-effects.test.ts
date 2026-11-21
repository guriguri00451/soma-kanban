import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync } from 'svelte'
import type { NotifyLevel } from '@soma-kanban/shared'
import { NotificationsStore } from '../../lib/stores/notifications.svelte'
import { DEFAULT_NOTIFICATION_TAG, startNotifyEffects } from './notify-effects'
import type { NotificationSettings } from './settings.svelte'

interface FakeOscillator {
  frequency: { value: number }
  start: ReturnType<typeof vi.fn>
}

function stubAudio() {
  const oscillators: FakeOscillator[] = []
  const resume = vi.fn(async () => undefined)
  class FakeAudioContext {
    state = 'suspended'
    currentTime = 0
    destination = {}
    resume = resume
    close = vi.fn(async () => undefined)
    createOscillator() {
      const oscillator = {
        frequency: { value: 0 },
        type: 'sine',
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      }
      oscillators.push(oscillator)
      return oscillator
    }
    createGain() {
      return { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() }
    }
  }
  vi.stubGlobal('AudioContext', FakeAudioContext)
  return { oscillators, resume, frequencies: () => oscillators.map((o) => o.frequency.value) }
}

class FakeNotification {
  static permission: NotificationPermission = 'granted'
  static instances: FakeNotification[] = []
  onclick: (() => void) | null = null
  close = vi.fn()
  constructor(
    readonly title: string,
    readonly options: NotificationOptions,
  ) {
    FakeNotification.instances.push(this)
  }
}

const setHidden = (isHidden: boolean) => Object.defineProperty(document, 'hidden', { configurable: true, get: () => isHidden })

const notify = (store: NotificationsStore, level: NotifyLevel = 'success', ...[taskId = 't-1']: [taskId?: string | null]) =>
  store.handleMessage({ type: 'notify', title: 'タイトル', body: '本文', level, taskId: taskId ?? undefined })

// テスト間で document のリスナーが残らないよう、起動したものは afterEach で止める
const stoppers: Array<() => void> = []

function start(over: Partial<NotificationSettings> = {}, onOpenTask?: (taskId: string) => void) {
  const notifications = new NotificationsStore()
  const settings = { value: { browser: true, sound: true, volume: 0.5, ...over } }
  const stop = startNotifyEffects({ stores: { notifications }, settings, onOpenTask })
  stoppers.push(stop)
  return { notifications, settings, stop }
}

beforeEach(() => {
  FakeNotification.permission = 'granted'
  FakeNotification.instances = []
  vi.stubGlobal('Notification', FakeNotification)
  setHidden(false)
  document.title = 'soma-kanban'
})

afterEach(() => {
  for (const stop of stoppers.splice(0)) stop()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('sound', () => {
  it('plays different tones for success, warning and error', () => {
    const audio = stubAudio()
    const { notifications } = start()
    const played = (level: NotifyLevel) => {
      audio.oscillators.length = 0
      notify(notifications, level)
      return audio.frequencies()
    }
    const success = played('success')
    const warning = played('warning')
    const error = played('error')
    expect(new Set([success.join(), warning.join(), error.join()]).size).toBe(3)
  })

  it('rises for success, repeats a note for warning and goes low for error', () => {
    const audio = stubAudio()
    const { notifications } = start()
    notify(notifications, 'success')
    const [first, second] = audio.frequencies()
    expect(second).toBeGreaterThan(first!)
    audio.oscillators.length = 0
    notify(notifications, 'warning')
    expect(audio.frequencies()).toHaveLength(2)
    expect(new Set(audio.frequencies()).size).toBe(1)
    audio.oscillators.length = 0
    notify(notifications, 'error')
    expect(audio.frequencies()[0]).toBeLessThan(first!)
  })

  it('stays silent when sound is disabled', () => {
    const audio = stubAudio()
    const { notifications } = start({ sound: false })
    notify(notifications)
    expect(audio.oscillators).toHaveLength(0)
  })

  it('stays silent at volume 0', () => {
    const audio = stubAudio()
    const { notifications } = start({ volume: 0 })
    notify(notifications)
    expect(audio.oscillators).toHaveLength(0)
  })

  it('does not throw when AudioContext does not exist', () => {
    const { notifications } = start()
    expect(() => notify(notifications)).not.toThrow()
  })

  it('does not throw when AudioContext construction fails', () => {
    vi.stubGlobal(
      'AudioContext',
      class {
        constructor() {
          throw new Error('not allowed')
        }
      },
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { notifications } = start()
    expect(() => notify(notifications)).not.toThrow()
  })

  it('resumes the AudioContext on the first click', () => {
    const audio = stubAudio()
    start()
    document.body.click()
    expect(audio.resume).toHaveBeenCalledTimes(1)
  })

  it('resumes the AudioContext on the first key press, only once', () => {
    const audio = stubAudio()
    start()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'b' }))
    expect(audio.resume).toHaveBeenCalledTimes(1)
  })
})

describe('browser notification', () => {
  it('is shown when granted and the tab is hidden', () => {
    setHidden(true)
    const { notifications } = start()
    notify(notifications)
    expect(FakeNotification.instances).toHaveLength(1)
    expect(FakeNotification.instances[0]!.title).toBe('タイトル')
    expect(FakeNotification.instances[0]!.options.body).toBe('本文')
  })

  it('is not shown while the tab is visible', () => {
    setHidden(false)
    const { notifications } = start()
    notify(notifications)
    expect(FakeNotification.instances).toHaveLength(0)
  })

  it.each(['default', 'denied'] as const)('is not shown when permission is %s', (permission) => {
    setHidden(true)
    FakeNotification.permission = permission
    const { notifications } = start()
    notify(notifications)
    expect(FakeNotification.instances).toHaveLength(0)
  })

  it('is not shown when the setting is off', () => {
    setHidden(true)
    const { notifications } = start({ browser: false })
    notify(notifications)
    expect(FakeNotification.instances).toHaveLength(0)
  })

  it('uses the task id as tag so notifications of one task replace each other', () => {
    setHidden(true)
    const { notifications } = start()
    notify(notifications, 'success', 't-9')
    expect(FakeNotification.instances[0]!.options.tag).toBe('t-9')
  })

  it('uses the default tag when there is no task id', () => {
    setHidden(true)
    const { notifications } = start()
    notify(notifications, 'info', null)
    expect(FakeNotification.instances[0]!.options.tag).toBe(DEFAULT_NOTIFICATION_TAG)
  })

  it('focuses the window and opens the task when clicked', () => {
    setHidden(true)
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {})
    const onOpenTask = vi.fn()
    const { notifications } = start({}, onOpenTask)
    notify(notifications, 'success', 't-3')
    FakeNotification.instances[0]!.onclick!()
    expect(focus).toHaveBeenCalled()
    expect(onOpenTask).toHaveBeenCalledWith('t-3')
  })

  it('does not throw when the Notification constructor throws', () => {
    setHidden(true)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal(
      'Notification',
      Object.assign(
        class {
          constructor() {
            throw new TypeError('Illegal constructor')
          }
        },
        { permission: 'granted' },
      ),
    )
    const { notifications } = start()
    expect(() => notify(notifications)).not.toThrow()
  })

  it('does not throw when Notification does not exist', () => {
    setHidden(true)
    vi.stubGlobal('Notification', undefined)
    const { notifications } = start()
    expect(() => notify(notifications)).not.toThrow()
  })
})

describe('tab title', () => {
  it('shows the unread count and restores the title at zero', () => {
    const { notifications } = start()
    notify(notifications)
    notify(notifications)
    flushSync()
    expect(document.title).toBe('(2) soma-kanban')
    notifications.markAllRead()
    flushSync()
    expect(document.title).toBe('soma-kanban')
  })

  it('restores the original title when stopped', () => {
    const { notifications, stop } = start()
    notify(notifications)
    flushSync()
    stop()
    expect(document.title).toBe('soma-kanban')
  })
})

describe('stop', () => {
  it('removes the subscription and the unlock listeners', () => {
    const audio = stubAudio()
    setHidden(true)
    const { notifications, stop } = start()
    stop()
    notify(notifications)
    document.body.click()
    expect(audio.oscillators).toHaveLength(0)
    expect(audio.resume).not.toHaveBeenCalled()
    expect(FakeNotification.instances).toHaveLength(0)
  })
})
