// src/server/services/shared.ts —— Sidecar 7 大应用服务共用的参数校验、路径守卫、错误映射与 ui-prefs.json 存储。
// 本文件仅引用 Node 内置模块、shared 契约与 assembly/ports 类型，绝不深引底层房间或 compat 层。

import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  apiErr,
  type ApiErr,
  type ApiErrorCode,
} from '../../shared/api-contract/index.js'
import type { SidecarAssembly } from '../assembly.js'
import { humanizeErrorMessage } from './error-sanitize.js'

const WINDOWS_RENAME_RETRY_DELAYS_MS = [20, 30, 40, 50, 50] as const
const STRICT_CTRL_RE = /[\x00-\x1f\x7f]/
const MULTILINE_CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/
const WIN_INVALID_SEGMENT_RE = /[:*?"<>|]/
const FORBIDDEN_OBJ_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
export const MAX_PATH_ARG_LEN = 4096
export const MAX_SEGMENT_LEN = 200
export const MAX_PREF_KEY_LEN = 128
export const MAX_PREF_VALUE_LEN = 16 * 1024

export function hasInvalidControlChars(raw: string, allowMultilineWhitespace = false): boolean {
  return (allowMultilineWhitespace ? MULTILINE_CTRL_RE : STRICT_CTRL_RE).test(raw)
}

export function isForbiddenObjectKey(key: string): boolean {
  return FORBIDDEN_OBJ_KEYS.has(key)
}

/** 校验用户文本字段（标题、评论、交接笔记、标签等）：拦截空字节、非法控制字符与超长入参。 */
export function validateSafeText(
  raw: unknown,
  fieldName: string,
  opts: { maxLen: number; allowMultilineWhitespace?: boolean; allowEmpty?: boolean },
): { ok: true; value: string } | { ok: false; err: ApiErr } {
  if (typeof raw !== 'string') {
    return { ok: false, err: apiErr('invalid_input', `${fieldName} 必须是字符串`) }
  }
  if (!opts.allowEmpty && raw.trim().length === 0) {
    return { ok: false, err: apiErr('invalid_input', `${fieldName} 不能为空`) }
  }
  if (raw.length > opts.maxLen) {
    return { ok: false, err: apiErr('invalid_input', `${fieldName} 长度超出上限（最多 ${opts.maxLen} 字符）`) }
  }
  if (hasInvalidControlChars(raw, opts.allowMultilineWhitespace === true)) {
    return { ok: false, err: apiErr('invalid_input', `${fieldName} 包含非法控制字符`) }
  }
  return { ok: true, value: raw }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function isExistingDirSync(dirPath: string): boolean {
  if (!dirPath || dirPath.length > MAX_PATH_ARG_LEN || hasInvalidControlChars(dirPath)) return false
  try {
    return fsSync.statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

export function fileUriToLocalPathSafe(uri: string): string | null {
  const raw = String(uri || '').trim()
  if (!raw || raw.length > MAX_PATH_ARG_LEN || hasInvalidControlChars(raw)) return null
  if (/^file:\/\//i.test(raw)) {
    try {
      const local = fileURLToPath(raw)
      return path.resolve(local)
    } catch {
      return null
    }
  }
  try {
    return path.resolve(raw)
  } catch {
    return null
  }
}

export function sameFsPath(a: string, b: string): boolean {
  const ra = path.resolve(a)
  const rb = path.resolve(b)
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb
}

/**
 * 严格校验证书/目录片段（如 effort、feature、key、skillName）不得包含路径穿越或分隔符。
 */
export function validateSafeSegment(
  raw: unknown,
  fieldName: string,
  opts: { allowDotInName?: boolean; maxLength?: number } = {},
): { ok: true; value: string } | { ok: false; err: ApiErr } {
  if (typeof raw !== 'string') {
    return { ok: false, err: apiErr('invalid_input', `${fieldName} 必须是非空字符串`) }
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return { ok: false, err: apiErr('invalid_input', `${fieldName} 不能为空`) }
  }
  const maxLen = opts.maxLength ?? MAX_SEGMENT_LEN
  if (trimmed.length > maxLen) {
    return { ok: false, err: apiErr('invalid_input', `非法 ${fieldName}：长度超出上限（最多 ${maxLen} 字符）`) }
  }
  if (
    hasInvalidControlChars(raw)
    || trimmed.includes('/')
    || trimmed.includes('\\')
    || WIN_INVALID_SEGMENT_RE.test(trimmed)
    || trimmed === '.'
    || trimmed === '..'
    || trimmed.includes('..')
    || /[. ]$/.test(trimmed)
    || /^[A-Za-z]:/.test(trimmed)
    || (!opts.allowDotInName && trimmed.startsWith('.'))
  ) {
    return {
      ok: false,
      err: apiErr('invalid_input', `非法 ${fieldName}：不允许包含路径分隔符、控制字符或路径穿越片段（..）`),
    }
  }
  return { ok: true, value: trimmed }
}

/**
 * 强校验工作区目标写入路径绝对落在工作区根之内，防止经相对路径、符号前缀或 .. 跳出沙箱。
 */
export function assertPathInsideRoot(
  rootDir: string,
  candidateTarget: string,
): { ok: true; resolved: string } | { ok: false; err: ApiErr } {
  if (!candidateTarget || candidateTarget.includes('\0')) {
    return { ok: false, err: apiErr('invalid_input', '目标路径包含非法空字节或为空') }
  }
  const resolvedRoot = path.resolve(rootDir)
  const resolvedTarget = path.isAbsolute(candidateTarget)
    ? path.resolve(candidateTarget)
    : path.resolve(resolvedRoot, candidateTarget)

  const cmpRoot = process.platform === 'win32' ? resolvedRoot.toLowerCase() : resolvedRoot
  const cmpTarget = process.platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget
  const rel = path.relative(cmpRoot, cmpTarget)
  if (!rel || rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    return {
      ok: false,
      err: apiErr('invalid_input', '越界路径已被拒绝：禁止写入或访问工作区根目录之外的位置'),
    }
  }
  return { ok: true, resolved: resolvedTarget }
}

export async function requireExistingWorkspaceCwd(
  rawCwd: unknown,
  assembly: SidecarAssembly,
): Promise<{ ok: true; cwd: string; canonicalRoot: string } | { ok: false; err: ApiErr }> {
  if (typeof rawCwd !== 'string' || rawCwd.trim().length === 0) {
    return { ok: false, err: apiErr('invalid_input', '缺少必填的工作区目录（cwd）') }
  }
  const raw = rawCwd.trim()
  if (raw.length > MAX_PATH_ARG_LEN || hasInvalidControlChars(raw)) {
    return { ok: false, err: apiErr('invalid_input', '工作区目录（cwd）包含非法控制字符或长度超出上限') }
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(raw)) {
    return { ok: false, err: apiErr('invalid_input', '工作区目录（cwd）不允许包含未归一的 .. 穿越段') }
  }

  let absPath = raw
  if (!path.isAbsolute(absPath)) {
    return { ok: false, err: apiErr('invalid_input', '工作区目录（cwd）必须是绝对路径') }
  }
  absPath = path.resolve(absPath)

  if (!isExistingDirSync(absPath)) {
    return { ok: false, err: apiErr('workspace_not_found', '工作区目录不存在或不是有效目录，请确认路径正确且目录存在') }
  }

  let canonicalRoot = absPath
  try {
    const resolved = await assembly.canonicalKey(absPath)
    if (typeof resolved === 'string' && resolved.trim().length > 0) {
      canonicalRoot = path.resolve(resolved.trim())
    }
  } catch {
    canonicalRoot = absPath
  }

  return { ok: true, cwd: absPath, canonicalRoot }
}

/**
 * 将宿主/领域返回结构化错误映射为十种冻结 ApiErrorCode 之一，避免堆栈、路径、裸错误码或凭证外泄。
 */
export function mapHostErrorToApiErr(
  raw: unknown,
  fallbackMessage = '操作未能完成，请稍后重试',
  fallbackCode: ApiErrorCode = 'internal',
): ApiErr {
  if (!raw || typeof raw !== 'object') {
    const msg = humanizeErrorMessage(raw, fallbackMessage)
    return apiErr(fallbackCode, msg)
  }

  const obj = raw as Record<string, unknown>
  const nestedErr = (obj.error && typeof obj.error === 'object' ? obj.error : obj) as Record<string, unknown>

  const kind = String(
    nestedErr.kind
      || obj.errorKind
      || obj.failKind
      || obj.reason
      || '',
  ).toLowerCase()

  const rawMessage = (typeof nestedErr.message === 'string' && nestedErr.message)
    || (typeof obj.error === 'string' && obj.error)
    || (typeof obj.text === 'string' && obj.text)
    || (typeof nestedErr.error === 'string' && nestedErr.error)
    || ''

  if (kind.includes('no-backend') || kind === 'backend_unselected' || kind === 'not-picked') {
    return apiErr('backend_unselected', humanizeErrorMessage(rawMessage, '当前工作区尚未选定工单后端'))
  }
  if (kind === 'unsupported' || kind === 'backend-unsupported' || kind === 'backend_unsupported') {
    return apiErr('backend_unsupported', humanizeErrorMessage(rawMessage, '当前后端不支持此操作'))
  }
  if (kind === 'rate-limit' || kind === 'rate_limited' || kind === 'gate-defer' || kind === 'ai-tool-refused') {
    return apiErr('rate_limited', humanizeErrorMessage(rawMessage, '请求过于频繁或触发限流，请稍后重试'), { retryable: true })
  }
  if (kind === 'auth' || kind === 'auth_required' || kind === 'no-permit' || kind === 'permission') {
    return apiErr('auth_required', humanizeErrorMessage(rawMessage, '鉴权失败或缺少访问权限，请检查授权状态'))
  }
  if (kind === 'conflict' || kind === 'multi-match' || kind === 'version-newer' || kind === 'readonly') {
    const conflictFallback = kind === 'readonly'
      ? '当前工作区处于只读模式，无法执行写操作'
      : '数据存在冲突或版本已过期，请刷新后重试'
    return apiErr('conflict', humanizeErrorMessage(rawMessage, conflictFallback))
  }
  if (kind === 'timeout' || kind === 'backend-timeout') {
    return apiErr('timeout', humanizeErrorMessage(rawMessage, '操作超时，请稍后重试'), { retryable: true })
  }
  if (kind === 'not-found' || kind === 'no-dir' || kind === 'absent' || kind === 'missing') {
    return apiErr('workspace_not_found', humanizeErrorMessage(rawMessage, '未找到目标数据或目录'))
  }
  if (
    kind === 'invalid'
    || kind === 'bad-args'
    || kind === 'bad-arg'
    || kind === 'bad-shape'
    || kind === 'parse'
    || kind === 'unknown-backend'
    || kind === 'no-record-for-none'
  ) {
    return apiErr('invalid_input', humanizeErrorMessage(rawMessage, '请求参数格式不正确，请检查后重试'))
  }
  if (kind === 'runtime-sqlite-unavailable' || kind === 'runtime_unavailable') {
    return apiErr('runtime_unavailable', humanizeErrorMessage(rawMessage, '当前运行环境暂不可用，请稍后重试'))
  }
  const byKind = kind ? humanizeErrorMessage(kind, '') : ''
  return apiErr(fallbackCode, humanizeErrorMessage(rawMessage, byKind || fallbackMessage))
}

export function safeUnexpectedError(err: unknown, contextLabel: string): ApiErr {
  const detail = humanizeErrorMessage(err, '出现未预期异常，请稍后重试或查看诊断日志')
  return apiErr('internal', `${contextLabel}：${detail}`)
}

/**
 * 共享 UI 偏好存储（${dataDir}/ui-prefs.json）：
 * 与 Web `/api/v1/prefs.*`、内部 IPC `prefs.mutate` 及旧版 `/api/storage` 共享同一份原子持久化文件。
 */
export class SharedUiPrefsStore {
  private readonly filePath: string
  private writeQueue: Promise<unknown> = Promise.resolve()

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'ui-prefs.json')
  }

  private validateKey(key: string): void {
    if (typeof key !== 'string' || !key.trim() || key.length > MAX_PREF_KEY_LEN || hasInvalidControlChars(key) || isForbiddenObjectKey(key.trim())) {
      throw new Error('偏好键名非法、含控制字符或超过长度上限')
    }
  }

  private async readFromDisk(): Promise<Record<string, string>> {
    try {
      const raw = await fsp.readFile(this.filePath, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const clean: Record<string, string> = {}
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string' && !isForbiddenObjectKey(k) && !hasInvalidControlChars(k)) {
            clean[k] = v
          }
        }
        return clean
      }
    } catch {
      // 文件不存在或损坏时按空偏好集处理
    }
    return {}
  }

  private async writeAtomically(data: Record<string, string>): Promise<void> {
    const dir = path.dirname(this.filePath)
    await fsp.mkdir(dir, { recursive: true })
    const tmpPath = `${this.filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
    await fsp.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8')
    for (let i = 0; i <= WINDOWS_RENAME_RETRY_DELAYS_MS.length; i += 1) {
      try {
        await fsp.rename(tmpPath, this.filePath)
        return
      } catch (err) {
        const code = (err as { code?: string } | null)?.code
        if (i < WINDOWS_RENAME_RETRY_DELAYS_MS.length && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY')) {
          await new Promise((r) => setTimeout(r, WINDOWS_RENAME_RETRY_DELAYS_MS[i]))
          continue
        }
        await fsp.unlink(tmpPath).catch(() => {})
        throw err
      }
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(task, task)
    this.writeQueue = next.then(() => {}, () => {})
    return next
  }

  async getAll(): Promise<Record<string, string>> {
    return this.enqueue(() => this.readFromDisk())
  }

  async set(key: string, value: string): Promise<Record<string, string>> {
    this.validateKey(key)
    if (typeof value !== 'string' || value.length > MAX_PREF_VALUE_LEN || value.includes('\0')) {
      throw new Error('偏好值必须是合法字符串且不得超过长度上限')
    }
    const cleanKey = key.trim()
    return this.enqueue(async () => {
      const current = await this.readFromDisk()
      current[cleanKey] = value
      await this.writeAtomically(current)
      return { ...current }
    })
  }

  async remove(key: string): Promise<Record<string, string>> {
    this.validateKey(key)
    const cleanKey = key.trim()
    return this.enqueue(async () => {
      const current = await this.readFromDisk()
      delete current[cleanKey]
      await this.writeAtomically(current)
      return { ...current }
    })
  }
}
