import type { PlayState, ServerMessage } from '@soma-kanban/shared'

/** このタスクの Play は必ず failed になる（失敗表示の確認用）。fixtures.ts の既存タスクを使い、タスク数を変えない */
export const MOCK_FAILING_PLAY_TASK_ID = 't-5'
export const MOCK_PLAY_READY_DELAY_MS = 3000
const MOCK_PLAY_FAIL_DELAY_MS = 2000

/**
 * sandbox の確認用ページ。動くキャンバス・キー入力への反応・window.top を触る行を入れてある。
 * blob: は作成元と同じオリジンになるので、これは「top.location への遷移が sandbox で止まる」確認だけに使える
 * （本物の Play は別ポートなのでオリジンも分かれる）
 */
const MOCK_GAME_HTML = `<!doctype html>
<meta charset="utf-8">
<title>mock game</title>
<style>
  body { margin: 0; background: #14181f; color: #e6e9ee; font: 14px system-ui, sans-serif; }
  canvas { display: block; width: 100%; height: 100vh; }
  #hud { position: fixed; inset: 8px auto auto 8px; padding: 6px 10px; background: rgb(0 0 0 / 55%); border-radius: 6px; line-height: 1.5; }
</style>
<canvas id="c"></canvas>
<div id="hud"><div id="key">キーを押してみてください</div><div id="top">top 遷移: 確認中…</div></div>
<script>
  const canvas = document.getElementById('c');
  const ctx = canvas.getContext('2d');
  let t = 0;
  function frame() {
    canvas.width = innerWidth; canvas.height = innerHeight;
    ctx.fillStyle = '#14181f'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < 12; i++) {
      const x = canvas.width / 2 + Math.cos(t / 30 + i) * canvas.width * 0.3;
      const y = canvas.height / 2 + Math.sin(t / 22 + i * 1.7) * canvas.height * 0.3;
      ctx.fillStyle = 'hsl(' + (i * 30 + t) % 360 + ' 80% 60%)';
      ctx.beginPath(); ctx.arc(x, y, 18, 0, Math.PI * 2); ctx.fill();
    }
    t++;
    requestAnimationFrame(frame);
  }
  frame();
  addEventListener('keydown', (e) => { document.getElementById('key').textContent = 'keydown: ' + e.key; });
  try {
    window.top.location.href = 'https://example.invalid/hijacked';
    document.getElementById('top').textContent = 'top 遷移: 成功してしまった（sandbox の不具合）';
  } catch (e) {
    document.getElementById('top').textContent = 'top 遷移: ブロックされた（' + e.name + '）';
  }
</script>`

export interface MockPlay {
  /** Play に関係するリクエストなら応答する PlayState を返す。関係なければ undefined */
  handle(method: string, path: string): PlayState | undefined
}

export function createMockPlay(emit: (message: ServerMessage) => void): MockPlay {
  const states = new Map<string, PlayState>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const blobUrls = new Map<string, string>()

  const stateOf = (taskId: string): PlayState => states.get(taskId) ?? { taskId, status: 'stopped' }

  function set(play: PlayState): PlayState {
    states.set(play.taskId, play)
    emit({ type: 'play:state', play })
    return play
  }

  function clear(taskId: string): void {
    clearTimeout(timers.get(taskId))
    timers.delete(taskId)
    const blobUrl = blobUrls.get(taskId)
    if (blobUrl) URL.revokeObjectURL(blobUrl)
    blobUrls.delete(taskId)
  }

  function createGameUrl(): string {
    // jsdom 等で createObjectURL が無い環境でも落とさない
    if (typeof URL.createObjectURL !== 'function') return 'http://127.0.0.1:0/'
    return URL.createObjectURL(new Blob([MOCK_GAME_HTML], { type: 'text/html' }))
  }

  function start(taskId: string): PlayState {
    clear(taskId)
    const starting = set({ taskId, status: 'starting' })
    const isFailing = taskId === MOCK_FAILING_PLAY_TASK_ID
    timers.set(
      taskId,
      setTimeout(
        () => {
          if (isFailing) {
            set({ taskId, status: 'failed' })
            return
          }
          const url = createGameUrl()
          blobUrls.set(taskId, url)
          set({ taskId, status: 'ready', url, port: 5173 })
        },
        isFailing ? MOCK_PLAY_FAIL_DELAY_MS : MOCK_PLAY_READY_DELAY_MS,
      ),
    )
    return starting
  }

  return {
    handle(method, path) {
      const match = /^\/api\/tasks\/([^/]+)\/play(\/stop)?$/.exec(path)
      if (!match) return undefined
      const taskId = decodeURIComponent(match[1]!)
      if (method === 'GET') return stateOf(taskId)
      if (method !== 'POST') return undefined
      if (match[2]) {
        clear(taskId)
        return set({ taskId, status: 'stopped' })
      }
      return start(taskId)
    },
  }
}
