/**
 * src/mcp/ipc-client.ts —— 无状态薄 MCP 代理的 Sidecar 内部 IPC 容灾客户端
 *
 * 严格遵守单核架构铁律（mcp-no-domain-import）：
 *   本文件只引用 Node 内置模块与 `src/shared/api-contract`、`src/shared/plugin-data-dir`，
 *   绝不引用 `src/server/`、`src/host/` 或任何后端领域实现，且永不尝试启动进程内宿主。
 *
 * 核心容灾与防重语义（ADR 20261209 §2.1、§2.2）：
 *   1. 发现与两步防 PID 复用校验：`sidecar-ipc.json` 校验 → `process.kill(pid, 0)` 快速剪枝 →
 *      `GET /ipc/v1/health` 核验 `pid` 与 `instanceId` 与发现文件完全一致。
 *   2. 4 秒指数退避窗口：默认 `[150, 300, 600, 1200, 1750]` ms（上限 4000ms），每次重读
 *      发现文件以覆盖 Sidecar 冷启动与崩溃换端口重启竞争。
 *   3. 写操作防重复铁律：`isWriteDeckTool(req.tool)` 为真的写类工具仅在建连与健康校验完成之前
 *      允许退避重试；一旦请求已发往 Sidecar 后遭遇连接中断或响应超时，严禁自动重发，直接抛出
 *      `SidecarWriteDisconnectedError` 提示先查询确认落盘状态。
 */

import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'

import {
  isApiErrorCode,
  isDiscoveryFile,
  isWriteDeckTool,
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
  type SidecarUnreachablePayload,
} from '../shared/api-contract/index.js'
import {
  resolveDiscoveryFilePath,
  resolvePluginDataDir,
  type EnvLookup,
} from '../shared/plugin-data-dir.js'

/** 默认建连指数退避间隔序列（毫秒），累计刚好 4000ms。 */
export const DEFAULT_IPC_BACKOFF_SCHEDULE_MS: readonly number[] = Object.freeze([
  150,
  300,
  600,
  1200,
  1750,
])

/** 默认建连等待总时间上限（毫秒）。 */
export const DEFAULT_MAX_CONNECT_WAIT_MS = 4000

/** 默认单次业务请求超时上限（5 分钟，对齐中央时间参数 TOOL_TIMEOUT_MS）。 */
export const DEFAULT_IPC_REQUEST_TIMEOUT_MS = 5 * 60 * 1000

/** 默认单次 `/ipc/v1/health` 探测超时（毫秒）。 */
export const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 800

/**
 * 写操作在请求已发往 Sidecar 后遭遇连接中断或超时时抛出的专用错误。
 * 调用方看到此错误绝不可自动重发写请求，必须提示人类或代理先查询确认落盘状态。
 */
export class SidecarWriteDisconnectedError extends Error {
  readonly code = 'write_disconnected_after_send' as const
  readonly tool: string
  readonly reason: string

  constructor(tool: string, reason: string, cause?: unknown) {
    super(
      `写操作 ${tool} 请求发出后与 Sidecar 断开，请先查询确认落盘状态（${reason}；严禁自动重发以防重复建票或写脏数据）。`,
      cause !== undefined ? { cause } : undefined,
    )
    this.name = 'SidecarWriteDisconnectedError'
    this.tool = tool
    this.reason = reason
  }
}

/** 内部 IPC 响应载荷畸形或协议异常错误。 */
export class SidecarIpcProtocolError extends Error {
  readonly statusCode?: number

  constructor(message: string, statusCode?: number, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined)
    this.name = 'SidecarIpcProtocolError'
    this.statusCode = statusCode
  }
}

export interface IpcClientDiagnosticEvent {
  event: string
  message: string
  detail?: Record<string, unknown>
}

