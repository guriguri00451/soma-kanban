import type { Task } from '@soma-kanban/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, unmount } from 'svelte'
import TaskCard from './TaskCard.svelte'

const base: Task = {
  id: 't1', projectId: 'p1', title: 'Fix login', description: '', column: 'done', order: 0,
  manualOverride: false, createdAt: '', updatedAt: '',
}

let component: ReturnType<typeof mount> | undefined
afterEach(() => {
  if (component) unmount(component)
  component = undefined
  document.body.innerHTML = ''
})

function render(task: Task, onRetryGithub = vi.fn()) {
  component = mount(TaskCard, {
    target: document.body,
    props: { task, status: 'none', onPlay: vi.fn(), onOpenTerminal: vi.fn(), onOpenReview: vi.fn(), onDelete: vi.fn(), onRetryGithub },
  })
  return onRetryGithub
}

describe('TaskCard GitHub', () => {
  it('shows nothing GitHub-related for a task without integration data', () => {
    render(base)
    expect(document.querySelector('[data-testid="issue-link"]')).toBeNull()
    expect(document.querySelector('[data-testid="pr-link"]')).toBeNull()
    expect(document.querySelector('[data-testid="github-error"]')).toBeNull()
  })

  it('links to the Issue and PR in a new tab without an opener', () => {
    render({ ...base, issueNumber: 7, issueUrl: 'https://github.com/o/r/issues/7', prUrl: 'https://github.com/o/r/pull/9' })
    const issue = document.querySelector<HTMLAnchorElement>('[data-testid="issue-link"]')!
    expect(issue.textContent).toContain('#7')
    expect(issue.href).toBe('https://github.com/o/r/issues/7')
    expect(issue.rel).toContain('noopener')
    expect(document.querySelector<HTMLAnchorElement>('[data-testid="pr-link"]')!.href).toBe('https://github.com/o/r/pull/9')
  })

  it('does not render a link for a URL outside github.com', () => {
    render({ ...base, prUrl: 'javascript:alert(1)', issueNumber: 1, issueUrl: 'https://evil.example/x' })
    expect(document.querySelector('[data-testid="pr-link"]')).toBeNull()
    expect(document.querySelector('[data-testid="issue-link"]')).toBeNull()
  })

  it('shows the error and calls the retry handler with the task id', () => {
    const onRetry = render({ ...base, githubError: { operation: 'pr', message: 'gh にログインしていません' } })
    expect(document.querySelector('[data-testid="github-error"]')!.textContent).toContain('PR 作成に失敗')
    document.querySelector<HTMLButtonElement>('[data-testid="github-error"] button')!.click()
    expect(onRetry).toHaveBeenCalledWith('t1')
  })
})
