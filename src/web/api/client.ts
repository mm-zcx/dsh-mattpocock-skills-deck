/**
 * src/web/api/client.ts —— 原生模块化 Sidecar 前端的强类型 `/api/v1/*` 客户端
 *
 * 契约与防线：
 *   1. 直接消费 src/shared/api-contract/index.ts 的 WEB_ROUTES、WebRouteMap、ApiResult 与 ApiErrorCode；
 *   2. 内置单调切仓代次 switchEpoch 与按代次/请求域管理的 AbortController 防切仓串台；
 *   3. 网络断开、超时或服务端异常时自动触发轻量退避探测 GET /api/v1/health，恢复后通知重同步；
 *   4. 对外错误文案与重连原因统一走中文净化函数，杜绝裸英文或 HTTP 内部细节泄露。
 */

import {
  apiErr,
  type ApiResult,
  type SnapshotChangesData,
  type SnapshotChangesRequest,
  type WebHealthData,
  type WebRouteMap,
  type WebRoutePath,
} from '../../shared/api-contract/index.js'
import {
  DEFAULT_HEALTH_BACKOFF_MS,
  GLOBAL_NON_WORKSPACE_ROUTES,
  ROUTE_METHOD_BY_PATH,
  formatCancelMessage,
  formatHttpStatusMessage,
  formatNetworkErrorMessage,
  isAbortLikeError,
  isStaleOrAbortedResult,
  isTimeoutLikeError,
  normalizeServerError,
  resolveDefaultFetch,
  staleEpochError,
  type ConnectionChangeDetail,
  type ConnectionStatus,
  type FetchLike,
  type WebApiRequestOptions,
} from './client-helpers.js'

export {
  DEFAULT_HEALTH_BACKOFF_MS,
  isStaleOrAbortedResult,
  type ConnectionChangeDetail,
  type ConnectionStatus,
  type FetchLike,
  type WebApiRequestOptions,
}

export interface WebApiClientOptions {
  readonly fetchImpl?: FetchLike
  readonly baseUrl?: string
  readonly token?: string
  readonly backoffScheduleMs?: readonly number[]
  readonly setTimeoutImpl?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  readonly clearTimeoutImpl?: (id: ReturnType<typeof setTimeout>) => void
  readonly onConnectionChange?: (status: ConnectionStatus, detail?: ConnectionChangeDetail) => void
  readonly onRecovered?: (health: WebHealthData) => void
}

export interface WebApiClient {
  call<P extends WebRoutePath>(
    path: P,
    payload: WebRouteMap[P]['req'],
    options?: WebApiRequestOptions,
  ): Promise<ApiResult<WebRouteMap[P]['res']>>
  snapshotChanges(
    payload: SnapshotChangesRequest,
    options?: Omit<WebApiRequestOptions, 'workspaceScoped' | 'domain'>,
  ): Promise<ApiResult<SnapshotChangesData>>
  probeHealth(): Promise<ApiResult<WebHealthData>>
  getSwitchEpoch(): number
  advanceSwitchEpoch(): number
  abortDomain(domain: string): void
  abortAll(): void
  getConnectionStatus(): ConnectionStatus
  subscribeConnection(listener: (status: ConnectionStatus, detail?: ConnectionChangeDetail) => void): () => void
  subscribeRecovered(listener: (health: WebHealthData) => void): () => void
  dispose(): void
}

interface InFlightEntry {
  readonly controller: AbortController
  readonly epoch: number
  readonly workspaceScoped: boolean
  readonly domain: string
}

