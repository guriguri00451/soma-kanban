import { describe, expect, it } from 'vitest'
import { ApiError } from '../../../lib/api/client'
import { classifyFinishError, toSafeExternalUrl } from './finish-state'

describe('toSafeExternalUrl', () => {
  it.each(['https://github.com/o/r/pull/1', 'http://example.com/pr'])('%s はそのまま許す', (url) => {
    expect(toSafeExternalUrl(url)).toBe(new URL(url).href)
  })

  it.each(['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'ftp://example.com', '/relative', '', 'not a url'])(
    '%j は出さない',
    (url) => {
      expect(toSafeExternalUrl(url)).toBeUndefined()
    },
  )
})

describe('classifyFinishError', () => {
  it('409 の head_mismatch は HEAD 不一致', () => {
    expect(classifyFinishError(new ApiError('conflict', 409, 'head_mismatch'))).toEqual({ kind: 'head_mismatch' })
  })

  it('409 でも別の文言（完了済みの再送）は HEAD 不一致にしない', () => {
    expect(classifyFinishError(new ApiError('conflict', 409, 'このタスクは完了処理が済んでいます'))).toEqual({
      kind: 'conflict',
      message: 'このタスクは完了処理が済んでいます',
    })
  })

  it('422 などは一般のエラー', () => {
    expect(classifyFinishError(new ApiError('git_error', 422, 'push に失敗しました'))).toEqual({
      kind: 'error',
      message: 'push に失敗しました',
    })
  })
})
