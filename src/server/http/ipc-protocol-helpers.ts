// src/server/http/ipc-protocol-helpers.ts —— 内部 IPC 协议鉴权、请求体解析校验与原子发现文件写入辅助。

import * as crypto from 'node:crypto'
import * as fsp from 'node:fs/promises'
import type * as http from 'node:http'
import * as path from 'node:path'

import {
  type ApiErrorCode,
  type ApiResult,
  type DiscoveryFile,
  type IpcDeckExecRequest,
  type IpcPrefsMutateRequest,
  type IpcStatusBarReadRequest,
} from '../../shared/api-contract/index.js'

const WINDOWS_RENAME_RETRY_DELAYS_MS = [20, 30, 40, 50, 50] as const
const LOOPBACK_HOST_HEADER_RE = /^(127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/i

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/**
 * 校验 HTTP `Host` 头是否严格属于本机回环地址（`127.0.0.1[:port]` 或 `localhost[:port]`），
 * 防止外部网页通过 DNS Rebinding 攻击访问本地 Sidecar IPC 端口。
 */
export function isAllowedLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (typeof hostHeader !== 'string') return false
  const trimmed = hostHeader.trim()
  const match = LOOPBACK_HOST_HEADER_RE.exec(trimmed)
  if (!match) return false
  if (match[2] !== undefined) {
    const port = Number(match[2])
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false
  }
  return true
}

/**
 * 使用恒定时间比对校验 `Authorization: Bearer <token>` 请求头；
 * 长度不同在进入 `crypto.timingSafeEqual` 前先判拒，防止抛出异常或泄露长度时序。
 */
export function verifyTimingSafeBearer(authHeader: string | undefined, expectedToken: string): boolean {
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return false
  const presented = authHeader.slice('Bearer '.length)
  if (presented.length === 0) return false
  const gotBuf = Buffer.from(presented, 'utf8')
  const expectedBuf = Buffer.from(expectedToken, 'utf8')
  if (gotBuf.length !== expectedBuf.length) return false
  return crypto.timingSafeEqual(gotBuf, expectedBuf)
}

export function mapErrorCodeToHttpStatus(code: ApiErrorCode): number {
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

export function isApiResultEnvelope<T>(value: unknown): value is ApiResult<T> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  if (rec.ok === true) return 'data' in rec
  if (rec.ok === false) return 'error' in rec
  return false
}

