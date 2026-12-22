import type { AttachmentMime, TaskColumn } from './models.js'

/** 最後の出力からこの時間が経つと `waiting` と判定する（T-007） */
export const DEFAULT_IDLE_MS = 5000
export const DEFAULT_PORT = 4317

/** 配列の順序がそのまま画面の列の順序になる */
export const COLUMNS: ReadonlyArray<{ id: TaskColumn; label: string }> = [
  { id: 'todo', label: 'Todo' },
  { id: 'in_progress', label: 'In Progress' },
  { id: 'review', label: 'Review' },
  { id: 'done', label: 'Done' },
]

/** `pty:resize` の cols/rows の許容範囲。サーバ側の検証と画面側の送信で揃える */
export const PTY_SIZE_MIN = 1
export const PTY_SIZE_MAX = 1000

/** WS 接続 URL の `?ticket=<ticket>`。ブラウザの WebSocket はヘッダを付けられないため */
export const WS_TICKET_PARAM = 'ticket'
/** 起動 URL のフラグメント `#code=<code>`。フラグメントはサーバに送られない */
export const LAUNCH_CODE_FRAGMENT_KEY = 'code'

export const MAX_ATTACHMENTS_PER_TASK = 5
export const ATTACHMENT_MIME_TYPES: readonly AttachmentMime[] = ['image/png', 'image/jpeg']
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

/** `task:progress` の一行の最大文字数。画面の一行表示に収まる長さで、server が切り、guard も同じ値で弾く */
export const TASK_PROGRESS_MAX_LENGTH = 200

/**
 * finish の HEAD 不一致は 409 + code `conflict`。専用コードを足すと web 側の
 * ApiErrorCode 網羅 Record が壊れるので、message の固定文言で見分ける
 */
export const FINISH_HEAD_MISMATCH_STATUS = 409
export const FINISH_HEAD_MISMATCH_MESSAGE = 'head_mismatch'
