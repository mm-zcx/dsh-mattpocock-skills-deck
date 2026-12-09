// src/server/http/legacy-rpc-compat.ts —— 严格物理隔离的临时旧面板兼容桥。
// 职责：将旧版右侧面板的 /api/health、/api/storage、/api/workspaces 与 /api/rpc 请求平滑转接到新 Sidecar 服务与组装模块。
// 约定：仅用于阶段一~阶段二过渡期；任何新服务、shared、MCP、Web 或 web-routes.ts 严禁反向引用本文件。

import type * as http from 'node:http'
import * as path from 'node:path'

import { createVersionControl } from '../../host/versionControl.js'
import type { SidecarServices } from '../services/index.js'
import type { SidecarAppLike } from './web-routes.js'

const DEFAULT_MAX_BODY_BYTES = 4 * 1024 * 1024

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(JSON.stringify(payload))
}

async function readJsonBody(
  req: http.IncomingMessage,
  maxBytes: number,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) {
      return { ok: false, status: 413, error: '请求体过大' }
    }
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return { ok: true, value: {} }
  try {
    const parsed = JSON.parse(text) as unknown
    if (!isPlainObject(parsed)) {
      return { ok: false, status: 400, error: '请求体必须是 JSON 对象' }
    }
    return { ok: true, value: parsed }
  } catch {
    return { ok: false, status: 400, error: 'JSON 解析失败' }
  }
}

export interface LegacyRpcCompatController {
  handleHealth(): Promise<Record<string, unknown>>
  handleStorage(data: Record<string, unknown>): Promise<Record<string, unknown>>
  handleWorkspaces(data: Record<string, unknown>): Promise<Record<string, unknown>>
  handleRpc(data: Record<string, unknown>): Promise<Record<string, unknown>>
}

