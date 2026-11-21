import { describe, expect, it, vi } from 'vitest'
import { API_PATHS } from '@soma-kanban/shared'
import { ApiError, createApiClient } from './client'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('ApiClient', () => {
  it('returns the unwrapped payload and sends same-origin credentials', async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ projects: [{ id: 'p1' }] }))
    const api = createApiClient({ fetch: fetchMock })

    const projects = await api.listProjects()

    expect(projects).toEqual([{ id: 'p1' }])
    expect(fetchMock).toHaveBeenCalledWith(
      API_PATHS.projects,
      expect.objectContaining({ method: 'GET', credentials: 'same-origin' }),
    )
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
