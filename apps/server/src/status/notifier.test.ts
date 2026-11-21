import { afterEach, describe, expect, it, vi } from 'vitest'
import { createNotifier, type Notice } from './notifier.js'

const notice: Notice = { title: '完了', body: 'タスク', level: 'success', taskId: 't1' }
const makeExec = () => vi.fn() as unknown as ReturnType<typeof vi.fn> & typeof import('node:child_process').execFile
const scriptOf = (exec: ReturnType<typeof vi.fn>) => (exec.mock.calls[0]?.[1] as string[])[1] as string

afterEach(() => vi.restoreAllMocks())

describe('createNotifier', () => {
  it('delivers notices to onNotice listeners until unsubscribed', () => {
    const notifier = createNotifier({})
    const listener = vi.fn()
    const off = notifier.onNotice(listener)
    notifier.notify(notice)
    off()
    notifier.notify(notice)
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(notice)
  })

  it('calls osascript with an argument array (no shell) on darwin', () => {
    const exec = makeExec()
    createNotifier({ enableMac: true, execFile: exec, platform: 'darwin' }).notify(notice)
    expect(exec).toHaveBeenCalledTimes(1)
    const [command, args] = exec.mock.calls[0] as [string, string[]]
    expect(command).toBe('osascript')
    expect(args).toEqual(['-e', 'display notification "タスク" with title "完了"'])
  })

  it('escapes quotes, backslashes and newlines in title and body', () => {
    const exec = makeExec()
    createNotifier({ enableMac: true, execFile: exec, platform: 'darwin' })
      .notify({ title: 'a"b\\c\nd', body: '" & do shell script "x"\r\n', level: 'info' })
    expect(scriptOf(exec)).toBe('display notification "\\" & do shell script \\"x\\"  " with title "a\\"b\\\\c d"')
  })

  it('truncates title to 80 and body to 200 characters', () => {
    const exec = makeExec()
    createNotifier({ enableMac: true, execFile: exec, platform: 'darwin' })
      .notify({ title: 't'.repeat(100), body: 'b'.repeat(300), level: 'info' })
    expect(scriptOf(exec)).toBe(`display notification "${'b'.repeat(200)}" with title "${'t'.repeat(80)}"`)
  })

  it('does not call execFile when platform is not darwin', () => {
    const exec = makeExec()
    createNotifier({ enableMac: true, execFile: exec, platform: 'linux' }).notify(notice)
    expect(exec).not.toHaveBeenCalled()
  })

  it('does not call execFile when enableMac is false', () => {
    const exec = makeExec()
    createNotifier({ enableMac: false, execFile: exec, platform: 'darwin' }).notify(notice)
    expect(exec).not.toHaveBeenCalled()
  })

  it('does not throw and warns only the error kind when osascript fails', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const exec = vi.fn((_c: string, _a: string[], cb: (e: Error) => void) => cb(Object.assign(new Error('secret タスク'), { code: 'ENOENT' })))
    const notifier = createNotifier({ enableMac: true, execFile: exec as never, platform: 'darwin' })
    expect(() => notifier.notify(notice)).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]?.[0])).toContain('ENOENT')
    expect(String(warn.mock.calls[0]?.[0])).not.toContain('タスク')
  })

  it('does not throw when execFile throws synchronously', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const exec = vi.fn(() => { throw new Error('boom') })
    const notifier = createNotifier({ enableMac: true, execFile: exec as never, platform: 'darwin' })
    expect(() => notifier.notify(notice)).not.toThrow()
  })
})
