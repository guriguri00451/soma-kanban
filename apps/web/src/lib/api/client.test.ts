import { describe, expect, it, vi } from 'vitest'
import { API_PATHS } from '@soma-kanban/shared'
import { ApiError, createApiClient } from './client'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('ApiClient', () => {
  it('returns the unwrapped payload without cookie credentials', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ projects: [{ id: 'p1' }] }))
    const api = createApiClient({ fetch: fetchMock })

    const projects = await api.listProjects()

    expect(projects).toEqual([{ id: 'p1' }])
    expect(fetchMock).toHaveBeenCalledWith(
      API_PATHS.projects,
      expect.objectContaining({ method: 'GET' }),
    )
    expect(fetchMock.mock.calls[0]?.[1]).not.toHaveProperty('credentials')
  })

  it('sends the JSON body and query string', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ tasks: [] }))
    const api = createApiClient({ fetch: fetchMock })

    await api.listTasks({ projectId: 'p 1' })

    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${API_PATHS.tasks}?projectId=p+1`)
  })

  it('posts a JSON body with a content-type header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ task: { id: 't1' } }))
    const api = createApiClient({ fetch: fetchMock })

    await api.moveTask('t1', { column: 'review', order: 2 })

    const [path, init] = fetchMock.mock.calls[0]!
    expect(path).toBe(API_PATHS.taskMove('t1'))
    expect(init).toMatchObject({ body: '{"column":"review","order":2}', headers: { 'content-type': 'application/json' } })
  })

  it('gets the finish preview and posts expectedHead to finish with an encoded id', async () => {
    const preview = { branch: 'b', baseBranch: 'main', commitCount: 1, diffStat: '', headSha: 'a'.repeat(40), canCreatePr: true }
    const fetchMock = vi.fn().mockResolvedValueOnce(json(preview)).mockResolvedValueOnce(json({ prUrl: 'https://example.com/pr/1' }))
    const api = createApiClient({ fetch: fetchMock })

    await expect(api.getFinishPreview('t/1')).resolves.toEqual(preview)
    await expect(api.finishTask('t/1', { expectedHead: 'abc' })).resolves.toEqual({ prUrl: 'https://example.com/pr/1' })

    expect(fetchMock.mock.calls[0]?.[0]).toBe(API_PATHS.taskFinishPreview('t%2F1'))
    expect(fetchMock.mock.calls[1]?.[0]).toBe(API_PATHS.taskFinish('t%2F1'))
    expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', body: '{"expectedHead":"abc"}' })
  })

  it('posts text-only feedback to an encoded task id', async () => {
    const response = { instruction: { id: 'i-1', comment: 'fix', sentAt: '2026-01-01T00:00:00.000Z' } }
    const fetchMock = vi.fn().mockResolvedValue(json(response, 201))
    const api = createApiClient({ fetch: fetchMock })

    await expect(api.createTaskFeedback('t/1', { comment: 'fix' })).resolves.toEqual(response)

    expect(fetchMock.mock.calls[0]?.[0]).toBe(API_PATHS.taskFeedback('t%2F1'))
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: '{"comment":"fix"}' })
  })

  it('resolves to undefined on 204', async () => {
    const api = createApiClient({ fetch: vi.fn().mockResolvedValue(new Response(null, { status: 204 })) })

    await expect(api.deleteTask('t1')).resolves.toBeUndefined()
  })

  it('throws ApiError with the server code and message on an ApiErrorBody failure', async () => {
    const body = { error: { code: 'not_found', message: 'task missing' } }
    const api = createApiClient({ fetch: vi.fn().mockResolvedValue(json(body, 404)) })

    const error = await api.deleteTask('t1').catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ code: 'not_found', status: 404, message: 'task missing' })
  })

  it('throws internal_error that names the request and status when the body is not JSON', async () => {
    const api = createApiClient({ fetch: vi.fn().mockResolvedValue(new Response('<html>Bad Gateway</html>', { status: 502 })) })

    const error = await api.listProjects().catch((e: unknown) => e)

    expect(error).toMatchObject({ code: 'internal_error', status: 502 })
    expect((error as ApiError).message).toContain('GET /api/projects')
    expect((error as ApiError).message).toContain('502')
  })

  it('throws internal_error with status 0 on a network error', async () => {
    const api = createApiClient({ fetch: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) })

    const error = await api.listProjects().catch((e: unknown) => e)

    expect(error).toMatchObject({ code: 'internal_error', status: 0 })
    expect((error as ApiError).message).toContain('Failed to fetch')
  })

  it('keeps an id containing a slash inside a single path segment', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    const api = createApiClient({ fetch: fetchMock })

    await api.deleteTask('a/b')

    const path = String(fetchMock.mock.calls[0]?.[0])
    expect(path.split('/')).toHaveLength(4) // '', 'api', 'tasks', '<id>'
  })
})

describe('ApiClient auth', () => {
  const headersOf = (fetchMock: ReturnType<typeof vi.fn>, index = 0) =>
    (fetchMock.mock.calls[index]![1] as RequestInit).headers as Record<string, string> | undefined

  it('adds a Bearer header when a token exists, together with content-type', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ task: { id: 't1' } }))
    const api = createApiClient({ fetch: fetchMock, getToken: () => 'tok-1' })

    await api.moveTask('t1', { column: 'review', order: 0 })

    expect(headersOf(fetchMock)).toEqual({ 'content-type': 'application/json', authorization: 'Bearer tok-1' })
  })

  it('sends no credentials option and no auth header without a token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ projects: [] }))
    const api = createApiClient({ fetch: fetchMock, getToken: () => undefined })

    await api.listProjects()

    expect(fetchMock.mock.calls[0]![1]).not.toHaveProperty('credentials')
    expect(headersOf(fetchMock)).toBeUndefined()
  })

  it('works with no arguments as before', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ projects: [] }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      await expect(createApiClient().listProjects()).resolves.toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('calls onUnauthorized on 401 and still throws ApiError', async () => {
    const onUnauthorized = vi.fn()
    const fetchMock = vi.fn().mockResolvedValue(json({ error: { code: 'unauthorized', message: 'no' } }, 401))
    const api = createApiClient({ fetch: fetchMock, onUnauthorized })

    await expect(api.listProjects()).rejects.toMatchObject({ name: 'ApiError', status: 401 })
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('passes the token that the rejected request was sent with to onUnauthorized', async () => {
    const onUnauthorized = vi.fn()
    let current = 'old'
    let release!: (response: Response) => void
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (release = resolve)))
    const api = createApiClient({ fetch: fetchMock, getToken: () => current, onUnauthorized })

    const pending = api.listProjects()
    current = 'new'
    release(json({ error: { code: 'unauthorized', message: 'no' } }, 401))

    await expect(pending).rejects.toMatchObject({ status: 401 })
    expect(onUnauthorized).toHaveBeenCalledWith('old')
  })

  it('does not call onUnauthorized on a 401 from exchange, and sends no Bearer', async () => {
    const onUnauthorized = vi.fn()
    const fetchMock = vi.fn().mockResolvedValue(json({ error: { code: 'unauthorized', message: 'used' } }, 401))
    const api = createApiClient({ fetch: fetchMock, getToken: () => 'old', onUnauthorized })

    await expect(api.exchangeCode('c1')).rejects.toBeInstanceOf(ApiError)

    expect(onUnauthorized).not.toHaveBeenCalled()
    expect(fetchMock.mock.calls[0]![0]).toBe(API_PATHS.authExchange)
    expect(headersOf(fetchMock)).toEqual({ 'content-type': 'application/json' })
    expect((fetchMock.mock.calls[0]![1] as RequestInit).body).toBe('{"code":"c1"}')
  })

  it('exchangeCode returns the token and issueWsTicket returns the ticket', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ token: 'tok' }))
      .mockResolvedValueOnce(json({ ticket: 'tk' }))
    const api = createApiClient({ fetch: fetchMock, getToken: () => 'tok' })

    expect(await api.exchangeCode('c')).toBe('tok')
    expect(await api.issueWsTicket()).toBe('tk')
    expect(fetchMock.mock.calls[1]![0]).toBe(API_PATHS.authWsTicket)
    expect(headersOf(fetchMock, 1)).toEqual({ authorization: 'Bearer tok' })
  })

  it('getBlob returns the body with a Bearer header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('img-bytes', { status: 200 }))
    const api = createApiClient({ fetch: fetchMock, getToken: () => 'tok' })

    const blob = await api.getBlob('/api/media/m1')

    expect(await blob.text()).toBe('img-bytes')
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/media/m1')
    expect(headersOf(fetchMock)).toEqual({ authorization: 'Bearer tok' })
  })

  it('getBlob throws ApiError on failure and notifies on 401', async () => {
    const onUnauthorized = vi.fn()
    const fetchMock = vi.fn().mockResolvedValue(new Response('nope', { status: 401 }))
    const api = createApiClient({ fetch: fetchMock, onUnauthorized })

    await expect(api.getBlob('/api/media/m1')).rejects.toMatchObject({ name: 'ApiError', status: 401 })
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('uploads an attachment as a raw body with the file name in the query', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ attachment: { id: 'a1' } }, 201))
    const api = createApiClient({ fetch: fetchMock })
    const file = new File([new Uint8Array([1, 2])], 'my shot.png', { type: 'image/png' })

    await api.uploadAttachment('t1', file, file.name)

    const [path, init] = fetchMock.mock.calls[0]!
    expect(path).toBe(`${API_PATHS.taskAttachments('t1')}?fileName=my+shot.png`)
    expect(init.body).toBe(file)
    expect(init.headers['content-type']).toBe('image/png')
  })
})

describe('ApiClient project chat', () => {
  it('gets, posts and resets the chat of an encoded project id', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ entries: [], totalTokens: 0 }))
      .mockResolvedValueOnce(json({ entries: [], totalTokens: 5 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const api = createApiClient({ fetch: fetchMock })

    await api.getProjectChat('p 1')
    await api.postProjectChat('p 1', { presetId: 'a', content: 'hi' })
    await api.resetProjectChat('p 1')

    const path = API_PATHS.projectChat('p%201')
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init.method, init.body])).toEqual([
      [path, 'GET', undefined],
      [path, 'POST', '{"presetId":"a","content":"hi"}'],
      [path, 'DELETE', undefined],
    ])
  })
})
