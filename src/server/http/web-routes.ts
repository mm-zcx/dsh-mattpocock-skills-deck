// src/server/http/web-routes.ts —— Sidecar Web 通道（/api/v1/*）精确路径路由器与 Antigravity SidecarApp 适配器。
// 严格遵守服务层边界：仅调用 src/server/services/ 与 shared/api-contract，绝不越层直连房间或 SQLite，也绝不引用 legacy-rpc-compat。

import * as crypto from 'node:crypto'
import type * as http from 'node:http'

import {
  apiErr,
  VC_ROUTES,
  WEB_ROUTES,
  type ApiErrorCode,
  type ApiResult,
  type VcRequestPayload,
  type VcRoutePath,
  type WebRouteMap,
  type WebRoutePath,
} from '../../shared/api-contract/index.js'
import type { SidecarServices } from '../services/index.js'

const DEFAULT_MAX_BODY_BYTES = 4 * 1024 * 1024

export interface SidecarAppLike {
  api(
    routePath: string,
    handler: (
      data: Record<string, unknown>,
      req?: { headers?: Record<string, string | string[] | undefined> | Headers },
    ) => Promise<unknown> | unknown,
    method?: string,
  ): void
}

export interface WebRoutesOptions {
  /** 可选宿主 Web 通道令牌；设置后所有写/动作 POST 路由强制校验 X-Sidecar-Token 请求头。 */
  webToken?: string
  /** 是否要求 GET /api/v1/health 也携带 X-Sidecar-Token（默认允许健康检查免令牌探活）。 */
  requireTokenOnHealth?: boolean
  /** 单次请求体最大字节数（默认 4 MiB）。 */
  maxBodyBytes?: number
}

export interface WebRouteRequestContext {
  readonly backgroundPoll?: boolean
}

export type ExactWebRouteHandler<P extends WebRoutePath> = (
  payload: WebRouteMap[P]['req'],
  ctx?: WebRouteRequestContext,
) => Promise<ApiResult<WebRouteMap[P]['res']>>

type RouteDispatcherTable = {
  [P in WebRoutePath]: ExactWebRouteHandler<P>
}

interface CompiledRouteEntry {
  readonly path: WebRoutePath
  readonly method: 'GET' | 'POST'
  readonly execute: (payload: unknown, ctx?: WebRouteRequestContext) => Promise<ApiResult<unknown>>
}

function mapErrorCodeToHttpStatus(code: ApiErrorCode): number {
  switch (code) {
    case 'invalid_input':
    case 'backend_unselected':
    case 'backend_unsupported':
      return 400
    case 'auth_required':
      return 401
    case 'workspace_not_found':
      return 404
    case 'conflict':
      return 409
    case 'rate_limited':
      return 429
    case 'runtime_unavailable':
      return 503
    case 'timeout':
      return 504
    case 'internal':
    default:
      return 500
  }
}

function verifyHeaderToken(presentedRaw: string | string[] | undefined, expectedToken: string): boolean {
  const presented = Array.isArray(presentedRaw) ? presentedRaw[0] : presentedRaw
  if (typeof presented !== 'string' || presented.length === 0) return false
  const gotBuf = Buffer.from(presented, 'utf8')
  const expBuf = Buffer.from(expectedToken, 'utf8')
  if (gotBuf.length !== expBuf.length) return false
  return crypto.timingSafeEqual(gotBuf, expBuf)
}

function readHeaderValue(
  headers: Record<string, string | string[] | undefined> | Headers | undefined,
  name: string,
): string | string[] | undefined {
  if (!headers) return undefined
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name) ?? undefined
  }
  const rec = headers as Record<string, string | string[] | undefined>
  return rec[name] ?? rec[name.toLowerCase()]
}

function isBackgroundPollRequest(
  headers: Record<string, string | string[] | undefined> | Headers | undefined,
): boolean {
  const raw = readHeaderValue(headers, 'x-sidecar-background-poll')
  const val = Array.isArray(raw) ? raw[0] : raw
  return typeof val === 'string' && val.trim() === '1'
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  payload: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...(extraHeaders || {}),
  })
  res.end(body)
}

