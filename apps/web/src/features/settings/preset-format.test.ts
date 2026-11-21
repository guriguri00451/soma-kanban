import { describe, expect, it } from 'vitest'
import { argsToText, envToText, parseArgs, parseEnv } from './preset-format'

describe('args text', () => {
  it('round-trips one argument per line', () => {
    const args = ['--model', 'opus', '--flag=a b']
    expect(parseArgs(argsToText(args))).toEqual(args)
  })

  it('ignores blank lines and handles CRLF', () => {
    expect(parseArgs('a\r\n\r\n  \nb\n')).toEqual(['a', 'b'])
  })

  it('does not interpret shell quotes', () => {
    expect(parseArgs('"quoted arg"')).toEqual(['"quoted arg"'])
  })

  it('returns an empty array for empty text', () => {
    expect(parseArgs('')).toEqual([])
  })
})

describe('env text', () => {
  it('parses KEY=VALUE lines', () => {
    expect(parseEnv('A=1\nB=two')).toEqual({ ok: true, env: { A: '1', B: 'two' } })
  })

  it('keeps "=" characters inside the value', () => {
    expect(parseEnv('URL=https://x.test/?a=b&c=d')).toEqual({ ok: true, env: { URL: 'https://x.test/?a=b&c=d' } })
  })

  it('allows an empty value', () => {
    expect(parseEnv('EMPTY=')).toEqual({ ok: true, env: { EMPTY: '' } })
  })

  it('skips blank lines', () => {
    expect(parseEnv('\nA=1\n\n  \nB=2\n')).toEqual({ ok: true, env: { A: '1', B: '2' } })
  })

  it('reports lines without "=" with their line number', () => {
    const result = parseEnv('A=1\nBROKEN')
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors).toEqual([{ line: 2, message: expect.stringContaining('2 行目') }])
  })

  it('reports invalid variable names', () => {
    expect(parseEnv('1BAD=x').ok).toBe(false)
    expect(parseEnv('=x').ok).toBe(false)
    expect(parseEnv('HAS SPACE=x').ok).toBe(false)
  })

  it('collects every invalid line instead of stopping at the first', () => {
    const result = parseEnv('bad\nA=1\nalso bad')
    expect(result.ok === false && result.errors.map((e) => e.line)).toEqual([1, 3])
  })

  it('round-trips through text', () => {
    const env = { A: '1', B: 'x=y' }
    expect(parseEnv(envToText(env))).toEqual({ ok: true, env })
  })
})
