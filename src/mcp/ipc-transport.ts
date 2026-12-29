/**
 * src/mcp/ipc-transport.ts —— 无状态薄 MCP 代理的本机回环 HTTP 传输与脱敏辅助
 *
 * 严格遵守单核架构铁律（mcp-no-domain-import）：
 *   本文件只引用 Node 内置模块与 `src/shared/api-contract`，绝不引入后端领域实现。
 *   独立拆分后可确保 `ipc-client.ts` 与 `ipc-transport.ts` 各自保持在 350 有效行以内。
 */

import * as http from 'node:http'
import * as path from 'node:path'

import {
  isApiErrorCode,
  type ApiResult,
  type DiscoveryFile,
  type SidecarUnreachablePayload,
} from '../shared/api-contract/index.js'

/** 内部 IPC 响应载荷畸形或协议异常错误。 */
export class SidecarIpcProtocolError extends Error {
  readonly statusCode?: number

  constructor(message: string, statusCode?: number, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined)
    this.name = 'SidecarIpcProtocolError'
    this.statusCode = statusCode
  }
}

export interface HttpTransportError {
  readonly connected: boolean
  readonly timedOut: boolean
  readonly code?: string
  readonly message: string
  readonly cause: unknown
}

/**
 * 将错误原因文本收口为单行脱敏摘要：
 *   1. 遮蔽 `Bearer <token>` 与常见口令键值，严禁可重放凭证泄露到工具回执或 stderr；
 *   2. 折叠换行与控制字符并截断长度，避免将裸调用栈直接回传给模型或终端用户。
 */
export function sanitizeDiagnosticText(input: unknown, maxLen = 240): string {
  const raw =
    input instanceof Error
      ? input.message || input.name
      : typeof input === 'string'
        ? input
        : String(input ?? '')
  const redacted = raw
    .replace(/\r?\n\s+at\s+[^\r\n]+/g, '')
    .replace(/\bBearer\s+[^\s"'`,;)}\]]+/gi, 'Bearer ***')
    .replace(
      /\b(authorization|token|password|passwd|secret|api[-_]?key)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\s,;&}\]]+)/gi,
      '$1$2***',
    )
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (!redacted) return '未知传输异常'
  return redacted.length > maxLen ? `${redacted.slice(0, maxLen)}…` : redacted
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

export function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ESRCH') return false
    // EPERM 说明目标进程存在但当前用户无信号权限，按存活继续交由健康检查核验。
    if (code === 'EPERM') return true
    return false
  }
}

export function isPreConnectErrorCode(code: string | undefined): boolean {
  return (
    code === 'ECONNREFUSED' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    code === 'EADDRNOTAVAIL' ||
    code === 'ENOENT'
  )
}

export function makeTransportError(
  connected: boolean,
  timedOut: boolean,
  err: unknown,
): HttpTransportError {
  const e = err as { code?: unknown; message?: unknown } | undefined
  const code = typeof e?.code === 'string' ? e.code : undefined
  const rawMessage =
    typeof e?.message === 'string' && e.message.length > 0 ? e.message : String(err)
  return {
    connected,
    timedOut,
    code,
    message: sanitizeDiagnosticText(rawMessage),
    cause: err,
  }
}

export function isHttpTransportError(value: unknown): value is HttpTransportError {
  return (
    value !== null &&
    typeof value === 'object' &&
    'connected' in value &&
    'timedOut' in value &&
    'cause' in value
  )
}

export function isValidApiResult(value: unknown): value is ApiResult<unknown> {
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

export async function sendLoopbackJsonRequest(opts: {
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
        // 每次请求使用独立短连接，避免连接池复用将已半关的空闲 socket 误触发 ECONNRESET。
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
    throw makeTransportError(
      true,
      false,
      new SidecarIpcProtocolError('Sidecar 返回了非 JSON 响应', raw.statusCode, err),
    )
  }

  if (!isValidApiResult(parsed)) {
    throw makeTransportError(
      true,
      false,
      new SidecarIpcProtocolError(
        `Sidecar 返回了不符合 ApiResult 契约的响应（HTTP ${raw.statusCode}）`,
        raw.statusCode,
      ),
    )
  }

  return { statusCode: raw.statusCode, payload: parsed }
}

/** 构造 Sidecar 不可达结构化负载，明确告知调用方本次请求尚未发出、不存在重复写入风险。 */
export function buildSidecarUnreachablePayload(
  discoveryPath: string,
  dataDir: string,
  waitMs = 4000,
): SidecarUnreachablePayload {
  const resolvedDir = dataDir || path.dirname(discoveryPath)
  const logDirHint = path.join(resolvedDir, 'cache', 'logs')
  const windowLabel = waitMs === 4000 ? '4 秒' : `${waitMs}ms`
  return {
    status: 'unavailable',
    reason: 'sidecar-unreachable',
    message: `在 ${windowLabel}建连退避窗口内未能连接到唯一 Sidecar 核心进程，本次请求尚未发往 Sidecar，请先检查插件与 Sidecar 运行状态。`,
    hints: [
      '请在 Antigravity Customizations 中确认 MattSkillsDeck 插件已启用且右侧辅助面板处于激活状态',
      `请确认发现文件是否存在且有效：${discoveryPath}`,
      `请检查 Sidecar 宿主诊断日志目录：${logDirHint}`,
    ],
  }
}