/** 创建旧版 `/api/*` 兼容控制器（无全局 activeCwd 状态，多窗口并发互不串台）。 */
export function createLegacyRpcCompatController(services: SidecarServices): LegacyRpcCompatController {
  const { assembly } = services
  let vcPromise: Promise<Record<string, (args: Record<string, unknown>) => Promise<unknown>>> | null = null

  async function getVersionControl(): Promise<Record<string, (args: Record<string, unknown>) => Promise<unknown>>> {
    if (!vcPromise) {
      vcPromise = Promise.resolve(
        createVersionControl(assembly.versionControlDeps) as Record<
          string,
          (args: Record<string, unknown>) => Promise<unknown>
        >,
      )
    }
    return vcPromise
  }

  async function resolveRequestCwd(args: Record<string, unknown>): Promise<string> {
    if (typeof args.cwd === 'string' && args.cwd.trim().length > 0) {
      return assembly.canonicalKey(args.cwd.trim())
    }
    const listRes = await services.workspace.list({})
    if (listRes.ok && listRes.data.workspaces.length > 0) {
      return listRes.data.workspaces[0].cwd
    }
    return ''
  }

  async function dispatchRpcMethod(method: string, rawArgs: Record<string, unknown>): Promise<unknown> {
    const args = { ...rawArgs }

    if (method === 'wf.cwd' || method === 'cwd') {
      if (typeof args.cwd === 'string' && args.cwd.trim()) {
        const canonical = await assembly.canonicalKey(args.cwd.trim())
        return { ok: true, cwd: canonical }
      }
      const listRes = await services.workspace.list({})
      const fallback = listRes.ok ? listRes.data.workspaces[0]?.cwd ?? '' : ''
      return fallback ? { ok: true, cwd: fallback } : { ok: false, error: 'no-workspace' }
    }

    if (method === 'skill.readDoc') {
      // 保留旧面板对随包 file 参数（如 GLOSSARY.md / issue-tracker.md）的完整支持，同时支持工作区覆盖
      const docRes = await assembly.skills.readDoc(args as { name?: string; file?: string; skill?: string })
      if (docRes && docRes.ok === true) return docRes
      if (typeof args.name === 'string' && args.file === undefined) {
        const res = await services.checksSkills.readSkillDoc({
          skillName: args.name,
          ...(typeof args.cwd === 'string' ? { cwd: args.cwd } : {}),
        })
        if (res.ok) {
          return {
            ok: true,
            md: res.data.en ?? res.data.zh ?? '',
            path: res.data.path ?? '',
            mdZh: res.data.zh ?? null,
          }
        }
      }
      return docRes
    }

    if (method === 'wf.settings') {
      const res = await services.settingsLogs.getSettings()
      if (!res.ok) return { ok: false, error: { kind: res.error.code, message: res.error.message } }
      return { ok: true, settings: res.data.settings, value: res.data.settings }
    }
    if (method === 'wf.getSettings') {
      return assembly.settings.handleGetSettings()
    }
    if (method === 'wf.settingsSet' || method === 'wf.setSettings') {
      if (isPlainObject(args.patch)) {
        const res = await services.settingsLogs.setSettings({ patch: args.patch })
        return res.ok
          ? { ok: true, value: res.data.settings, settings: res.data.settings }
          : { ok: false, error: { kind: res.error.code, message: res.error.message } }
      }
      return assembly.settings.handleSetSettings(args)
    }

    if (method === 'wf.logStatus') {
      const res = await services.settingsLogs.logsStatus()
      return res.ok
        ? { ok: true, ...res.data }
        : { ok: false, error: res.error.message }
    }
    if (method === 'wf.logGetSwitch') return assembly.logger.handleLogGetSwitch?.() ?? { ok: true, enabled: false }
    if (method === 'wf.logSetSwitch') return assembly.logger.handleLogSetSwitch?.(args) ?? { ok: true }
    if (method === 'wf.logExport') return assembly.logger.handleLogExport?.(args) ?? { ok: false, reason: 'unavailable' }
    if (method === 'wf.logClear') return assembly.logger.handleLogClear?.(args) ?? { ok: true }
    if (method === 'wf.logBatch') return assembly.logger.handleLogBatch?.(args) ?? { ok: true }

    if (method === 'wf.gateStats') return assembly.hostAccess.getGateStats()

    // 以下端点在未显式传 cwd 时按当前请求的偏好列表兜底，不写入共享全局 activeCwd
    if (!args.cwd) {
      const fallback = await resolveRequestCwd(args)
      if (fallback) args.cwd = fallback
    }

    if (method === 'wf.snapshot') return assembly.snapshotOps.handleSnapshot(args)
    if (method === 'wf.refresh') return assembly.snapshotOps.handleRefresh(args)
    if (method === 'wf.snapshotVersion') return assembly.snapshotOps.handleSnapshotVersion(args)
    if (method === 'wf.snapshotChanges') return assembly.snapshotOps.handleSnapshotChanges(args)
    if (method === 'wf.containerProjection') return assembly.snapshotOps.handleContainerProjection(args)
    if (method === 'wf.snapshotStoreStats') return assembly.snapshotOps.handleSnapshotStoreStats(args)
    if (method === 'wf.probe') return assembly.snapshotOps.handleProbe(args)

    if (method === 'wf.detect') return assembly.checks.handleDetect(args)
    if (method === 'wf.checks' || method === 'wf.chain') return assembly.checks.handleChain(args)

    if (method === 'wf.backend' || method === 'wf.selection') return assembly.workspace.handleSelection(args)
    if (method === 'wf.backendSelect' || method === 'wf.bind') {
      const normalized = {
        ...args,
        ...(args.backendId === undefined && typeof args.backend === 'string' ? { backendId: args.backend } : {}),
      }
      return assembly.workspace.handleBind(normalized)
    }
    if (method === 'wf.bindings') return assembly.workspace.handleBindings(args)
    if (method === 'wf.registry') return assembly.workspace.handleRegistry()
    if (method === 'wf.setupLayout') return assembly.workspace.handleSetupLayout(args)
    if (method === 'wf.listLabels') return assembly.workspace.handleListLabels(args)
    if (method === 'wf.setLabelColors') return assembly.workspace.handleSetLabelColors(args)

    if (method === 'wf.issue' || method === 'wf.issueDetail') {
      const numVal = args.number !== undefined ? args.number : (args.key !== undefined ? args.key : undefined)
      return assembly.ticketOps.handleIssueDetail({ ...args, ...(numVal !== undefined ? { number: numVal } : {}) })
    }
    if (method === 'wf.issueComments') return assembly.ticketOps.handleIssueComments(args)
    if (method === 'wf.commentIssue') return assembly.ticketOps.handleCommentIssue(args)
    if (method === 'wf.issuesPage') return assembly.ticketOps.handleIssuesPage(args)
    if (method === 'wf.mapDetail' || method === 'wf.mapTickets') {
      return assembly.ticketOps.handleMapTickets(args)
    }
    if (method === 'wf.handoffLatest') return assembly.ticketOps.handleHandoffLatest(args)
    if (method === 'wf.handoffResolve') return assembly.ticketOps.handleHandoffResolve(args)
    if (method === 'wf.claim') return assembly.ticketOps.handleClaim(args)
    if (method === 'wf.workRoute') return assembly.ticketOps.handleWorkRoute(args)

    if (method === 'wf.notifications') return assembly.notifications.handleNotifications(args)
    if (method === 'wf.focus') {
      return assembly.attention.handleFocus(
        args as Parameters<typeof assembly.attention.handleFocus>[0],
      )
    }

    if (method === 'wf.openFolder') return assembly.picker.handleOpenFolder(args)
    if (method === 'wf.pickDirectory') return assembly.picker.handlePickDirectory(args)
    if (method === 'wf.pickFile') return assembly.picker.handlePickFile(args)
    if (method === 'wf.openPath') return assembly.picker.handleOpenPath(args)

    if (method === 'wf.deckExec') {
      const tool = String(args.tool || '')
      const toolArgs = isPlainObject(args.args) ? args.args : {}
      const cwd = typeof args.cwd === 'string' ? args.cwd : ''
      const sessionId = typeof args.sessionId === 'string' ? args.sessionId : undefined
      return assembly.deckTools.exec(tool, toolArgs, { cwd, ...(sessionId ? { sessionId } : {}) })
    }

    if (method.startsWith('wf.git')) {
      const suffix = method.slice('wf.git'.length)
      const fnName = `handleGit${suffix}`
      const vc = await getVersionControl()
      const fn = vc[fnName]
      if (typeof fn === 'function') {
        return fn(args)
      }
      return { ok: false, error: `未知的 Git RPC 方法：${method}` }
    }

    return { ok: false, error: `未知的兼容 RPC 方法：${method}` }
  }

  return {
    async handleHealth(): Promise<Record<string, unknown>> {
      return {
        ok: true,
        pluginRoot: assembly.ports.env.pluginRoot,
        dataDir: assembly.ports.env.dataDir,
        runtime: assembly.runtime,
      }
    },

    async handleStorage(data: Record<string, unknown>): Promise<Record<string, unknown>> {
      const op = String(data.op || '')
      if (op === 'load') {
        const res = await services.settingsLogs.getPrefs()
        return res.ok ? { ok: true, entries: res.data.prefs } : { ok: false, error: res.error.message }
      }
      if (op === 'set' && typeof data.key === 'string') {
        const res = await services.settingsLogs.setPrefs({
          key: data.key,
          value: String(data.value ?? ''),
        })
        return res.ok ? { ok: true } : { ok: false, error: res.error.message }
      }
      if (op === 'remove' && typeof data.key === 'string') {
        const res = await services.settingsLogs.removePrefs({ key: data.key })
        return res.ok ? { ok: true } : { ok: false, error: res.error.message }
      }
      return { ok: false, error: 'invalid storage op' }
    },

    async handleWorkspaces(data: Record<string, unknown>): Promise<Record<string, unknown>> {
      const conversationId = typeof data.conversationId === 'string' ? data.conversationId.trim() : ''
      const workspaceUris = Array.isArray(data.workspaceUris)
        ? data.workspaceUris.filter((x): x is string => typeof x === 'string')
        : undefined
      const reqCwd = typeof data.cwd === 'string' && data.cwd.trim() ? data.cwd.trim() : undefined

      const listRes = await services.workspace.list({
        ...(conversationId ? { conversationId } : {}),
        ...(workspaceUris ? { workspaceUris } : {}),
      })

      const workspaces = listRes.ok
        ? listRes.data.workspaces.map((w) => ({
            cwd: w.cwd,
            name: w.name || path.basename(w.cwd) || w.cwd,
            source: w.active ? 'active' : 'known',
            backendId: w.backendId,
          }))
        : []

      const activeCwd = reqCwd
        ? await assembly.canonicalKey(reqCwd)
        : (workspaces[0]?.cwd ?? '')
      const hostCwd = workspaces[0]?.cwd ?? ''

      return {
        ok: true,
        activeCwd,
        hostCwd,
        conversationId,
        view: 'aux_pane',
        workspaces,
      }
    },

    async handleRpc(data: Record<string, unknown>): Promise<Record<string, unknown>> {
      const method = String(data.method || '')
      if (!method) {
        return { ok: false, error: '缺少 RPC method 参数' }
      }
      const rpcArgs = isPlainObject(data.args) ? data.args : {}
      try {
        const value = await dispatchRpcMethod(method, rpcArgs)
        return { ok: true, value }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        return { ok: false, error: msg.split(/\r?\n/)[0] || '兼容 RPC 执行失败' }
      }
    },
  }
}

