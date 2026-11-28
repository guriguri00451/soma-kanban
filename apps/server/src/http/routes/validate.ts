import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { ApiErrorBody, ApiErrorCode } from '@soma-kanban/shared'
import { GitError } from '../../git/index.js'

export const MAX_ID_LENGTH = 200

export class ApiRequestError extends Error {
  readonly status: ContentfulStatusCode
  readonly code: ApiErrorCode
  constructor(status: ContentfulStatusCode, code: ApiErrorCode, message: string) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
    this.code = code
  }
}

export const badRequest = (message: string) => new ApiRequestError(400, 'bad_request', message)
export const notFound = (what: string) => new ApiRequestError(404, 'not_found', `${what}が見つかりません`)
export const conflict = (message: string) => new ApiRequestError(409, 'conflict', message)

export function errorBody(code: ApiErrorCode, message: string): ApiErrorBody {
  return { error: { code, message } }
}

/** `app.onError` 用。想定外の例外は固定の文言にして、スタックやパスをクライアントへ出さない */
export function handleRouteError(error: Error, c: Context): Response {
  if (error instanceof ApiRequestError) return c.json(errorBody(error.code, error.message), error.status)
  if (error instanceof HTTPException && error.status < 500) {
    return c.json(errorBody('bad_request', 'リクエストを処理できません'), 400)
  }
  console.error('unhandled error in route:', error)
  return c.json(errorBody('internal_error', 'Internal server error'), 500)
}

export function found<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw notFound(what)
  return value
}

/** パスの ID。長すぎる・NUL を含むものは存在し得ないので、store を引かずに 404 にする */
export function pathId(c: Context, what: string, param = 'id'): string {
  const id = c.req.param(param)
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_LENGTH || id.includes('\0')) {
    throw notFound(what)
  }
  return id
}

// ---- 本文 ----

export async function readJsonBody(c: Context): Promise<Record<string, unknown>> {
  const contentType = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase()
  if (contentType !== 'application/json') {
    throw badRequest('Content-Type は application/json にしてください')
  }
  const text = await c.req.text()
  if (text.trim() === '') throw badRequest('リクエスト本文が空です')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw badRequest('リクエスト本文が JSON ではありません')
  }
  return requireRecord(parsed, 'リクエスト本文')
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw badRequest(`${label}は JSON オブジェクトにしてください`)
  return value
}

export interface StringRules {
  min?: number
  max: number
  /** 検証の前に前後の空白を削る */
  trim?: boolean
  allowNul?: boolean
}

export function checkString(value: unknown, key: string, rules: StringRules): string {
  if (typeof value !== 'string') throw badRequest(`${key} は文字列にしてください`)
  const text = rules.trim ? value.trim() : value
  if (!rules.allowNul && text.includes('\0')) throw badRequest(`${key} に NUL 文字は使えません`)
  const min = rules.min ?? 0
  if (text.length < min || text.length > rules.max) {
    throw badRequest(`${key} は ${min}〜${rules.max} 文字にしてください`)
  }
  return text
}

export const stringField = (body: Record<string, unknown>, key: string, rules: StringRules): string =>
  checkString(body[key], key, rules)

export function optionalStringField(
  body: Record<string, unknown>,
  key: string,
  rules: StringRules,
): string | undefined {
  return body[key] === undefined ? undefined : checkString(body[key], key, rules)
}

export const idField = (body: Record<string, unknown>, key: string): string =>
  stringField(body, key, { min: 1, max: MAX_ID_LENGTH })

export function optionalBooleanField(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw badRequest(`${key} は真偽値にしてください`)
  return value
}

export function nonNegativeIntField(body: Record<string, unknown>, key: string): number {
  const value = body[key]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw badRequest(`${key} は 0 以上の整数にしてください`)
  }
  return value
}

export function enumField<T extends string>(
  body: Record<string, unknown>,
  key: string,
  allowed: readonly T[],
): T {
  const value = body[key]
  const match = allowed.find((candidate) => candidate === value)
  if (match === undefined) throw badRequest(`${key} は ${allowed.join(' / ')} のいずれかにしてください`)
  return match
}

export function optionalQueryId(c: Context, key: string): string | undefined {
  const value = c.req.query(key)
  if (value === undefined) return undefined
  return checkString(value, key, { min: 1, max: MAX_ID_LENGTH })
}

// ---- git エラー ----

const PATH_PATTERN = /(?<![\w.-])\/[^\s'"`:]*/g

export const redactPaths = (text: string): string => text.replace(PATH_PATTERN, '<path>')

/** stderr の先頭 1 行だけを使い、絶対パスは伏せる（内部のディレクトリ構成を返さないため） */
export function describeGitError(error: unknown): string {
  const source = error instanceof GitError ? error.stderr.trim() || error.message : String(error)
  const firstLine = source.split('\n').find((line) => line.trim() !== '') ?? 'unknown error'
  return redactPaths(firstLine).slice(0, 300)
}

export function gitApiError(prefix: string, error: unknown): ApiRequestError {
  return new ApiRequestError(422, 'git_error', `${prefix}: ${describeGitError(error)}`)
}

export const created = <T>(c: Context, body: T) => c.json(body, 201)
export const noContent = (c: Context) => c.body(null, 204)