async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; status: number; err: ApiResult<never> }> {
  const chunks: Buffer[] = []
  let totalBytes = 0

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buf.length
    if (totalBytes > maxBytes) {
      return {
        ok: false,
        status: 413,
        err: apiErr('invalid_input', `请求体超过 ${maxBytes} 字节上限`),
      }
    }
    chunks.push(buf)
  }

  const rawText = Buffer.concat(chunks).toString('utf8').trim()
  if (!rawText) {
    return { ok: true, value: {} }
  }

  try {
    const parsed = JSON.parse(rawText) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        status: 400,
        err: apiErr('invalid_input', '请求体必须是 JSON 对象'),
      }
    }
    return { ok: true, value: parsed as Record<string, unknown> }
  } catch {
    return {
      ok: false,
      status: 400,
      err: apiErr('invalid_input', '请求体 JSON 解析失败'),
    }
  }
}

function buildVcDispatcherEntries(
  services: SidecarServices,
): Pick<RouteDispatcherTable, VcRoutePath> {
  const entries: Partial<Record<VcRoutePath, (payload: VcRequestPayload) => Promise<ApiResult<unknown>>>> = {}
  for (const descriptor of Object.values(VC_ROUTES)) {
    const routePath = descriptor.path
    entries[routePath] = (req) => services.versionControl.call(routePath, req)
  }
  return entries as Pick<RouteDispatcherTable, VcRoutePath>
}

function buildDispatcherTable(services: SidecarServices): RouteDispatcherTable {
  return {
    '/api/v1/health': () => services.health.getHealth(),
    '/api/v1/workspace.list': (req) => services.workspace.list(req),
    '/api/v1/workspace.detect': (req) => services.workspace.detect(req),
    '/api/v1/workspace.selectBackend': (req) => services.workspace.selectBackend(req),
    '/api/v1/workspace.labelColors.list': (req) => services.workspace.listLabelColors(req),
    '/api/v1/workspace.labelColors.save': (req) => services.workspace.saveLabelColors(req),
    '/api/v1/workspace.attention': (req) => services.workspace.reportAttention(req),
    '/api/v1/snapshot.read': (req) => services.snapshot.read(req),
    '/api/v1/snapshot.changes': (req, ctx) => services.snapshot.changes(req, ctx),
    '/api/v1/snapshot.refresh': (req) => services.snapshot.refresh(req),
    '/api/v1/notifications.list': (req) => services.snapshot.listNotifications(req),
    '/api/v1/notifications.ack': (req) => services.snapshot.ackNotifications(req),
    '/api/v1/tickets.detail': (req) => services.tickets.detail(req),
    '/api/v1/tickets.create': (req) => services.tickets.create(req),
    '/api/v1/tickets.patch': (req) => services.tickets.patch(req),
    '/api/v1/tickets.comments': (req) => services.tickets.comments(req),
    '/api/v1/tickets.mapDetail': (req) => services.tickets.mapDetail(req),
    '/api/v1/tickets.handover': (req) => services.tickets.handover(req),
    '/api/v1/tickets.workRoute': (req) => services.tickets.workRoute(req),
    '/api/v1/checks.list': (req) => services.checksSkills.listChecks(req),
    '/api/v1/checks.run': (req) => services.checksSkills.runChecks(req),
    '/api/v1/skills.list': (req) => services.checksSkills.listSkills(req),
    '/api/v1/skills.readDoc': (req) => services.checksSkills.readSkillDoc(req),
    '/api/v1/settings.get': () => services.settingsLogs.getSettings(),
    '/api/v1/settings.set': (req) => services.settingsLogs.setSettings(req),
    '/api/v1/prefs.get': () => services.settingsLogs.getPrefs(),
    '/api/v1/prefs.set': (req) => services.settingsLogs.setPrefs(req),
    '/api/v1/prefs.remove': (req) => services.settingsLogs.removePrefs(req),
    '/api/v1/logs.status': () => services.settingsLogs.logsStatus(),
    '/api/v1/logs.export': (req) => services.settingsLogs.logsExport(req),
    '/api/v1/logs.openDir': () => services.settingsLogs.logsOpenDir(),
    '/api/v1/logs.switch.set': (req) => services.settingsLogs.logsSwitchSet(req),
    '/api/v1/logs.clear': (req) => services.settingsLogs.logsClear(req),
    '/api/v1/logs.batch': (req) => services.settingsLogs.logsBatch(req),
    '/api/v1/shell.openPath': (req) => services.shell.openPath(req),
    '/api/v1/shell.pickDirectory': (req) => services.shell.pickDirectory(req),
    '/api/v1/shell.openExternal': (req) => services.shell.openExternal(req),
    ...buildVcDispatcherEntries(services),
  }
}