export function sendIpcJson(res: http.ServerResponse, statusCode: number, payload: ApiResult<unknown>): void {
  if (res.writableEnded) return
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

export class RequestBodyError extends Error {
  readonly statusCode: number
  constructor(statusCode: number, message: string) {
    super(message)
    this.statusCode = statusCode
  }
}

export async function readOptionalJsonObject(
  req: http.IncomingMessage,
  maxBodyBytes: number,
  allowEmpty: boolean,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let totalBytes = 0

  await new Promise<void>((resolve, reject) => {
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      totalBytes += buf.length
      if (totalBytes > maxBodyBytes) {
        req.destroy()
        reject(new RequestBodyError(413, `请求体超过大小上限（${maxBodyBytes} 字节）`))
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => resolve())
    req.on('error', (err) => reject(err))
  })

  if (totalBytes === 0) {
    if (allowEmpty) return {}
    throw new RequestBodyError(400, '请求体不能为空，期望 JSON 对象')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestBodyError(400, '请求体不是合法的 JSON 格式')
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RequestBodyError(400, '请求体必须是 JSON 对象')
  }
  return parsed as Record<string, unknown>
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function validateDeckExecBody(raw: Record<string, unknown>): IpcDeckExecRequest {
  if (typeof raw.tool !== 'string' || raw.tool.trim().length === 0) {
    throw new RequestBodyError(400, 'deck.exec 请求必须提供非空字符串 tool')
  }
  if (raw.args !== undefined && !isPlainRecord(raw.args)) {
    throw new RequestBodyError(400, 'deck.exec 的 args 字段若提供必须是 JSON 对象')
  }
  if (raw.cwd !== undefined && typeof raw.cwd !== 'string') {
    throw new RequestBodyError(400, 'deck.exec 的 cwd 字段必须是字符串')
  }
  if (raw.sessionId !== undefined && typeof raw.sessionId !== 'string') {
    throw new RequestBodyError(400, 'deck.exec 的 sessionId 字段必须是字符串')
  }
  if (raw.conversationId !== undefined && typeof raw.conversationId !== 'string') {
    throw new RequestBodyError(400, 'deck.exec 的 conversationId 字段必须是字符串')
  }
  return raw as unknown as IpcDeckExecRequest
}

export function validateStatusBarBody(raw: Record<string, unknown>): IpcStatusBarReadRequest {
  if (raw.cwd !== undefined && typeof raw.cwd !== 'string') {
    throw new RequestBodyError(400, 'statusBar.read 的 cwd 字段必须是字符串')
  }
  if (raw.conversationId !== undefined && typeof raw.conversationId !== 'string') {
    throw new RequestBodyError(400, 'statusBar.read 的 conversationId 字段必须是字符串')
  }
  if (raw.forceRefresh !== undefined && typeof raw.forceRefresh !== 'boolean') {
    throw new RequestBodyError(400, 'statusBar.read 的 forceRefresh 字段必须是布尔值')
  }
  return raw as IpcStatusBarReadRequest
}

export function validatePrefsMutateBody(raw: Record<string, unknown>): IpcPrefsMutateRequest {
  const action = raw.action
  if (action === 'get') {
    return { action: 'get' }
  }
  if (action === 'set') {
    if (typeof raw.key !== 'string' || raw.key.trim().length === 0 || typeof raw.value !== 'string') {
      throw new RequestBodyError(400, 'prefs.mutate action=set 必须提供非空字符串 key 与字符串 value')
    }
    return { action: 'set', key: raw.key, value: raw.value }
  }
  if (action === 'remove') {
    if (typeof raw.key !== 'string' || raw.key.trim().length === 0) {
      throw new RequestBodyError(400, 'prefs.mutate action=remove 必须提供非空字符串 key')
    }
    return { action: 'remove', key: raw.key }
  }
  throw new RequestBodyError(400, 'prefs.mutate 的 action 必须是 get / set / remove 之一')
}

export interface AtomicWriteDiscoveryOptions {
  /** 可选自定义 rename 实现（供测试模拟 Windows EPERM/EACCES 重试）。 */
  renameFn?: (oldPath: string, newPath: string) => Promise<void>
  /** 可选自定义退避间隔序列（毫秒），默认由调用方传入平台重试间隔。 */
  retryDelaysMs?: readonly number[]
}

/**
 * 将发现文件通过同目录唯一临时文件 `sidecar-ipc.<pid>.<instanceId>.tmp` 原子写入目标路径。
 *
 * POSIX 下父目录权限收紧为 `0o700`、临时文件权限收紧为 `0o600`；
 * Windows 下遇读锁 `EPERM`/`EACCES` 时执行短重试，绝不原地截断目标文件。
 */
export async function atomicWriteDiscoveryFileWithDelays(
  discoveryPath: string,
  discovery: DiscoveryFile,
  defaultRetryDelays: readonly number[],
  opts?: AtomicWriteDiscoveryOptions,
): Promise<string> {
  const dataDir = path.dirname(discoveryPath)
  const tmpPath = path.join(dataDir, `sidecar-ipc.${discovery.pid}.${discovery.instanceId}.tmp`)
  const renameImpl = opts?.renameFn ?? fsp.rename
  const retryDelays = opts?.retryDelaysMs ?? defaultRetryDelays

  await fsp.mkdir(dataDir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') {
    await fsp.chmod(dataDir, 0o700).catch(() => {})
  }

  const payloadText = JSON.stringify(discovery, null, 2) + '\n'
  await fsp.writeFile(tmpPath, payloadText, { encoding: 'utf8', mode: 0o600 })
  if (process.platform !== 'win32') {
    await fsp.chmod(tmpPath, 0o600).catch(() => {})
  }

  let lastErr: unknown
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    try {
      await renameImpl(tmpPath, discoveryPath)
      return tmpPath
    } catch (err) {
      lastErr = err
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      const isLockErr = code === 'EPERM' || code === 'EACCES'
      if (!isLockErr || attempt >= retryDelays.length) {
        break
      }
      await delayMs(retryDelays[attempt])
    }
  }

  await fsp.unlink(tmpPath).catch(() => {})
  throw lastErr
}
