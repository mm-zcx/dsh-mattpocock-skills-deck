/**
 * src/web/api/client-helpers.ts —— Web API 客户端内部错误归一、中文文案净化、默认请求通道与类型定义
 *
 * 契约与体验防线：
 *   1. 通过 `isApiErrorCode` 与 `normalizeServerError` 对齐错误单源契约，保留 `code`/`retryable`/`detail`；
 *   2. 对用户可见的 `message` 一律输出清晰中文，杜绝裸英文异常、堆栈信息或 `HTTP 5xx` 内部细节直接透出。
 */

import {
  WEB_ROUTES,
  apiErr,
  isApiErrorCode,
  type ApiError,
  type ApiErrorCode,
  type ApiResult,
  type WebHealthData,
  type WebRoutePath,
} from '../../shared/api-contract/index.js'

export type ConnectionStatus = 'connected' | 'reconnecting' | 'disconnected'

export interface ConnectionChangeDetail {
  readonly reason?: string
  readonly attempt?: number
  readonly health?: WebHealthData
}

export interface WebApiRequestOptions {
  /** 指定该请求归属的切仓代次；缺省时工作区作用域请求自动绑定调用瞬间的 currentEpoch。 */
  readonly epoch?: number
  /** 是否属于工作区作用域（切仓时将被中止且旧代次回包会被丢弃）。 */
  readonly workspaceScoped?: boolean
  /** 逻辑请求域标识，用于按域中止陈旧在途请求。 */
  readonly domain?: string
  /** 是否在发出新请求前自动中止同一 domain 下尚未完成的旧请求。 */
  readonly abortPreviousInDomain?: boolean
  /** 是否附带 X-Sidecar-Background-Poll: 1。 */
  readonly backgroundPoll?: boolean
  /** 业务动作（如外部会话服务缺省）返回 5xx/runtime_unavailable 时不误判为本地服务断连。 */
  readonly skipReconnectProbe?: boolean
  readonly headers?: Record<string, string>
  readonly signal?: AbortSignal
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export const DEFAULT_HEALTH_BACKOFF_MS: readonly number[] = [300, 600, 1200, 2500]

export const ROUTE_METHOD_BY_PATH: ReadonlyMap<WebRoutePath, 'GET' | 'POST'> = new Map(
  Object.values(WEB_ROUTES).map((desc) => [desc.path, desc.method]),
)

export const GLOBAL_NON_WORKSPACE_ROUTES: ReadonlySet<WebRoutePath> = new Set([
  '/api/v1/health',
  '/api/v1/prefs.get',
  '/api/v1/prefs.set',
  '/api/v1/prefs.remove',
  '/api/v1/settings.get',
  '/api/v1/settings.set',
  '/api/v1/logs.status',
  '/api/v1/logs.export',
  '/api/v1/logs.openDir',
  '/api/v1/logs.switch.set',
  '/api/v1/logs.clear',
  '/api/v1/logs.batch',
  '/api/v1/shell.openPath',
  '/api/v1/shell.pickDirectory',
  '/api/v1/shell.openExternal',
])

const CJK_RE = /[\u4e00-\u9fff]/
const TIMEOUT_PATTERN_RE = /timeout|timed?\s*out|etimedout|deadline\s+exceeded/i
const DISCONNECT_PATTERN_RE = /econnrefused|econnreset|ehostunreach|enotfound|failed to fetch|fetch failed|networkerror|load failed|socket hang up|broken pipe|offline|connection\s+refused/i
const ABORT_PATTERN_RE = /aborterror|aborted|cancelled|canceled/i
const JSON_PARSE_PATTERN_RE = /unexpected token|json\.parse|invalid json|unexpected end of json/i
const AUTH_PATTERN_RE = /unauthorized|forbidden|invalid token|permission denied/i
const NOT_FOUND_PATTERN_RE = /not\s+found|no such file|enoent/i
const CONFLICT_PATTERN_RE = /conflict|already exists|version mismatch/i
const INVALID_PATTERN_RE = /bad request|invalid input|validation failed/i
const SERVER_ERROR_PATTERN_RE = /internal server error|bad gateway|service unavailable|gateway timeout|http\/\d|status\s*code\s*5\d\d/i
const RAW_HTTP_FALLBACK_RE = /^请求失败[（(]\s*HTTP\s*\d{3}\s*[）)]$/i
const STACK_LINE_SPLIT_RE = /\r?\n\s*at\s+/

/** 判断一条失败结果是否因切换工作区丢弃或请求被主动中止产生（用于同步层静默忽略）。 */
export function isStaleOrAbortedResult<T>(res: ApiResult<T> | null | undefined): boolean {
  if (!res || res.ok) return false
  const detail = res.error?.detail
  return Boolean(detail && (detail.stale === true || detail.aborted === true))
}

export function resolveDefaultFetch(): FetchLike {
  const win = typeof window !== 'undefined'
    ? (window as Window & { sidecar?: { fetch?: FetchLike } })
    : undefined
  if (win?.sidecar && typeof win.sidecar.fetch === 'function') {
    const sidecarObj = win.sidecar
    const boundFetch: FetchLike = win.sidecar.fetch.bind(sidecarObj)
    return (input, init) => boundFetch(input, init)
  }
  return (input, init) => globalThis.fetch(input, init)
}

/**
 * 将 HTTP 状态码映射为面向用户的简明中文提示，不直接暴露协议状态码细节。
 */
export function formatHttpStatusMessage(httpStatus: number): string {
  if (httpStatus === 400 || httpStatus === 422) return '请求内容有误，请检查后重试'
  if (httpStatus === 401 || httpStatus === 403) return '当前连接无权执行此操作，请刷新面板后重试'
  if (httpStatus === 404) return '请求的功能或数据不存在'
  if (httpStatus === 408 || httpStatus === 504) return '请求等待超时，请稍后重试'
  if (httpStatus === 409) return '当前数据状态已变化，请刷新后重试'
  if (httpStatus === 413) return '提交内容过大，请精简后重试'
  if (httpStatus === 429) return '操作过于频繁，请稍后再试'
  if (httpStatus === 500 || httpStatus === 502 || httpStatus === 503) {
    return '本地服务暂时不可用，正在尝试重连'
  }
  if (httpStatus >= 500) return '本地服务暂时异常，正在尝试重连'
  if (httpStatus >= 400) return '请求未能完成，请稍后重试'
  return '连接暂时异常，请稍后重试'
}

export function formatTimeoutMessage(): string {
  return '连接等待超时，请稍后重试'
}

export function isTimeoutLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return typeof err === 'string' && TIMEOUT_PATTERN_RE.test(err)
  }
  const name = typeof (err as { name?: unknown }).name === 'string'
    ? (err as { name: string }).name
    : ''
  const message = typeof (err as { message?: unknown }).message === 'string'
    ? (err as { message: string }).message
    : ''
  return name === 'TimeoutError' || TIMEOUT_PATTERN_RE.test(message)
}

