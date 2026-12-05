export const PROGRESS_LOG_LIMIT = 30

/** サーバは同じ一行を送り直すことがあるので、直前と同じものは積まない */
export function appendLogLine(lines: readonly string[], line: string): readonly string[] {
  if (line === '' || lines.at(-1) === line) return lines
  return [...lines, line].slice(-PROGRESS_LOG_LIMIT)
}