export interface ThinMcpIpcClientOptions {
  /** 显式指定插件数据根目录（`${PLUGIN_DATA}`）。 */
  dataDir?: string
  /** 显式指定发现文件绝对路径（隔离测试使用）。 */
  discoveryFilePath?: string
  /** 环境变量查表（用于四级优先级推导 dataDir）。 */
  env?: EnvLookup | null
  /** 用户主目录覆盖（用于四级优先级推导 dataDir）。 */
  homeDir?: string | null
  /** 建连退避延迟序列（毫秒），默认 `[150, 300, 600, 1200, 1750]`。 */
  backoffScheduleMs?: readonly number[]
  /** 建连等待总上限（毫秒），默认 `4000`。 */
  maxConnectWaitMs?: number
  /** 单次业务调用超时（毫秒），默认 `5 * 60 * 1000`。 */
  requestTimeoutMs?: number
  /** 单次健康探测超时（毫秒），默认 `800`。 */
  healthTimeoutMs?: number
  /** 可选进程存活探测覆盖（默认使用 `process.kill(pid, 0)`）。 */
  isProcessAlive?: (pid: number) => boolean
  /** 可选诊断回调（绝不包含任何令牌原文）。 */
  onDiagnostic?: (entry: IpcClientDiagnosticEvent) => void
}

export type ThinMcpResult<T> = ApiResult<T> | SidecarUnreachablePayload

export interface ThinMcpIpcClient {
  readonly discoveryPath: string
  checkHealth(): Promise<ThinMcpResult<IpcHealthData>>
  execDeckTool(req: IpcDeckExecRequest): Promise<ThinMcpResult<IpcDeckExecData>>
  readStatusBar(req?: IpcStatusBarReadRequest): Promise<ThinMcpResult<IpcStatusBarReadData>>
  mutatePrefs(req: IpcPrefsMutateRequest): Promise<ThinMcpResult<IpcPrefsMutateData>>
}

/** 判断返回值是否为 Sidecar 不可达结构化负载。 */
export function isSidecarUnreachablePayload(value: unknown): value is SidecarUnreachablePayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return rec.status === 'unavailable' && rec.reason === 'sidecar-unreachable'
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ESRCH') return false
    // EPERM 说明目标进程存在但当前用户无信号权限，按存活继续交由健康检查核验
    if (code === 'EPERM') return true
    return false
  }
}

function isPreConnectErrorCode(code: string | undefined): boolean {
  return (
    code === 'ECONNREFUSED' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    code === 'EADDRNOTAVAIL' ||
    code === 'ENOENT'
  )
}

interface HttpTransportError {
  readonly connected: boolean
  readonly timedOut: boolean
  readonly code?: string
  readonly message: string
  readonly cause: unknown
}

function makeTransportError(
  connected: boolean,
  timedOut: boolean,
  err: unknown,
): HttpTransportError {
  const e = err as { code?: unknown; message?: unknown } | undefined
  const code = typeof e?.code === 'string' ? e.code : undefined
  const message =
    typeof e?.message === 'string' && e.message.length > 0
      ? e.message
      : String(err)
  return {
    connected,
    timedOut,
    code,
    message,
    cause: err,
  }
}

function isHttpTransportError(value: unknown): value is HttpTransportError {
  return (
    value !== null &&
    typeof value === 'object' &&
    'connected' in value &&
    'timedOut' in value &&
    'cause' in value
  )
}

function isValidApiResult(value: unknown): value is ApiResult<unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  if (rec.ok === true) return 'data' in rec
  if (rec.ok === false) {
    const err = rec.error as Record<string, unknown> | undefined
    return (
      Boolean(err) &&
      typeof err === 'object' &&
      isApiErrorCode(err.code) &&
      typeof err.message === 'string'
    )
  }
  return false
}

