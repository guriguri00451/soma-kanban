/** JS 側でミリ秒が要るアニメ（flip）も、時間の出どころは tokens.css に揃える */
export function cssDurationMs(variableName: string, fallbackMs: number): number {
  if (typeof document === 'undefined') return fallbackMs
  const raw = getComputedStyle(document.documentElement).getPropertyValue(variableName).trim()
  const value = Number.parseFloat(raw)
  if (Number.isNaN(value)) return fallbackMs
  return raw.endsWith('ms') ? value : raw.endsWith('s') ? value * 1000 : fallbackMs
}
