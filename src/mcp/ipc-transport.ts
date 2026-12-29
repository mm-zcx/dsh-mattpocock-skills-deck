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
 * 单次内部 IPC 响应体的最大允许字节数（32 MiB），防止异常响应无限占用薄代理堆内存。
 */
const MAX_IPC_RESPONSE_BYTES = 32 * 1024 * 1024

/**
 * 将错误原因文本收口为单行脱敏摘要：
 *   1. 遮蔽 `Bearer/Basic <token>`、URL 基础认证、常见平台令牌前缀、64 位十六进制 IPC 令牌与常见口令键值；
 *   2. 剥离 ASCII 控制字符、折叠换行并移除多行与内联调用栈，避免敏感信息回传给模型或终端用户。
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
    .replace(/\s+at\s+(?:async\s+)?[\w.$<>[\]]+\s*\([^)]*:\d+:\d+\)/g, '')
    .replace(/(https?:\/\/[^/\s:@]+:)[^/\s@]+(@)/gi, '$1***$2')
    .replace(/\b(Bearer|Basic)\s+[^\s"'`,;)}\]]+/gi, '$1 ***')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[baprs]|sk)[-_][A-Za-z0-9_-]{8,}/gi, '***')
    .replace(
      /\b(authorization|proxy-authorization|x-antigravity-csrf-token|x-sidecar-token|cookie|set-cookie|access[-_]?token|refresh[-_]?token|csrf[-_]?token|auth[-_]?token|private[-_]?key|client[-_]?secret|token|password|passwd|secret|credential|api[-_]?key)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\s,;&}\]]+)/gi,
      '$1$2***',
    )
    .replace(/\b[0-9a-f]{64}\b/gi, '***')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/g, '')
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
  let payloadText: string | undefined
  if (opts.body !== undefined) {
    try {
      payloadText = JSON.stringify(opts.body)
    } catch (err) {
      throw makeTransportError(
        false,
        false,
        new SidecarIpcProtocolError('请求参数无法序列化为 JSON', undefined, err),
      )
    }
  }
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
        let totalBytes = 0
        let ended = false

        res.on('data', (chunk: Buffer | string) => {
          const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
          totalBytes += buf.length
          if (totalBytes > MAX_IPC_RESPONSE_BYTES) {
            fail(new SidecarIpcProtocolError('Sidecar 响应体超过安全上限（32 MiB）', res.statusCode))
            req.destroy()
            return
          }
          chunks.push(buf)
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

const SAFE_CONTROL_RE = /[\x00-\x1f\x7f]/
const FORBIDDEN_PREF_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_CWD_ARG_LEN = 4096
const MAX_PREF_KEY_LEN = 128
const MAX_PREF_VALUE_LEN = 16 * 1024

/** 校验可选 cwd 参数：缺省/null/空串允许自动解析，非法类型、控制字符或未归一 .. 必须直接拒绝。 */
export function parseOptionalCwdArg(
  raw: unknown,
): { ok: true; cwd?: string } | { ok: false; message: string } {
  if (raw === undefined || raw === null) return { ok: true }
  if (typeof raw !== 'string') return { ok: false, message: '参数 cwd 必须是字符串路径' }
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true }
  if (trimmed.length > MAX_CWD_ARG_LEN || SAFE_CONTROL_RE.test(trimmed)) {
    return { ok: false, message: '参数 cwd 含非法控制字符或长度超出上限' }
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) {
    return { ok: false, message: '参数 cwd 不允许包含未归一的路径穿越片段（..）' }
  }
  return { ok: true, cwd: trimmed }
}

/** 校验状态栏可选提示文本：去控制字符、脱敏凭据并限制长度。 */
export function sanitizeStatusNote(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  return trimmed ? sanitizeDiagnosticText(trimmed, 200) : ''
}

/** 校验并收口 deck_status_prefs 入参，拦截原型链污染键、控制字符与超长值。 */
export function parsePrefsMutateArgs(
  rawArgs: Record<string, unknown>,
): { ok: true; req: { action: 'get' } | { action: 'set'; key: string; value: string } | { action: 'remove'; key: string } } | { ok: false; message: string } {
  const action = rawArgs.action
  if (action === 'get') return { ok: true, req: { action: 'get' } }
  if (action !== 'set' && action !== 'remove') {
    return { ok: false, message: 'deck_status_prefs 参数无效：action 必须是 get、set 或 remove' }
  }
  if (typeof rawArgs.key !== 'string') {
    return { ok: false, message: 'deck_status_prefs 参数无效：key 必须是非空字符串' }
  }
  const key = rawArgs.key.trim()
  if (!key || key.length > MAX_PREF_KEY_LEN || SAFE_CONTROL_RE.test(key) || FORBIDDEN_PREF_KEYS.has(key)) {
    return { ok: false, message: 'deck_status_prefs 参数无效：key 非法、含控制字符或超过长度上限' }
  }
  if (action === 'remove') return { ok: true, req: { action: 'remove', key } }
  const val = rawArgs.value
  if (val !== undefined && val !== null && typeof val !== 'string' && typeof val !== 'number' && typeof val !== 'boolean') {
    return { ok: false, message: 'deck_status_prefs 参数无效：value 仅支持字符串、数字或布尔值' }
  }
  const value = val === undefined || val === null ? '' : String(val)
  if (value.length > MAX_PREF_VALUE_LEN || value.includes('\0')) {
    return { ok: false, message: 'deck_status_prefs 参数无效：value 含空字节或超过长度上限' }
  }
  return { ok: true, req: { action: 'set', key, value } }
}

/** 对上游 Sidecar 返回的错误消息做二次脱敏收口，保留正常中文语义同时杜绝凭证与堆栈透出。 */
export function sanitizeUpstreamError(err: { code: string; message: string; [k: string]: unknown }): {
  code: string
  message: string
  [k: string]: unknown
} {
  return { ...err, message: sanitizeDiagnosticText(err.message, 400) }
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
