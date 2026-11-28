import { describe, expect, it } from 'vitest'
import { assertSafeTerminalPath, buildAttachmentPrompt, supportsImagePathPrompt, UnsafeAttachmentPathError } from './prompt.js'

describe('supportsImagePathPrompt', () => {
  it.each([['claude', true], ['/usr/local/bin/claude', true], ['codex', false], ['gemini', false], ['claude-evil', false]])(
    '%s -> %s', (command, expected) => { expect(supportsImagePathPrompt(command)).toBe(expected) })
})

describe('buildAttachmentPrompt', () => {
  it('quotes each path and does not start with a command trigger character', () => {
    const prompt = buildAttachmentPrompt(['/w/.soma/attachments/a.png', '/w/with space/b.jpg'])
    expect(prompt).toBe('Reference images for this task (read each file with the Read tool before starting): "/w/.soma/attachments/a.png" "/w/with space/b.jpg"')
    expect(prompt).not.toMatch(/^[/!#@]/)
  })

  it('keeps non-ASCII paths as they are', () => {
    expect(buildAttachmentPrompt(['/w/日本語 dir/a.png'])).toContain('"/w/日本語 dir/a.png"')
  })

  it('rejects an empty list', () => {
    expect(() => buildAttachmentPrompt([])).toThrow(RangeError)
  })

  it.each([
    ['newline', '/w/a\nb.png'],
    ['carriage return', '/w/a\rb.png'],
    ['escape sequence', '/w/\u001b[31m.png'],
    ['DEL', '/w/a\u007f.png'],
    ['C1 control', '/w/a\u009b.png'],
    ['bidi override', '/w/a‮.png'],
    ['line separator', '/w/a .png'],
    ['double quote', '/w/a".png'],
    ['single quote', "/w/a'.png"],
    ['backtick', '/w/`id`.png'],
    ['relative path', 'w/a.png'],
  ])('rejects a path with %s instead of sanitizing it', (_name, filePath) => {
    expect(() => buildAttachmentPrompt([filePath])).toThrow(UnsafeAttachmentPathError)
  })

  it('rejects the whole prompt when only one of several paths is unsafe', () => {
    expect(() => buildAttachmentPrompt(['/w/ok.png', '/w/bad\n.png'])).toThrow(UnsafeAttachmentPathError)
  })

  it('assertSafeTerminalPath returns a safe path unchanged', () => {
    expect(assertSafeTerminalPath('/w/ok.png')).toBe('/w/ok.png')
  })
})
