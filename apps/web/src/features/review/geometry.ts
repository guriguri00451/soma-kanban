export interface Point {
  x: number
  y: number
}

export interface RectLike {
  left: number
  top: number
  width: number
  height: number
}

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

/**
 * ポインタの画面座標を、canvas の元のピクセル座標に直す。
 * rect は getBoundingClientRect() の値で、スクロール・ズーム・リサイズ後でも表示中の位置と大きさそのものなので、
 * 毎回それを引けばずれない。枠の外に出た点（setPointerCapture 中）は、データが画像の外に出ないよう端に丸める。
 */
export function toImagePoint(
  clientX: number,
  clientY: number,
  rect: RectLike,
  canvasWidth: number,
  canvasHeight: number,
): Point {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 }
  return {
    x: clamp(((clientX - rect.left) * canvasWidth) / rect.width, 0, canvasWidth),
    y: clamp(((clientY - rect.top) * canvasHeight) / rect.height, 0, canvasHeight),
  }
}

/** 元のピクセル座標を、表示上の（canvas 要素の左上からの）座標に直す。テキスト入力欄の位置合わせに使う */
export function toDisplayPoint(point: Point, rect: RectLike, canvasWidth: number, canvasHeight: number): Point {
  return { x: (point.x * rect.width) / canvasWidth, y: (point.y * rect.height) / canvasHeight }
}

/** 枠に収める縮小率（拡大はしない）。枠の大きさがまだ測れていない（0）ときは等倍 */
export function fitScale(containerWidth: number, containerHeight: number, width: number, height: number): number {
  if (containerWidth <= 0 || containerHeight <= 0 || width <= 0 || height <= 0) return 1
  return Math.min(1, containerWidth / width, containerHeight / height)
}
