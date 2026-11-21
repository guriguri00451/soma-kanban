import { afterEach, describe, expect, it } from 'vitest'
import { mount, unmount } from 'svelte'
import App from './App.svelte'

describe('App', () => {
  let app: ReturnType<typeof mount> | undefined

  afterEach(() => {
    if (app) unmount(app)
    app = undefined
    document.body.innerHTML = ''
  })

  it('renders the soma-kanban heading', () => {
    app = mount(App, { target: document.body })

    expect(document.querySelector('h1')?.textContent).toBe('soma-kanban')
  })
})
