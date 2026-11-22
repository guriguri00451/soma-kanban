import { mount } from 'svelte'
import './styles/tokens.css'
import App from './App.svelte'

async function bootstrap(): Promise<void> {
  const target = document.getElementById('app')!
  // import.meta.env.DEV の分岐の中だけで動的 import するので、本番ビルドにはモックが入らない
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('mock')) {
    const { installMockApi } = await import('./dev/mock-api')
    const server = installMockApi()
    const params = new URLSearchParams(location.search)
    if (params.get('panel') === 'terminal') {
      const { default: TerminalHarness } = await import('./features/terminal/TerminalHarness.svelte')
      mount(TerminalHarness, { target })
      return
    }
    if (params.get('panel') === 'play') {
      const { default: PlayHarness } = await import('./dev/PlayHarness.svelte')
      mount(PlayHarness, { target })
      return
    }
    if (params.has('notify')) {
      const { default: NotifyHarness } = await import('./dev/NotifyHarness.svelte')
      mount(NotifyHarness, { target, props: { emit: server.emit } })
      return
    }
    if (params.get('panel') === 'review') {
      const { installReviewMock } = await import('./dev/mock-review')
      await installReviewMock(server)
      const { default: ReviewHarness } = await import('./features/review/ReviewHarness.svelte')
      mount(ReviewHarness, { target })
      return
    }
  }
  mount(App, { target })
}

void bootstrap()