export function formatNetworkErrorMessage(err: unknown): string {
  if (isTimeoutLikeError(err)) return formatTimeoutMessage()
  const raw = err instanceof Error ? err.message : String(err ?? '')
  if (DISCONNECT_PATTERN_RE.test(raw)) {
    return '暂时无法连接本地服务，正在自动重连'
  }
  return '网络连接暂时中断，正在自动重连'
}

export function formatCancelMessage(stale: boolean, callerAborted: boolean): string {
  if (stale) return '工作区已切换，旧请求结果已忽略'
  if (callerAborted) return '请求已取消，可按需重新操作'
  return '请求已中止，请稍后重试'
}

function mapCodeFallbackMessage(code: ApiErrorCode, httpStatus: number): string {
  switch (code) {
    case 'invalid_input':
      return '请求内容有误，请检查后重试'
    case 'workspace_not_found':
      return '当前工作区暂不可用，请重新选择目录后重试'
    case 'backend_unselected':
      return '请先选择任务管理方式后再操作'
    case 'backend_unsupported':
      return '当前任务管理方式暂不支持此操作'
    case 'rate_limited':
      return '操作过于频繁，请稍后再试'
    case 'conflict':
      return '当前数据状态已变化，请刷新后重试'
    case 'auth_required':
      return '当前连接无权执行此操作，请刷新面板后重试'
    case 'timeout':
      return formatTimeoutMessage()
    case 'runtime_unavailable':
      return '本地服务暂时不可用，正在尝试重连'
    case 'internal':
      return formatHttpStatusMessage(httpStatus)
  }
}

