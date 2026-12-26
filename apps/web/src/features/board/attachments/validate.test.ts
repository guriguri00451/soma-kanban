import { describe, expect, it } from 'vitest'
import { checkAttachmentFiles } from './validate'

const file = (name: string, type: string, size = 1000) => new File([new Uint8Array(size)], name, { type })

describe('checkAttachmentFiles', () => {
  it('accepts PNG and JPEG', () => {
    const { accepted, errors } = checkAttachmentFiles([file('a.png', 'image/png'), file('b.jpg', 'image/jpeg')], 0)
    expect(accepted).toHaveLength(2)
    expect(errors).toEqual([])
  })

  it('rejects other formats with the file name', () => {
    const { accepted, errors } = checkAttachmentFiles([file('anim.gif', 'image/gif')], 0)
    expect(accepted).toEqual([])
    expect(errors[0]).toContain('「anim.gif」')
    expect(errors[0]).toContain('PNG / JPEG')
  })

  it('accepts a file over 10MB because there is no size limit', () => {
    const result = checkAttachmentFiles([file('big.png', 'image/png', 10 * 1024 * 1024 + 1)], 0)
    expect(result.accepted).toHaveLength(1)
    expect(result.errors).toEqual([])
  })

  it('rejects an empty file', () => {
    expect(checkAttachmentFiles([file('empty.png', 'image/png', 0)], 0).errors[0]).toContain('空')
  })

  it('accepts up to the per-task limit counting existing attachments, then rejects the rest', () => {
    const files = [1, 2, 3].map((n) => file(`${n}.png`, 'image/png'))
    const { accepted, errors } = checkAttachmentFiles(files, 3)
    expect(accepted.map((f) => f.name)).toEqual(['1.png', '2.png'])
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('5 枚まで')
  })
})
