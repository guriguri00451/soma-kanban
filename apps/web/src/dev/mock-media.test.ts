import { afterEach, describe, expect, it } from 'vitest'
import { createMockServer } from './mock-api'
import { installMediaMock } from './mock-media'

const originalFetch = globalThis.fetch

describe('installMediaMock', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('t-7 に横長と縦長の画像、t-8 に動画を返す', async () => {
    const server = createMockServer()
    installMediaMock(server)
    const kindsOf = (taskId: string) => server.state.media.filter((m) => m.taskId === taskId).map((m) => m.kind)
    expect(kindsOf('t-7')).toEqual(['image', 'image'])
    expect(kindsOf('t-8')).toEqual(['video'])
  })

  it('メディアのファイルを content-type 付きで返す', async () => {
    installMediaMock(createMockServer())
    const response = await fetch('/api/media/m-3/file')
    expect((await response.blob()).type).toBe('video/mp4')
  })

  it('存在しないメディアは 404', async () => {
    installMediaMock(createMockServer())
    expect((await fetch('/api/media/none/file')).status).toBe(404)
  })

  it('赤ペンの送信が成功する', async () => {
    installMediaMock(createMockServer())
    const response = await fetch('/api/annotations', {
      method: 'POST',
      body: JSON.stringify({ mediaId: 'm-1', strokes: [], comment: 'ここを直して' }),
    })
    expect(response.status).toBe(201)
  })
})
