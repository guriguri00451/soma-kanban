/**
 * ペンの色・太さ。UI の見た目ではなくユーザーが描く「データ」（Stroke.color として保存・送信される）なので、
 * tokens.css の CSS 変数ではなくここに定数として持つ。
 */
export interface PenColor {
  value: string
  label: string
}

export const PEN_COLORS: readonly PenColor[] = [
  { value: '#e5322d', label: '赤' },
  { value: '#f28c1b', label: 'オレンジ' },
  { value: '#f2c800', label: '黄' },
  { value: '#2fa84f', label: '緑' },
  { value: '#2a6df4', label: '青' },
  { value: '#1b1b1f', label: '黒' },
]

export const DEFAULT_PEN_COLOR = PEN_COLORS[0]!.value

export interface PenWidth {
  /** 基準の画像（長辺 REFERENCE_LONG_SIDE px）での太さ */
  base: number
  label: string
}

export const PEN_WIDTHS: readonly PenWidth[] = [
  { base: 3, label: '細' },
  { base: 6, label: '中' },
  { base: 10, label: '太' },
]

export const DEFAULT_PEN_WIDTH_INDEX = 1

/** これより大きい画像では、太さを比例して増やす。4K のスクショで線が縮小表示時に消えないようにするため */
const REFERENCE_LONG_SIDE = 1000

export function penWidthFor(widthIndex: number, imageWidth: number, imageHeight: number): number {
  const level = PEN_WIDTHS[widthIndex] ?? PEN_WIDTHS[DEFAULT_PEN_WIDTH_INDEX]!
  const unit = Math.max(1, Math.max(imageWidth, imageHeight) / REFERENCE_LONG_SIDE)
  return Math.round(level.base * unit * 10) / 10
}

/** 文字サイズは線の太さに連動させる */
export function fontSizeFor(strokeWidth: number): number {
  return Math.round(strokeWidth * 4 + 12)
}

/** Canvas の font 指定に使う。CSS 変数は Canvas に渡せず、画像に焼き込まれるのでデータ扱いにする */
export const TEXT_FONT_FAMILY = 'system-ui, -apple-system, "Hiragino Sans", "Segoe UI", sans-serif'
