import { mount, unmount } from 'svelte'
import './styles/tokens.css'
import App from './App.svelte'
import AuthNotice from './AuthNotice.svelte'
import { saveViewMode } from './features/battle/view-mode'
import { applyThemeMode, loadThemeMode } from './features/settings/theme-mode'
import { createApp } from './lib/stores'

// 描画前に反映しないと、保存済みテーマと違う色が一瞬見える
applyThemeMode(loadThemeMode())

async function bootstrap(): Promise<void> {
  const target = document.getElementById('app')!
  // import.meta.env.DEV の分岐の中だけで動的 import するので、本番ビルドにはモックが入らない
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('mock')) {
    const { installMockApi } = await import('./dev/mock-api')
    const params = new URLSearchParams(location.search)
    // ?mock&view=battle で、保存済みの表示モードに関わらずバトル画面から開く（スクリーンショット確認用）
    const view = params.get('view')
    if (view === 'battle' || view === 'kanban') saveViewMode(view)
    // ?orch=family|empty|loading|error で親子表示のサンプルと子一覧の状態を出す（?orch だけなら family）
    const orch = params.get('orch')
    const orchMode = orch === null ? (params.has('orch') ? 'family' : undefined) : orch
    // 添付画像の確認用: ?mock&uploadDelay=3000 で「送信中」、?mock&uploadFail で失敗を見られる
    const server = installMockApi({
      orchestration: orchMode === 'family' || orchMode === 'empty' || orchMode === 'loading' || orchMode === 'error' ? orchMode : undefined,
      attachmentUploadDelayMs: Number(params.get('uploadDelay') ?? 0) || undefined,
      shouldFailAttachmentUpload: params.has('uploadFail'),
    })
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
  // `?mock` で開いたときは上で差し替えた fetch / WebSocket を使うので、認証なしの既定クライアントで動かす
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('mock')) {
    mount(App, { target })
    return
  }
  await start(target)
}

async function start(target: HTMLElement): Promise<void> {
  const app = createApp()
  await boot(app, target)
}

async function boot(app: ReturnType<typeof createApp>, target: HTMLElement): Promise<void> {
  await app.start()
  if (app.auth.status === 'ready') {
    mount(App, { target, props: { api: app.api, ws: app.ws, stores: app.stores } })
    // App はマウントしたまま上に重ねる。別タブで認証されたら auth 側が reload して復帰する
    mount(AuthNotice, { target, props: { session: app.auth } })
    return
  }
  // 'checking' のまま返るのは、起動コードの交換が一時的に失敗したとき。リロードすると
  // （消してある）起動コードを失うので、メモリ上のコードで同じ app から再試行する
  const canRetry = app.auth.status === 'checking'
  const notice = mount(AuthNotice, {
    target,
    props: {
      message: app.auth.message ?? '認証できませんでした',
      onRetry: canRetry
        ? () => {
            void unmount(notice)
            void boot(app, target)
          }
        : undefined,
    },
  })
}

void bootstrap()
