/**
 * src/web/api/client-helpers.ts —— Web API 客户端内部错误归一、默认请求通道与类型定义
 */

import {
  WEB_ROUTES,
  apiErr,
  isApiErrorCode,
  type ApiError,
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
  /** 业务动作（如外部会话服务缺省）返回 5xx/runtime_unavailable 时不误判为 Sidecar 断连。 */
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

/** 判断一条失败结果是否因切仓丢弃或请求被主动中止产生（用于同步层静默忽略）。 */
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
    const message = typeof errObj.message === 'string' && errObj.message.trim()
      ? errObj.message
      : `请求失败（HTTP ${httpStatus}）`
    return {
      code,
      message,
      ...(typeof errObj.retryable === 'boolean' ? { retryable: errObj.retryable } : {}),
      ...(errObj.detail && typeof errObj.detail === 'object' && !Array.isArray(errObj.detail)
        ? { detail: errObj.detail as Record<string, unknown> }
        : {}),
    }
  }
  return {
    code: httpStatus >= 500 ? 'runtime_unavailable' : 'internal',
    message: `请求失败（HTTP ${httpStatus}）`,
    retryable: httpStatus >= 500,
  }
}

export function isAbortLikeError(err: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true
  return Boolean(err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError')
}

export function staleEpochError(staleEpoch: number, currentEpoch: number) {
  return apiErr('conflict', '切仓代次已变更，丢弃旧仓响应', {
    retryable: false,
    detail: { stale: true, staleEpoch, currentEpoch },
  })
}