async function sendLoopbackJsonRequest(opts: {
  discovery: DiscoveryFile
  method: 'GET' | 'POST'
  routePath: string
  body?: unknown
  timeoutMs: number
}): Promise<{ statusCode: number; payload: ApiResult<unknown> }> {
  const payloadText = opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  const payloadBuf = payloadText !== undefined ? Buffer.from(payloadText, 'utf8') : undefined

  const headers: Record<string, string | number> = {
    Authorization: `Bearer ${opts.discovery.token}`,
    Accept: 'application/json',
    Connection: 'close',
  }
  if (payloadBuf !== undefined) {
    headers['Content-Type'] = 'application/json; charset=utf-8'
    headers['Content-Length'] = payloadBuf.length
  }

  const raw = await new Promise<{ statusCode: number; text: string }>((resolve, reject) => {
    let connected = false
    let timedOut = false
    let settled = false

    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      reject(makeTransportError(connected, timedOut, err))
    }

    const req = http.request(
      {
        host: opts.discovery.host,
        port: opts.discovery.port,
        path: opts.routePath,
        method: opts.method,
        headers,
        // 每次请求使用独立短连接，避免连接池复用将已半关的空闲 socket 误触发 ECONNRESET
        agent: false,
      },
      (res) => {
        connected = true
        const chunks: Buffer[] = []
        let ended = false

        res.on('data', (chunk: Buffer | string) => {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)
        })
        res.on('aborted', () => {
          fail(new Error('HTTP 响应流被服务端中止 (aborted)'))
        })
        res.on('error', (err) => {
          fail(err)
        })
        res.on('end', () => {
          ended = true
          if (!res.complete) {
            fail(new Error('HTTP 响应在完整接收前被截断 (premature close)'))
            return
          }
          if (settled) return
          settled = true
          resolve({
            statusCode: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          })
        })
        res.on('close', () => {
          if (!ended && !settled) {
            fail(new Error('HTTP 响应连接在结束前关闭 (premature close)'))
          }
        })
      },
    )

    req.on('socket', (socket) => {
      if (!socket.connecting) {
        connected = true
      } else {
        socket.once('connect', () => {
          connected = true
        })
      }
    })

    req.setTimeout(opts.timeoutMs, () => {
      timedOut = true
      req.destroy(new Error(`内部 IPC 请求超时（${opts.timeoutMs}ms）`))
    })

    req.on('error', (err) => {
      fail(err)
    })

    if (payloadBuf !== undefined) {
      req.end(payloadBuf)
    } else {
      req.end()
    }
  })

  let parsed: unknown
  try {
    parsed = JSON.parse(raw.text)
  } catch (err) {
    throw makeTransportError(true, false, new SidecarIpcProtocolError('Sidecar 返回了非 JSON 响应', raw.statusCode, err))
  }

  if (!isValidApiResult(parsed)) {
    throw makeTransportError(
      true,
      false,
      new SidecarIpcProtocolError(`Sidecar 返回了不符合 ApiResult 契约的响应（HTTP ${raw.statusCode}）`, raw.statusCode),
    )
  }

  return { statusCode: raw.statusCode, payload: parsed }
}

function buildSidecarUnreachablePayload(
  discoveryPath: string,
  dataDir: string,
): SidecarUnreachablePayload {
  const resolvedDir = dataDir || path.dirname(discoveryPath)
  const logDirHint = path.join(resolvedDir, 'cache', 'logs')
  return {
    status: 'unavailable',
    reason: 'sidecar-unreachable',
    message: '在 4 秒建连退避窗口内未能连接到唯一 Sidecar 核心进程，请先检查插件与 Sidecar 运行状态。',
    hints: [
      '请在 Antigravity Customizations 中确认 MattSkillsDeck 插件已启用且右侧辅助面板处于激活状态',
      `请确认发现文件是否存在且有效：${discoveryPath}`,
      `请检查 Sidecar 宿主诊断日志目录：${logDirHint}`,
    ],
  }
}

/**
 * 创建无状态薄 MCP 代理的 Sidecar 内部 IPC 容灾客户端。
 */
