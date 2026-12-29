/**
 * src/server/http/ipc-server.ts —— 唯一 Sidecar 守护进程的独立内部 IPC HTTP 服务端
 *
 * 为什么单独起一条 `127.0.0.1:0` 服务而不复用 `SidecarApp` 端口：
 *   1. `SidecarApp` 仅服务右侧辅助面板的 Web 视图且不透传请求头/流控制；内部工具与状态条转发必须拥有
 *      独立鉴权、独立超时与防重绑定边界，绝不混用 Web 令牌（ADR 20261209 §2.1）。
 *   2. 监听就绪后将 `{ pid, instanceId, startedAt, host, port, token, pluginVersion }` 原子写入
 *      `${dataDir}/sidecar-ipc.json`；优雅退出时先关服务再核对磁盘 `instanceId === 自身`，
 *      避免旧进程晚退误删新拉起实例的发现文件。
 *   3. 256 位 Bearer 令牌仅存于内存与 `0o600` 发现文件，任何诊断日志与错误响应中严禁出现令牌原文。
 */

import * as crypto from 'node:crypto'
import * as fsp from 'node:fs/promises'
import * as http from 'node:http'

import {
  apiErr,
  apiOk,
  DISCOVERY_SCHEMA_VERSION,
  IPC_ROUTES,
  type ApiResult,
  type DiscoveryFile,
  type IpcDeckExecData,
  type IpcDeckExecRequest,
  type IpcHealthData,
  type IpcPrefsMutateData,
  type IpcPrefsMutateRequest,
  type IpcStatusBarReadData,
  type IpcStatusBarReadRequest,
  type RuntimeHealthInfo,
} from '../../shared/api-contract/index.js'
import { resolveDiscoveryFilePath } from '../../shared/plugin-data-dir.js'
import { humanizeErrorMessage, sanitizeDiagnosticErrorLine } from '../services/error-sanitize.js'
import {
  atomicWriteDiscoveryFileWithDelays,
  isAllowedLoopbackHostHeader,
  isApiResultEnvelope,
  mapErrorCodeToHttpStatus,
  readOptionalJsonObject,
  RequestBodyError,
  sendIpcJson,
  validateDeckExecBody,
  validatePrefsMutateBody,
  validateStatusBarBody,
  verifyTimingSafeBearer,
  type AtomicWriteDiscoveryOptions,
} from './ipc-protocol-helpers.js'

export {
  isAllowedLoopbackHostHeader,
  verifyTimingSafeBearer,
  type AtomicWriteDiscoveryOptions,
}

const DEFAULT_PLUGIN_VERSION = '2.0.0'
const DEFAULT_MAX_BODY_BYTES = 16 * 1024 * 1024
const DEFAULT_REQUEST_TIMEOUT_MS = 5 * 60 * 1000
const WINDOWS_RENAME_RETRY_DELAYS_MS = [20, 30, 40, 50, 50] as const

export type IpcHandlerReturn<T> = T | ApiResult<T>

export interface InternalIpcHandlers {
  /** 运行时自检回调（返回 Node/Electron 版本与内置 SQLite 可用性摘要）。 */
  health?: () => Promise<RuntimeHealthInfo> | RuntimeHealthInfo
  /** 10 个 `deck_*` 工单工具统一转发执行回调。 */
  deckExec: (
    req: IpcDeckExecRequest,
  ) => Promise<IpcHandlerReturn<IpcDeckExecData>> | IpcHandlerReturn<IpcDeckExecData>
  /** 对话内联状态条计数与偏好读取回调。 */
  statusBarRead: (
    req: IpcStatusBarReadRequest,
  ) => Promise<IpcHandlerReturn<IpcStatusBarReadData>> | IpcHandlerReturn<IpcStatusBarReadData>
  /** 用户 UI 偏好读写回调。 */
  prefsMutate: (
    req: IpcPrefsMutateRequest,
  ) => Promise<IpcHandlerReturn<IpcPrefsMutateData>> | IpcHandlerReturn<IpcPrefsMutateData>
}

export interface IpcDiagnosticEvent {
  event: string
  level: 'info' | 'warn' | 'error'
  message: string
  detail?: Record<string, unknown>
}

export interface InternalIpcServerOptions {
  /** 插件持久化数据根目录（`${PLUGIN_DATA}`），发现文件写入 `${dataDir}/sidecar-ipc.json`。 */
  dataDir: string
  /** 插件版本号（默认 `2.0.0`）。 */
  pluginVersion?: string
  /** 4 条精确路径路由回调集合。 */
  handlers: InternalIpcHandlers
  /** 单次 JSON 请求体最大字节数（默认 16 MiB）。 */
  maxBodyBytes?: number
  /** 服务端单次请求超时（毫秒，默认 5 分钟对齐 TOOL_TIMEOUT_MS）。 */
  requestTimeoutMs?: number
  /** 可选结构化诊断事件回调（所有字段均保证不含令牌原文）。 */
  onDiagnostic?: (entry: IpcDiagnosticEvent) => void
  /** 可选 stderr 文本输出回调。 */
  stderrWrite?: (line: string) => void
}