function buildRouteMap(services: SidecarServices): ReadonlyMap<string, CompiledRouteEntry> {
  const table = buildDispatcherTable(services)
  const map = new Map<string, CompiledRouteEntry>()

  for (const descriptor of Object.values(WEB_ROUTES)) {
    const routePath = descriptor.path
    if (routePath.includes('*') || routePath.includes(':')) {
      throw new Error(`非法路由契约：${routePath} 禁止包含通配符或路径参数`)
    }
    const handler = table[routePath] as (
      payload: unknown,
      ctx?: WebRouteRequestContext,
    ) => Promise<ApiResult<unknown>>
    map.set(routePath, {
      path: routePath,
      method: descriptor.method,
      execute: handler,
    })
  }
  return map
}

/**
 * 为标准 `node:http` 服务器创建 `/api/v1/*` 精确路径请求处理器。
 * 返回 `true` 表示该请求已匹配某条精确路由并完成响应；返回 `false` 表示未命中 `/api/v1/*`。
 */
export function createWebRouteHandler(
  services: SidecarServices,
  options: WebRoutesOptions = {},
): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean> {
  const routeMap = buildRouteMap(services)
  const expectedToken = typeof options.webToken === 'string' && options.webToken.length > 0
    ? options.webToken
    : null
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES

  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> => {
    let pathname = '/'
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    } catch {
      return false
    }

    const entry = routeMap.get(pathname)
    if (!entry) {
      return false
    }

    const method = (req.method || 'GET').toUpperCase()
    if (method !== entry.method) {
      sendJson(
        res,
        405,
        apiErr('invalid_input', `请求方法不被允许：${entry.path} 仅支持 ${entry.method}`),
        { Allow: entry.method },
      )
      return true
    }

    if (expectedToken) {
      const tokenHeader = readHeaderValue(req.headers, 'x-sidecar-token')
      const mustAuthenticate = entry.method === 'POST' || options.requireTokenOnHealth === true
      if (mustAuthenticate && !verifyHeaderToken(tokenHeader, expectedToken)) {
        sendJson(res, 401, apiErr('auth_required', '缺少或非法的 X-Sidecar-Token 请求头'))
        return true
      }
      if (!mustAuthenticate && tokenHeader !== undefined && !verifyHeaderToken(tokenHeader, expectedToken)) {
        sendJson(res, 401, apiErr('auth_required', 'X-Sidecar-Token 验证失败'))
        return true
      }
    }

    let payload: unknown = undefined
    if (entry.method === 'POST') {
      const bodyResult = await readJsonBody(req, maxBodyBytes)
      if (!bodyResult.ok) {
        sendJson(res, bodyResult.status, bodyResult.err)
        return true
      }
      payload = bodyResult.value
    }

    const backgroundPoll = isBackgroundPollRequest(req.headers)
    try {
      const result = await entry.execute(payload, { backgroundPoll })
      const status = result.ok ? 200 : mapErrorCodeToHttpStatus(result.error.code)
      sendJson(
        res,
        status,
        result,
        backgroundPoll ? { 'X-Sidecar-Background-Poll': '1' } : undefined,
      )
    } catch {
      sendJson(res, 500, apiErr('internal', 'Sidecar 处理请求时发生未预期内部错误'))
    }
    return true
  }
}

/** 将全部 `/api/v1/*` 精确路径路由（含 7 大应用服务域与 69 条 Git 版本管理路由）挂载到 Antigravity SidecarApp。 */
export function registerWebRoutes(
  app: SidecarAppLike,
  services: SidecarServices,
  options: WebRoutesOptions = {},
): void {
  const routeMap = buildRouteMap(services)
  const expectedToken = typeof options.webToken === 'string' && options.webToken.length > 0
    ? options.webToken
    : null

  for (const entry of routeMap.values()) {
    app.api(
      entry.path,
      async (data, req) => {
        if (expectedToken && req?.headers) {
          const tokenHeader = readHeaderValue(req.headers, 'x-sidecar-token')
          const mustAuthenticate = entry.method === 'POST' || options.requireTokenOnHealth === true
          if (mustAuthenticate && !verifyHeaderToken(tokenHeader, expectedToken)) {
            return apiErr('auth_required', '缺少或非法的 X-Sidecar-Token 请求头')
          }
        }
        const backgroundPoll = isBackgroundPollRequest(req?.headers)
        try {
          return await entry.execute(
            entry.method === 'GET' ? undefined : (data || {}),
            { backgroundPoll },
          )
        } catch {
          return apiErr('internal', 'Sidecar 处理请求时发生未预期内部错误')
        }
      },
      entry.method,
    )
  }
}