export function createWebApiClient(options: WebApiClientOptions = {}): WebApiClient {
  const fetchFn: FetchLike = options.fetchImpl ?? resolveDefaultFetch()
  const baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '')
  const schedule = options.backoffScheduleMs && options.backoffScheduleMs.length > 0
    ? options.backoffScheduleMs
    : DEFAULT_HEALTH_BACKOFF_MS
  const setTimer = options.setTimeoutImpl ?? ((fn, ms) => globalThis.setTimeout(fn, ms))
  const clearTimer = options.clearTimeoutImpl ?? ((id) => globalThis.clearTimeout(id))

  let currentEpoch = 1
  let connectionStatus: ConnectionStatus = 'connected'
  let disposed = false
  let probeTimer: ReturnType<typeof setTimeout> | null = null
  let probeAttempt = 0
  let probeInFlight = false

  const inFlight = new Set<InFlightEntry>()
  const connectionListeners = new Set<(status: ConnectionStatus, detail?: ConnectionChangeDetail) => void>()
  const recoveredListeners = new Set<(health: WebHealthData) => void>()
  if (options.onConnectionChange) connectionListeners.add(options.onConnectionChange)
  if (options.onRecovered) recoveredListeners.add(options.onRecovered)

  const setConnection = (next: ConnectionStatus, detail?: ConnectionChangeDetail): void => {
    const prev = connectionStatus
    connectionStatus = next
    if (prev === next && !detail?.health) return
    for (const listener of Array.from(connectionListeners)) {
      try { listener(next, detail) } catch {}
    }
  }

  const clearProbeTimer = (): void => {
    if (probeTimer !== null) {
      clearTimer(probeTimer)
      probeTimer = null
    }
  }

  const notifyRecovered = (health: WebHealthData): void => {
    for (const listener of Array.from(recoveredListeners)) {
      try { listener(health) } catch {}
    }
  }

  const executeRaw = async <P extends WebRoutePath>(
    path: P,
    payload: WebRouteMap[P]['req'],
    reqOpts: WebApiRequestOptions,
    skipReconnectTrigger: boolean,
  ): Promise<ApiResult<WebRouteMap[P]['res']>> => {
    if (disposed) {
      return apiErr('conflict', '连接已关闭，请重新打开面板后重试', {
        retryable: false,
        detail: { aborted: true },
      })
    }
    const method = ROUTE_METHOD_BY_PATH.get(path)
    if (!method) {
      return apiErr('invalid_input', '暂不支持此操作，请刷新面板后重试')
    }

    const workspaceScoped = reqOpts.workspaceScoped ?? !GLOBAL_NON_WORKSPACE_ROUTES.has(path)
    const requestEpoch = reqOpts.epoch ?? currentEpoch
    const domain = reqOpts.domain ?? path
    if (workspaceScoped && requestEpoch !== currentEpoch) {
      return staleEpochError(requestEpoch, currentEpoch)
    }

    if (reqOpts.abortPreviousInDomain) {
      for (const entry of Array.from(inFlight)) {
        if (entry.domain === domain) {
          entry.controller.abort()
          inFlight.delete(entry)
        }
      }
    }

    const controller = new AbortController()
    const entry: InFlightEntry = { controller, epoch: requestEpoch, workspaceScoped, domain }
    inFlight.add(entry)
    const onExternalAbort = (): void => controller.abort()
    if (reqOpts.signal) {
      if (reqOpts.signal.aborted) {
        inFlight.delete(entry)
        const stale = workspaceScoped && requestEpoch !== currentEpoch
        return apiErr('conflict', formatCancelMessage(stale, !stale), {
          retryable: false,
          detail: { aborted: true, stale },
        })
      }
      reqOpts.signal.addEventListener('abort', onExternalAbort, { once: true })
    }

    try {
      const headers: Record<string, string> = { ...(reqOpts.headers || {}) }
      if (method === 'POST') headers['Content-Type'] = 'application/json'
      if (options.token) headers['X-Sidecar-Token'] = options.token
      if (reqOpts.backgroundPoll) headers['X-Sidecar-Background-Poll'] = '1'

      const response = await fetchFn(`${baseUrl}${path}`, {
        method,
        headers,
        signal: controller.signal,
        ...(method === 'POST' ? { body: JSON.stringify(payload ?? {}) } : {}),
      })
      if (workspaceScoped && requestEpoch !== currentEpoch) return staleEpochError(requestEpoch, currentEpoch)

      const text = await response.text()
      if (workspaceScoped && requestEpoch !== currentEpoch) return staleEpochError(requestEpoch, currentEpoch)

      let parsed: unknown = null
      if (text) {
        try { parsed = JSON.parse(text) } catch { parsed = null }
      }

      if (response.status >= 500) {
        const normalized = normalizeServerError(parsed, response.status)
        if (!skipReconnectTrigger && !reqOpts.skipReconnectProbe) {
          scheduleHealthProbe(formatHttpStatusMessage(response.status))
        }
        return { ok: false, error: normalized }
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: normalizeServerError(null, response.status || 500) }
      }

      const env = parsed as Record<string, unknown>
      if (env.ok === true && response.ok) {
        if (!skipReconnectTrigger && connectionStatus !== 'connected') {
          clearProbeTimer()
          probeAttempt = 0
          setConnection('connected')
        }
        return env as unknown as ApiResult<WebRouteMap[P]['res']>
      }

      const err = normalizeServerError(env, response.status)
      if (!skipReconnectTrigger && !reqOpts.skipReconnectProbe && err.code === 'runtime_unavailable') {
        scheduleHealthProbe(err.message)
      }
      return { ok: false, error: err }
    } catch (err) {
      if (isAbortLikeError(err, controller.signal) || (workspaceScoped && requestEpoch !== currentEpoch)) {
        const stale = workspaceScoped && requestEpoch !== currentEpoch
        const callerAborted = !stale && reqOpts.signal?.aborted === true
        return apiErr('conflict', formatCancelMessage(stale, callerAborted), {
          retryable: false,
          detail: { aborted: true, stale },
        })
      }
      const isTimedOut = isTimeoutLikeError(err)
      const userMessage = formatNetworkErrorMessage(err)
      if (!skipReconnectTrigger && !reqOpts.skipReconnectProbe) scheduleHealthProbe(userMessage)
      return apiErr('runtime_unavailable', userMessage, {
        retryable: true,
        detail: isTimedOut ? { networkError: true, timedOut: true } : { networkError: true },
      })
    } finally {
      inFlight.delete(entry)
      reqOpts.signal?.removeEventListener('abort', onExternalAbort)
    }
  }

  const runHealthProbeStep = async (): Promise<void> => {
    if (disposed || probeInFlight) return
    probeInFlight = true
    try {
      const res = await executeRaw('/api/v1/health', undefined, { workspaceScoped: false, domain: 'health' }, true)
      if (disposed) return
      if (res.ok) {
        clearProbeTimer()
        probeAttempt = 0
        setConnection('connected', { health: res.data })
        notifyRecovered(res.data)
        return
      }
      probeAttempt += 1
      const nextDelay = schedule[Math.min(probeAttempt, schedule.length - 1)]
      setConnection('reconnecting', { reason: res.error.message, attempt: probeAttempt })
      probeTimer = setTimer(() => { probeTimer = null; void runHealthProbeStep() }, nextDelay)
    } finally {
      probeInFlight = false
    }
  }

  const scheduleHealthProbe = (reason: string): void => {
    if (disposed) return
    setConnection('reconnecting', { reason, attempt: probeAttempt })
    if (probeTimer !== null || probeInFlight) return
    const delay = schedule[Math.min(probeAttempt, schedule.length - 1)]
    probeTimer = setTimer(() => { probeTimer = null; void runHealthProbeStep() }, delay)
  }

  return {
    call: (path, payload, reqOpts = {}) => executeRaw(path, payload, reqOpts, false),
    snapshotChanges: (payload, reqOpts = {}) => executeRaw(
      '/api/v1/snapshot.changes',
      payload,
      {
        ...reqOpts,
        workspaceScoped: true,
        domain: 'snapshot-changes',
        backgroundPoll: reqOpts.backgroundPoll ?? true,
        abortPreviousInDomain: true,
      },
      false,
    ),
    probeHealth: () => executeRaw('/api/v1/health', undefined, { workspaceScoped: false, domain: 'health' }, true),
    getSwitchEpoch: () => currentEpoch,
    advanceSwitchEpoch() {
      currentEpoch += 1
      for (const entry of Array.from(inFlight)) {
        if (entry.workspaceScoped && entry.epoch < currentEpoch) {
          entry.controller.abort()
          inFlight.delete(entry)
        }
      }
      return currentEpoch
    },
    abortDomain(domain: string) {
      for (const entry of Array.from(inFlight)) {
        if (entry.domain === domain) {
          entry.controller.abort()
          inFlight.delete(entry)
        }
      }
    },
    abortAll() {
      for (const entry of Array.from(inFlight)) {
        entry.controller.abort()
        inFlight.delete(entry)
      }
    },
    getConnectionStatus: () => connectionStatus,
    subscribeConnection(listener) {
      connectionListeners.add(listener)
      return () => { connectionListeners.delete(listener) }
    },
    subscribeRecovered(listener) {
      recoveredListeners.add(listener)
      return () => { recoveredListeners.delete(listener) }
    },
    dispose() {
      disposed = true
      clearProbeTimer()
      for (const entry of Array.from(inFlight)) entry.controller.abort()
      inFlight.clear()
      connectionListeners.clear()
      recoveredListeners.clear()
    },
  }
}