export interface InternalIpcServer {
  readonly pid: number
  readonly instanceId: string
  readonly startedAt: number
  readonly host: '127.0.0.1'
  readonly port: number
  readonly token: string
  readonly pluginVersion: string
  readonly discoveryPath: string
  readonly discovery: DiscoveryFile
  close(): Promise<void>
}

/** 原子写出 Sidecar 内部 IPC 发现文件（遇 Windows 读锁按默认退避表短重试）。 */
export async function atomicWriteDiscoveryFile(
  discoveryPath: string,
  discovery: DiscoveryFile,
  opts?: AtomicWriteDiscoveryOptions,
): Promise<string> {
  return atomicWriteDiscoveryFileWithDelays(
    discoveryPath,
    discovery,
    WINDOWS_RENAME_RETRY_DELAYS_MS,
    opts,
  )
}

/**
 * 启动唯一 Sidecar 守护进程的独立内部 IPC HTTP 服务（固定绑定 `127.0.0.1:0`），
 * 监听就绪后立即原子写出发现文件 `${dataDir}/sidecar-ipc.json`。
 */
export async function startInternalIpcServer(
  options: InternalIpcServerOptions,
): Promise<InternalIpcServer> {
  const cleanDataDir = String(options.dataDir || '').trim()
  if (!cleanDataDir) {
    throw new Error('启动内部 IPC 服务失败：必须提供非空的 dataDir')
  }
  const discoveryPath = resolveDiscoveryFilePath(cleanDataDir)
  const pluginVersion =
    typeof options.pluginVersion === 'string' && options.pluginVersion.trim().length > 0
      ? options.pluginVersion.trim()
      : DEFAULT_PLUGIN_VERSION
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS

  const pid = process.pid
  const instanceId = crypto.randomUUID()
  const token = crypto.randomBytes(32).toString('hex')
  const startedAt = Date.now()

  const emitDiagnostic = (entry: IpcDiagnosticEvent): void => {
    try {
      options.onDiagnostic?.(entry)
    } catch {
      // 忽略外部诊断回调异常
    }
    if (options.stderrWrite) {
      try {
        options.stderrWrite(JSON.stringify({ ts: Date.now(), ...entry }) + '\n')
      } catch {
        // 忽略 stderr 输出异常
      }
    }
  }

  const respondWithHandler = async <T>(
    res: http.ServerResponse,
    fn: () => Promise<IpcHandlerReturn<T>> | IpcHandlerReturn<T>,
  ): Promise<void> => {
    const out = await fn()
    if (isApiResultEnvelope<T>(out)) {
      const status = out.ok ? 200 : mapErrorCodeToHttpStatus(out.error.code)
      sendIpcJson(res, status, out)
      return
    }
    sendIpcJson(res, 200, apiOk(out))
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase()
    let pathname = '/'
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    } catch {
      sendIpcJson(res, 400, apiErr('invalid_input', '非法请求路径'))
      return
    }

    if (!isAllowedLoopbackHostHeader(req.headers.host)) {
      emitDiagnostic({
        event: 'ipc_host_rejected',
        level: 'warn',
        message: '拒绝非本机回环 Host 头的内部 IPC 请求',
        detail: {
          method,
          path: pathname,
          host: typeof req.headers.host === 'string' ? req.headers.host : null,
        },
      })
      sendIpcJson(res, 403, apiErr('auth_required', '禁止来自非本机回环 Host 头的访问'))
      return
    }

    if (!verifyTimingSafeBearer(req.headers.authorization, token)) {
      emitDiagnostic({
        event: 'ipc_auth_rejected',
        level: 'warn',
        message: '拒绝缺少或无效 Bearer 令牌的内部 IPC 请求',
        detail: {
          method,
          path: pathname,
          hasAuthorizationHeader: typeof req.headers.authorization === 'string',
        },
      })
      sendIpcJson(res, 401, apiErr('auth_required', '缺少或无效的内部 IPC 访问令牌'))
      return
    }

    try {
      if (pathname === IPC_ROUTES.health.path) {
        if (method !== IPC_ROUTES.health.method) {
          res.setHeader('Allow', IPC_ROUTES.health.method)
          sendIpcJson(res, 405, apiErr('invalid_input', `路由 ${pathname} 仅支持 ${IPC_ROUTES.health.method}`))
          return
        }
        const runtime: RuntimeHealthInfo = options.handlers.health
          ? await options.handlers.health()
          : {
              nodeVersion: process.versions.node,
              electronVersion: process.versions.electron ?? null,
              sqliteAvailable: false,
            }
        const healthData: IpcHealthData = { pid, instanceId, startedAt, pluginVersion, runtime }
        sendIpcJson(res, 200, apiOk(healthData))
        return
      }

      if (pathname === IPC_ROUTES.deckExec.path) {
        if (method !== IPC_ROUTES.deckExec.method) {
          res.setHeader('Allow', IPC_ROUTES.deckExec.method)
          sendIpcJson(res, 405, apiErr('invalid_input', `路由 ${pathname} 仅支持 ${IPC_ROUTES.deckExec.method}`))
          return
        }
        const rawBody = await readOptionalJsonObject(req, maxBodyBytes, false)
        const parsedReq = validateDeckExecBody(rawBody)
        await respondWithHandler(res, () => options.handlers.deckExec(parsedReq))
        return
      }

      if (pathname === IPC_ROUTES.statusBarRead.path) {
        if (method !== IPC_ROUTES.statusBarRead.method) {
          res.setHeader('Allow', IPC_ROUTES.statusBarRead.method)
          sendIpcJson(res, 405, apiErr('invalid_input', `路由 ${pathname} 仅支持 ${IPC_ROUTES.statusBarRead.method}`))
          return
        }
        const rawBody = await readOptionalJsonObject(req, maxBodyBytes, true)
        const parsedReq = validateStatusBarBody(rawBody)
        await respondWithHandler(res, () => options.handlers.statusBarRead(parsedReq))
        return
      }

      if (pathname === IPC_ROUTES.prefsMutate.path) {
        if (method !== IPC_ROUTES.prefsMutate.method) {
          res.setHeader('Allow', IPC_ROUTES.prefsMutate.method)
          sendIpcJson(res, 405, apiErr('invalid_input', `路由 ${pathname} 仅支持 ${IPC_ROUTES.prefsMutate.method}`))
          return
        }
        const rawBody = await readOptionalJsonObject(req, maxBodyBytes, false)
        const parsedReq = validatePrefsMutateBody(rawBody)
        await respondWithHandler(res, () => options.handlers.prefsMutate(parsedReq))
        return
      }

      sendIpcJson(res, 404, apiErr('invalid_input', `未知的内部 IPC 路由：${pathname}`))
    } catch (err) {
      if (err instanceof RequestBodyError) {
        sendIpcJson(res, err.statusCode, apiErr('invalid_input', err.message))
        return
      }
      const diagMessage = sanitizeDiagnosticErrorLine(err, token)
      const clientMessage = humanizeErrorMessage(err, '内部 IPC 处理失败，请稍后重试', token)
      emitDiagnostic({
        event: 'ipc_route_error',
        level: 'error',
        message: '内部 IPC 路由处理发生未捕获异常',
        detail: { method, path: pathname, error: diagMessage },
      })
      sendIpcJson(res, 500, apiErr('internal', clientMessage))
    }
  })

  server.requestTimeout = requestTimeoutMs

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(0, '127.0.0.1')
  })

  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    await new Promise<void>((r) => server.close(() => r()))
    throw new Error('内部 IPC 服务未能获取到有效的 TCP 监听端口')
  }

  const discovery: DiscoveryFile = {
    schemaVersion: DISCOVERY_SCHEMA_VERSION,
    pid,
    instanceId,
    startedAt,
    host: '127.0.0.1',
    port: addr.port,
    token,
    pluginVersion,
  }

  let tmpPath = ''
  try {
    tmpPath = await atomicWriteDiscoveryFile(discoveryPath, discovery)
  } catch (err) {
    server.closeIdleConnections?.()
    await new Promise<void>((r) => server.close(() => r()))
    throw err
  }

  emitDiagnostic({
    event: 'ipc_server_started',
    level: 'info',
    message: 'Sidecar 内部 IPC 通道已就绪并写出原子发现文件',
    detail: { pid, instanceId, host: '127.0.0.1', port: addr.port, discoveryPath },
  })

  let closePromise: Promise<void> | null = null
  const close = (): Promise<void> => {
    if (closePromise) return closePromise
    closePromise = (async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeIdleConnections?.()
        server.closeAllConnections?.()
      })

      if (tmpPath) {
        await fsp.unlink(tmpPath).catch(() => {})
      }

      try {
        const raw = await fsp.readFile(discoveryPath, 'utf8')
        const parsed = JSON.parse(raw) as unknown
        if (
          parsed
          && typeof parsed === 'object'
          && !Array.isArray(parsed)
          && (parsed as Record<string, unknown>).instanceId === instanceId
        ) {
          await fsp.unlink(discoveryPath)
          emitDiagnostic({
            event: 'ipc_discovery_unlinked',
            level: 'info',
            message: '内部 IPC 服务优雅退出并清理所属发现文件',
            detail: { pid, instanceId },
          })
        } else {
          emitDiagnostic({
            event: 'ipc_discovery_preserved',
            level: 'info',
            message: '发现文件已归属新实例，跳过 unlink 防止误删',
            detail: { pid, instanceId },
          })
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code
        if (code !== 'ENOENT') {
          emitDiagnostic({
            event: 'ipc_discovery_cleanup_skipped',
            level: 'warn',
            message: '优雅退出读取或清理发现文件失败，已跳过删除',
            detail: { pid, instanceId, code: code ?? 'unknown' },
          })
        }
      }
    })()
    return closePromise
  }

  return {
    pid,
    instanceId,
    startedAt,
    host: '127.0.0.1',
    port: addr.port,
    token,
    pluginVersion,
    discoveryPath,
    discovery,
    close,
  }
}
