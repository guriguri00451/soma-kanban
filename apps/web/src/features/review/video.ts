export const FRAME_SECONDS = 1 / 30
/** これ以内のずれは同じ位置とみなす。seeked が相互に飛び交うのを止めるため */
const SYNC_TOLERANCE_SECONDS = 0.04

/** 1 フレーム分だけ動かした再生位置。0 〜 動画の長さ（不明・無限なら下限だけ）に収める */
export function steppedTime(currentTime: number, duration: number, direction: -1 | 1): number {
  const next = currentTime + direction * FRAME_SECONDS
  const upper = Number.isFinite(duration) && duration > 0 ? duration : Number.POSITIVE_INFINITY
  return Math.min(upper, Math.max(0, next))
}

export function stepFrame(video: HTMLVideoElement, direction: -1 | 1): void {
  video.pause()
  video.currentTime = steppedTime(video.currentTime, video.duration, direction)
}

export function togglePlayback(video: HTMLVideoElement): void {
  if (video.paused) {
    // 自動再生の拒否などで失敗しても、操作は何度でもやり直せるので画面には出さない
    void video.play().catch(() => undefined)
  } else {
    video.pause()
  }
}

/** ←/→ で 1 フレーム、Space で再生/停止。処理したら true */
export function handleVideoKey(event: KeyboardEvent, video: HTMLVideoElement): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey) return false
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault()
    stepFrame(video, event.key === 'ArrowLeft' ? -1 : 1)
    return true
  }
  if (event.key === ' ' || event.code === 'Space') {
    event.preventDefault()
    togglePlayback(video)
    return true
  }
  return false
}

/** 2 つの動画の再生・停止・シークを合わせる。解除用の関数を返す */
export function syncVideos(first: HTMLVideoElement, second: HTMLVideoElement): () => void {
  const follow = (leader: HTMLVideoElement, follower: HTMLVideoElement) => ({
    play: () => {
      if (follower.paused) void follower.play().catch(() => undefined)
    },
    pause: () => {
      if (!follower.paused) follower.pause()
    },
    seeked: () => {
      if (Math.abs(follower.currentTime - leader.currentTime) > SYNC_TOLERANCE_SECONDS) {
        follower.currentTime = leader.currentTime
      }
    },
  })
  const pairs = [
    [first, follow(first, second)],
    [second, follow(second, first)],
  ] as const
  for (const [video, handlers] of pairs) {
    for (const [type, handler] of Object.entries(handlers)) video.addEventListener(type, handler)
  }
  return () => {
    for (const [video, handlers] of pairs) {
      for (const [type, handler] of Object.entries(handlers)) video.removeEventListener(type, handler)
    }
  }
}
