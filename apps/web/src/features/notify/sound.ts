import type { NotifyLevel } from '@soma-kanban/shared'

interface Tone {
  frequency: number
  /** 先頭からの開始位置（秒） */
  at: number
  duration: number
}

/** 音声ファイルを持たないので、レベルごとの音形を周波数で表す */
export const TONES: Record<NotifyLevel, Tone[]> = {
  info: [{ frequency: 523, at: 0, duration: 0.14 }],
  // 上昇
  success: [
    { frequency: 523, at: 0, duration: 0.12 },
    { frequency: 784, at: 0.13, duration: 0.18 },
  ],
  // 同じ高さの 2 音
  warning: [
    { frequency: 660, at: 0, duration: 0.11 },
    { frequency: 660, at: 0.17, duration: 0.11 },
  ],
  // 低い 1 音
  error: [{ frequency: 196, at: 0, duration: 0.35 }],
}

/** 1.0 のままだと耳に刺さるので、ユーザーの音量 1.0 でもこの値までに抑える */
const MAX_GAIN = 0.3
const SILENT_GAIN = 0.0001

export interface SoundPlayer {
  /** ユーザー操作の中で呼ぶ。AudioContext を作って resume する */
  unlock(): void
  play(level: NotifyLevel, volume: number): void
  dispose(): void
}

export function createSoundPlayer(): SoundPlayer {
  let context: AudioContext | null = null
  let isUnavailable = false

  function getContext(): AudioContext | null {
    if (context) return context
    if (isUnavailable || typeof AudioContext === 'undefined') return null
    try {
      context = new AudioContext()
    } catch (error) {
      isUnavailable = true
      console.warn('AudioContext を作れないため通知音を鳴らしません', error)
    }
    return context
  }

  function resume(target: AudioContext): void {
    if (target.state !== 'suspended') return
    // resume() は自動再生ポリシーで拒否され得る。音が出ないだけなので握りつぶさず警告に留める
    void Promise.resolve(target.resume()).catch((error: unknown) => console.warn('AudioContext の resume に失敗', error))
  }

  return {
    unlock() {
      const target = getContext()
      if (target) resume(target)
    },
    play(level, volume) {
      const gain = Math.min(1, Math.max(0, volume)) * MAX_GAIN
      if (gain <= 0) return
      const target = getContext()
      if (!target) return
      try {
        resume(target)
        const base = target.currentTime
        for (const tone of TONES[level]) {
          const oscillator = target.createOscillator()
          const envelope = target.createGain()
          oscillator.type = 'sine'
          oscillator.frequency.value = tone.frequency
          const start = base + tone.at
          envelope.gain.setValueAtTime(gain, start)
          // 末尾のプツッというノイズを避けるため、ゼロへ急に落とさず減衰させる
          envelope.gain.exponentialRampToValueAtTime(SILENT_GAIN, start + tone.duration)
          oscillator.connect(envelope)
          envelope.connect(target.destination)
          oscillator.start(start)
          oscillator.stop(start + tone.duration)
        }
      } catch (error) {
        console.warn('通知音の再生に失敗', error)
      }
    },
    dispose() {
      const target = context
      context = null
      if (target && target.state !== 'closed') void Promise.resolve(target.close()).catch(() => undefined)
    },
  }
}