/** 为标准 `node:http` 测试或过渡服务器提供旧版 `/api/health`、`/api/storage`、`/api/workspaces` 与 `/api/rpc` 分发。 */
export function createLegacyRpcCompatHandler(
  services: SidecarServices,
  options: { maxBodyBytes?: number } = {},
): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean> {
  const controller = createLegacyRpcCompatController(services)
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES

  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> => {
    let pathname = '/'
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    } catch {
      return false
    }

    const method = (req.method || 'GET').toUpperCase()
    if (pathname === '/api/health') {
      if (method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
        return true
      }
      sendJson(res, 200, await controller.handleHealth())
      return true
    }

    if (pathname === '/api/storage' || pathname === '/api/workspaces' || pathname === '/api/rpc') {
      if (method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method Not Allowed' })
        return true
      }
      const parsed = await readJsonBody(req, maxBodyBytes)
      if (!parsed.ok) {
        sendJson(res, parsed.status, { ok: false, error: parsed.error })
        return true
      }
      if (pathname === '/api/storage') {
        sendJson(res, 200, await controller.handleStorage(parsed.value))
        return true
      }
      if (pathname === '/api/workspaces') {
        sendJson(res, 200, await controller.handleWorkspaces(parsed.value))
        return true
      }
      sendJson(res, 200, await controller.handleRpc(parsed.value))
      return true
    }

    return false
  }
}

/** 将临时兼容桥挂接到 Antigravity SidecarApp。 */
export function registerLegacyRpcCompatRoutes(
  app: SidecarAppLike,
  services: SidecarServices,
): void {
  const controller = createLegacyRpcCompatController(services)
  app.api('/api/health', () => controller.handleHealth(), 'GET')
  app.api('/api/storage', (data) => controller.handleStorage(data || {}), 'POST')
  app.api('/api/workspaces', (data) => controller.handleWorkspaces(data || {}), 'POST')
  app.api('/api/rpc', (data) => controller.handleRpc(data || {}), 'POST')
}
