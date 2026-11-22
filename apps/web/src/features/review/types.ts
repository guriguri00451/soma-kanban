/** 書き込みを始めるときにビューアからアノテータへ渡すもの */
export interface AnnotationTarget {
  mediaId: string
  /** 動画のときだけ。書き込むフレームの位置 */
  frameMs?: number
  /** 元のピクセル等倍で描いた静止画 */
  source: HTMLCanvasElement
  width: number
  height: number
}
