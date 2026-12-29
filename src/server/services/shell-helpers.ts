// src/server/services/shell-helpers.ts —— Shell 服务辅助函数：环境变量读取、Language Server 错误映射与项目映射缓存。

import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import {
  apiErr,
  type ApiErr,
  type ApiErrorCode,
  type ShellPickDirectoryRequest,
} from '../../shared/api-contract/index.js'
import type { SidecarAssembly } from '../assembly.js'
import { humanizeErrorMessage } from './error-sanitize.js'
import { isPlainObject } from './shared.js'

export interface ShellServiceOptions {
  /** 可选覆盖本机路径打开（便于单测在不拉起系统资源管理器的情况下验证行为）。 */
  openPath?: (resolvedPath: string) => Promise<{ ok: boolean; error?: string }>
  /** 可选覆盖本机目录选择器（便于单测验证选择与取消分支）。 */
  pickDirectory?: (req: ShellPickDirectoryRequest) => Promise<{ cancelled: boolean; selectedPath: string | null }>
  /** 可选覆盖外链打开（便于单测在不拉起系统浏览器的情况下验证协议拦截与打开）。 */
  openExternal?: (normalizedUrl: string) => Promise<{ opened: boolean }>
  /** 可选覆盖 HTTP fetch（便于单测拦截 Language Server Connect RPC 调用）。 */
  fetchImpl?: typeof globalThis.fetch
  /** 可选注入环境变量（便于单测隔离 ANTIGRAVITY_LS_ADDRESS 与 ANTIGRAVITY_CSRF_TOKEN）。 */
  env?: Record<string, string | undefined>
}

export function readServiceEnvVar(
  assembly: SidecarAssembly,
  options: ShellServiceOptions,
  key: string,
): string {
  if (options.env) {
    const raw = options.env[key]
    return typeof raw === 'string' ? raw.trim() : ''
  }
  if (assembly.platform?.env && typeof assembly.platform.env.get === 'function') {
    const raw = assembly.platform.env.get(key)
    return typeof raw === 'string' ? raw.trim() : ''
  }
  const raw = process.env[key]
  return typeof raw === 'string' ? raw.trim() : ''
}

export function normalizeLsBaseUrl(lsAddress: string): string {
  const clean = lsAddress.trim().replace(/\/+$/, '')
  return /^https?:\/\//i.test(clean) ? clean : `http://${clean}`
}

export function mapLsHttpStatusToApiCode(status: number): ApiErrorCode {
  if (status === 401 || status === 403) return 'auth_required'
  if (status === 404) return 'workspace_not_found'
  if (status === 429) return 'rate_limited'
  if (status === 502 || status === 503 || status === 504) return 'runtime_unavailable'
  return 'internal'
}

/** 将会话服务 HTTP 状态码映射为用户可直接理解的中文说明，严禁透出上游原始响应体。 */
export function describeLsHttpFailure(status: number, label: string): string {
  if (status === 401 || status === 403) return `${label}：会话服务鉴权已失效，请重新打开客户端后重试`
  if (status === 404) return `${label}：未找到对应的目标项目或会话记录`
  if (status === 429) return `${label}：请求过于频繁，请稍后再试`
  if (status === 502 || status === 503 || status === 504) return `${label}：会话服务暂时不可用，请稍后重试`
  return `${label}：会话服务返回异常状态（HTTP ${status}）`
}

export function mapLsFetchException(err: unknown, csrfToken: string, label: string): ApiErr {
  const detail = humanizeErrorMessage(
    err,
    '无法连接本机会话服务，请确认 Antigravity 客户端正在运行并重试',
    csrfToken,
  )
  return apiErr('runtime_unavailable', `${label}：${detail}`, { retryable: true })
}

export function pickNonEmptyString(...candidates: unknown[]): string {
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length > 0) return val.trim()
  }
  return ''
}

export function extractProjectIdFromConversation(payload: unknown): string {
  if (!isPlainObject(payload)) return ''
  const conv = isPlainObject(payload.conversation) ? payload.conversation : null
  const convMeta = conv && isPlainObject(conv.metadata) ? conv.metadata : null
  const topMeta = isPlainObject(payload.metadata) ? payload.metadata : null
  return pickNonEmptyString(
    convMeta?.projectId,
    convMeta?.project_id,
    topMeta?.projectId,
    topMeta?.project_id,
    conv?.projectId,
    conv?.project_id,
  )
}

export async function readHostWorkspaceJson(filePath: string): Promise<Record<string, unknown>> {
  try {
    const raw = await fsp.readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    return isPlainObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export async function cacheWorkspaceProjectIdQuietly(
  filePath: string,
  canonicalRoot: string,
  projectId: string,
  conversationId: string,
  retryDelaysMs: readonly number[],
): Promise<void> {
  try {
    const doc = await readHostWorkspaceJson(filePath)
    const prevByWs = isPlainObject(doc.byWorkspace) ? { ...doc.byWorkspace } : {}
    const wsKey = process.platform === 'win32' ? canonicalRoot.toLowerCase() : canonicalRoot
    prevByWs[wsKey] = {
      cwd: canonicalRoot,
      projectId,
      conversationId,
      updatedAt: Date.now(),
    }
    const entries = Object.entries(prevByWs)
      .filter(([, entry]) => isPlainObject(entry) && typeof entry.projectId === 'string' && entry.projectId.trim().length > 0)
      .sort((a, b) => Number((b[1] as Record<string, unknown>)?.updatedAt || 0) - Number((a[1] as Record<string, unknown>)?.updatedAt || 0))
      .slice(0, 60)
    const nextDoc = {
      ...doc,
      byWorkspace: Object.fromEntries(entries),
    }

    await fsp.mkdir(path.dirname(filePath), { recursive: true })
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
    await fsp.writeFile(tmpPath, JSON.stringify(nextDoc, null, 2), 'utf8')
    for (let i = 0; i <= retryDelaysMs.length; i += 1) {
      try {
        await fsp.rename(tmpPath, filePath)
        return
      } catch (err) {
        const code = (err as { code?: string } | null)?.code
        if (i < retryDelaysMs.length && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY')) {
          await new Promise((r) => setTimeout(r, retryDelaysMs[i]))
          continue
        }
        await fsp.unlink(tmpPath).catch(() => {})
        return
      }
    }
  } catch {
    // 缓存回写失败静默忽略，绝不阻断主流程
  }
}

export async function openExternalViaPlatform(assembly: SidecarAssembly, url: string): Promise<boolean> {
  const osName = process.platform
  let cmd = 'xdg-open'
  let args = [url]

  if (osName === 'win32') {
    // 经 rundll32 直接调用协议处理器，避免经 cmd.exe /c start 解释 URL 中的 &、|、^、% 等元字符引发命令注入。
    cmd = 'rundll32.exe'
    args = ['url.dll,FileProtocolHandler', url]
  } else if (osName === 'darwin') {
    cmd = 'open'
    args = [url]
  }

  const child = assembly.ports.process.spawn({
    argv: [cmd, ...args],
  })
  const outcome = await child.done
  return outcome.exitCode === 0
}