export function createThinMcpIpcClient(options: ThinMcpIpcClientOptions = {}): ThinMcpIpcClient {
  const explicitDiscovery = options.discoveryFilePath?.trim() || ''
  const resolvedDataDir =
    options.dataDir?.trim() ||
    (explicitDiscovery ? path.dirname(explicitDiscovery) : '') ||
    resolvePluginDataDir({
      env: options.env ?? process.env,
      homeDir: options.homeDir ?? os.homedir(),
    })

  const discoveryPath = explicitDiscovery || resolveDiscoveryFilePath(resolvedDataDir)
  if (!discoveryPath) {
    throw new Error('创建薄 MCP IPC 客户端失败：无法解析发现文件路径（请提供 dataDir 或 discoveryFilePath）')
  }

  const backoffSchedule = options.backoffScheduleMs ?? DEFAULT_IPC_BACKOFF_SCHEDULE_MS
  const maxConnectWaitMs = Math.max(0, options.maxConnectWaitMs ?? DEFAULT_MAX_CONNECT_WAIT_MS)
  const requestTimeoutMs = Math.max(1, options.requestTimeoutMs ?? DEFAULT_IPC_REQUEST_TIMEOUT_MS)
  const healthTimeoutMs = Math.max(1, options.healthTimeoutMs ?? DEFAULT_HEALTH_CHECK_TIMEOUT_MS)
  const isProcessAlive = options.isProcessAlive ?? defaultIsProcessAlive

  const emitDiagnostic = (entry: IpcClientDiagnosticEvent): void => {
    try {
      options.onDiagnostic?.(entry)
    } catch {
      // 忽略诊断回调异常
    }
  }

  const readAndValidateDiscovery = async (): Promise<DiscoveryFile | null> => {
    let raw: string
    try {
      raw = await fsp.readFile(discoveryPath, 'utf8')
    } catch {
      return null
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return null
    }
    if (!isDiscoveryFile(parsed)) {
      return null
    }
    return parsed
  }

  const verifyHealth = async (
    disc: DiscoveryFile,
    timeoutCapMs: number,
  ): Promise<ApiResult<IpcHealthData> | null> => {
    if (!isProcessAlive(disc.pid)) {
      emitDiagnostic({
        event: 'ipc_discovery_stale_pid',
        message: '发现文件对应的进程已不存在（ESRCH），判定陈旧并等待重试',
        detail: { pid: disc.pid, instanceId: disc.instanceId },
      })
      return null
    }

    try {
      const res = await sendLoopbackJsonRequest({
        discovery: disc,
        method: IPC_ROUTES.health.method,
        routePath: IPC_ROUTES.health.path,
        timeoutMs: Math.max(50, Math.min(healthTimeoutMs, timeoutCapMs)),
      })
      if (res.statusCode !== 200 || !res.payload.ok) {
        return null
      }
      const health = res.payload.data as IpcHealthData | undefined
      if (!health || health.pid !== disc.pid || health.instanceId !== disc.instanceId) {
        emitDiagnostic({
          event: 'ipc_health_identity_mismatch',
          message: '健康检查返回的 pid/instanceId 与发现文件不一致，判定陈旧或 PID 复用',
          detail: {
            expectedPid: disc.pid,
            expectedInstanceId: disc.instanceId,
            actualPid: health?.pid ?? null,
            actualInstanceId: health?.instanceId ?? null,
          },
        })
        return null
      }
      return res.payload as ApiResult<IpcHealthData>
    } catch {
      return null
    }
  }

  const runWithConnectBackoff = async <T>(params: {
    routePath: string
    body?: unknown
    allowPostSendRetry: boolean
    toolLabel: string
    healthOnly?: boolean
  }): Promise<ThinMcpResult<T>> => {
    const startMs = Date.now()
    let backoffIndex = 0

    const waitNextBackoff = async (): Promise<boolean> => {
      const elapsed = Date.now() - startMs
      if (backoffIndex >= backoffSchedule.length || elapsed >= maxConnectWaitMs) {
        return false
      }
      const rawDelay = Math.max(0, backoffSchedule[backoffIndex++] ?? 0)
      const remaining = Math.max(0, maxConnectWaitMs - elapsed)
      const delay = Math.min(rawDelay, remaining)
      if (delay > 0) {
        await sleep(delay)
      }
      return true
    }

    while (true) {
      const elapsed = Date.now() - startMs
      const remainingBudget = maxConnectWaitMs > 0 ? Math.max(50, maxConnectWaitMs - elapsed + 50) : healthTimeoutMs

      // 1. 每次重读发现文件 + 2. PID 快速剪枝 + 3. /ipc/v1/health 身份核验
      const disc = await readAndValidateDiscovery()
      if (!disc) {
        if (!(await waitNextBackoff())) {
          return buildSidecarUnreachablePayload(discoveryPath, resolvedDataDir)
        }
        continue
      }

      const healthRes = await verifyHealth(disc, remainingBudget)
      if (!healthRes) {
        if (!(await waitNextBackoff())) {
          return buildSidecarUnreachablePayload(discoveryPath, resolvedDataDir)
        }
        continue
      }

      if (params.healthOnly) {
        return healthRes as unknown as ThinMcpResult<T>
      }

      // 4. 正式发出业务 POST 请求
      try {
        const res = await sendLoopbackJsonRequest({
          discovery: disc,
          method: 'POST',
          routePath: params.routePath,
          body: params.body,
          timeoutMs: requestTimeoutMs,
        })

        // 若健康检查后极短窗口内恰好撞上旧实例退出/新实例鉴权不匹配（401/403），仅对只读调用重走发现重试
        if ((res.statusCode === 401 || res.statusCode === 403) && params.allowPostSendRetry) {
          if (await waitNextBackoff()) {
            continue
          }
          return buildSidecarUnreachablePayload(discoveryPath, resolvedDataDir)
        }

        return res.payload as ApiResult<T>
      } catch (err) {
        if (isHttpTransportError(err)) {
          // TCP 建连尚未建立即被拒（ECONNREFUSED 等）：零字节发出，允许进入退避重连
          if (!err.connected && isPreConnectErrorCode(err.code)) {
            if (await waitNextBackoff()) {
              continue
            }
            return buildSidecarUnreachablePayload(discoveryPath, resolvedDataDir)
          }

          // 请求已发往 Sidecar 后断连或超时：写操作严禁自动重发！
          if (!params.allowPostSendRetry) {
            throw new SidecarWriteDisconnectedError(
              params.toolLabel,
              err.timedOut ? `请求超时（${requestTimeoutMs}ms）` : err.message,
              err.cause,
            )
          }

          // 只读调用允许在剩余退避窗口内自动换端口重连
          if (await waitNextBackoff()) {
            continue
          }
          return buildSidecarUnreachablePayload(discoveryPath, resolvedDataDir)
        }

        if (!params.allowPostSendRetry) {
          const msg = err instanceof Error ? err.message : String(err)
          throw new SidecarWriteDisconnectedError(params.toolLabel, msg, err)
        }
        if (await waitNextBackoff()) {
          continue
        }
        return buildSidecarUnreachablePayload(discoveryPath, resolvedDataDir)
      }
    }
  }

  return {
    discoveryPath,

    checkHealth(): Promise<ThinMcpResult<IpcHealthData>> {
      return runWithConnectBackoff<IpcHealthData>({
        routePath: IPC_ROUTES.health.path,
        allowPostSendRetry: true,
        toolLabel: 'health',
        healthOnly: true,
      })
    },

    execDeckTool(req: IpcDeckExecRequest): Promise<ThinMcpResult<IpcDeckExecData>> {
      const isWrite = isWriteDeckTool(req.tool)
      return runWithConnectBackoff<IpcDeckExecData>({
        routePath: IPC_ROUTES.deckExec.path,
        body: req,
        allowPostSendRetry: !isWrite,
        toolLabel: req.tool,
      })
    },

    readStatusBar(req: IpcStatusBarReadRequest = {}): Promise<ThinMcpResult<IpcStatusBarReadData>> {
      return runWithConnectBackoff<IpcStatusBarReadData>({
        routePath: IPC_ROUTES.statusBarRead.path,
        body: req,
        allowPostSendRetry: true,
        toolLabel: 'statusBar.read',
      })
    },

    mutatePrefs(req: IpcPrefsMutateRequest): Promise<ThinMcpResult<IpcPrefsMutateData>> {
      return runWithConnectBackoff<IpcPrefsMutateData>({
        routePath: IPC_ROUTES.prefsMutate.path,
        body: req,
        allowPostSendRetry: req.action === 'get',
        toolLabel: `prefs.${req.action}`,
      })
    },
  }
}
