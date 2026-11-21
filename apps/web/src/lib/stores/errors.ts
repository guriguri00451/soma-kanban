import { ApiError } from '../api/client'

/** API 以外の例外（ストア内のバグ等）も lastError に載せ、握りつぶさずに画面へ出せるようにする */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  const message = error instanceof Error ? error.message : String(error)
  return new ApiError('internal_error', 0, message, { cause: error })
}