function sanitizeServerErrorMessage(rawMessage: unknown, httpStatus: number, code: ApiErrorCode): string {
  if (typeof rawMessage !== 'string') return mapCodeFallbackMessage(code, httpStatus)
  const firstPart = rawMessage.split(STACK_LINE_SPLIT_RE)[0]?.trim() ?? ''
  if (!firstPart || RAW_HTTP_FALLBACK_RE.test(firstPart)) {
    return mapCodeFallbackMessage(code, httpStatus)
  }

  // 不包含中文时多为底层英文报错或 HTTP 原文，按特征统一转为清晰中文提示。
  if (!CJK_RE.test(firstPart)) {
    if (TIMEOUT_PATTERN_RE.test(firstPart)) return formatTimeoutMessage()
    if (ABORT_PATTERN_RE.test(firstPart)) return formatCancelMessage(false, true)
    if (DISCONNECT_PATTERN_RE.test(firstPart)) return '暂时无法连接本地服务，正在自动重连'
    if (JSON_PARSE_PATTERN_RE.test(firstPart)) return '服务返回的数据格式异常，请稍后重试'
    if (AUTH_PATTERN_RE.test(firstPart)) return '当前连接无权执行此操作，请刷新面板后重试'
    if (NOT_FOUND_PATTERN_RE.test(firstPart)) return '请求的功能或数据不存在'
    if (CONFLICT_PATTERN_RE.test(firstPart)) return '当前数据状态已变化，请刷新后重试'
    if (INVALID_PATTERN_RE.test(firstPart)) return '请求内容有误，请检查后重试'
    if (SERVER_ERROR_PATTERN_RE.test(firstPart)) return '本地服务暂时不可用，正在尝试重连'
    return mapCodeFallbackMessage(code, httpStatus)
  }

  // 含中文时仅剔除尾随的裸 HTTP 状态括号与底层连接前缀，保留服务端业务说明。
  return firstPart
    .replace(/[（(]\s*HTTP\s*\d{3}\s*[）)]/gi, '')
    .replace(/Sidecar\s*连接暂不可用[:：].*$/i, '暂时无法连接本地服务，正在自动重连')
    .replace(/调用\s*Sidecar\s*失败/gi, '本地服务调用失败')
    .trim() || mapCodeFallbackMessage(code, httpStatus)
}

export function normalizeServerError(raw: unknown, httpStatus: number): ApiError {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    const errObj = rec.error && typeof rec.error === 'object' ? (rec.error as Record<string, unknown>) : rec
    const rawCode = errObj.code
    const code = isApiErrorCode(rawCode)
      ? rawCode
      : httpStatus >= 500
        ? 'runtime_unavailable'
        : 'internal'
    const message = sanitizeServerErrorMessage(errObj.message, httpStatus, code)
    return {
      code,
      message,
      ...(typeof errObj.retryable === 'boolean' ? { retryable: errObj.retryable } : {}),
      ...(errObj.detail && typeof errObj.detail === 'object' && !Array.isArray(errObj.detail)
        ? { detail: errObj.detail as Record<string, unknown> }
        : {}),
    }
  }
  const code: ApiErrorCode = httpStatus >= 500 ? 'runtime_unavailable' : 'internal'
  return {
    code,
    message: formatHttpStatusMessage(httpStatus),
    retryable: httpStatus >= 500,
  }
}

export function isAbortLikeError(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true
  return Boolean(err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError')
}

export function staleEpochError(staleEpoch: number, currentEpoch: number) {
  return apiErr('conflict', formatCancelMessage(true, false), {
    retryable: false,
    detail: { stale: true, staleEpoch, currentEpoch },
  })
}
