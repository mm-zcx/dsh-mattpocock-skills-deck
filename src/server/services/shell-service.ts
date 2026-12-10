// src/server/services/shell-service.ts —— 域 7：本机目录打开、目录选择器与外链安全打开服务。

import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import {
  apiErr,
  apiOk,
  type ApiErr,
  type ApiErrorCode,
  type ApiResult,
  type ShellOpenExternalData,
  type ShellOpenExternalRequest,
  type ShellOpenPathData,
  type ShellOpenPathRequest,
  type ShellPickDirectoryData,
  type ShellPickDirectoryRequest,
  type ShellStartConversationData,
  type ShellStartConversationRequest,
} from '../../shared/api-contract/index.js'
import type { SidecarAssembly } from '../assembly.js'
import {
  assertPathInsideRoot,
  fileUriToLocalPathSafe,
  isExistingDirSync,
  isPlainObject,
  mapHostErrorToApiErr,
  requireExistingWorkspaceCwd,
  safeUnexpectedError,
  sameFsPath,
} from './shared.js'

const WINDOWS_RENAME_RETRY_DELAYS_MS = [20, 30, 40, 50, 50] as const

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

export interface ShellService {
  openPath(req: ShellOpenPathRequest): Promise<ApiResult<ShellOpenPathData>>
  pickDirectory(req: ShellPickDirectoryRequest): Promise<ApiResult<ShellPickDirectoryData>>
  openExternal(req: ShellOpenExternalRequest): Promise<ApiResult<ShellOpenExternalData>>
  startConversation(req: ShellStartConversationRequest): Promise<ApiResult<ShellStartConversationData>>
}

function readServiceEnvVar(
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

function normalizeLsBaseUrl(lsAddress: string): string {
  const clean = lsAddress.trim().replace(/\/+$/, '')
  return /^https?:\/\//i.test(clean) ? clean : `http://${clean}`
}

function redactSecret(text: string, secret: string): string {
  if (!secret || !text) return text
  return text.split(secret).join('[REDACTED]')
}

function mapLsHttpStatusToApiCode(status: number): ApiErrorCode {
  if (status === 401 || status === 403) return 'auth_required'
  if (status === 404) return 'workspace_not_found'
  if (status === 429) return 'rate_limited'
  if (status === 502 || status === 503 || status === 504) return 'runtime_unavailable'
  return 'internal'
}

function mapLsFetchException(err: unknown, csrfToken: string, label: string): ApiErr {
  const rawMsg = err instanceof Error ? err.message : String(err || '网络请求异常')
  const firstLine = redactSecret(rawMsg, csrfToken).split(/\r?\n/)[0]?.slice(0, 240) || '连接不可达'
  return apiErr('runtime_unavailable', `${label}：${firstLine}`, { retryable: true })
}

function pickNonEmptyString(...candidates: unknown[]): string {
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length > 0) return val.trim()
  }
  return ''
}

function extractProjectIdFromConversation(payload: unknown): string {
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

async function readHostWorkspaceJson(filePath: string): Promise<Record<string, unknown>> {
  try {
    const raw = await fsp.readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    return isPlainObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

async function cacheWorkspaceProjectIdQuietly(
  filePath: string,
  canonicalRoot: string,
  projectId: string,
  conversationId: string,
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
    for (let i = 0; i <= WINDOWS_RENAME_RETRY_DELAYS_MS.length; i += 1) {
      try {
        await fsp.rename(tmpPath, filePath)
        return
      } catch (err) {
        const code = (err as { code?: string } | null)?.code
        if (i < WINDOWS_RENAME_RETRY_DELAYS_MS.length && (code === 'EPERM' || code === 'EACCES' || code === 'EBUSY')) {
          await new Promise((r) => setTimeout(r, WINDOWS_RENAME_RETRY_DELAYS_MS[i]))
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

async function openExternalViaPlatform(assembly: SidecarAssembly, url: string): Promise<boolean> {
  const osName = process.platform
  let cmd = 'xdg-open'
  let args = [url]

  if (osName === 'win32') {
    cmd = 'cmd'
    args = ['/c', 'start', '', url]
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

export function createShellService(
  assembly: SidecarAssembly,
  options: ShellServiceOptions = {},
): ShellService {
  return {
    async openPath(req: ShellOpenPathRequest): Promise<ApiResult<ShellOpenPathData>> {
      if (!isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }
      if (typeof req.targetPath !== 'string' || req.targetPath.trim().length === 0) {
        return apiErr('invalid_input', 'targetPath 不能为空')
      }
      const rawTarget = req.targetPath.trim()
      if (rawTarget.includes('\0') || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawTarget)) {
        return apiErr('invalid_input', '非法 targetPath：禁止包含空字节或路径穿越（..）片段')
      }

      let resolvedTarget = fileUriToLocalPathSafe(rawTarget)
      if (!resolvedTarget) {
        return apiErr('invalid_input', 'targetPath 格式非法，无法解析为本地路径')
      }

      if (typeof req.cwd === 'string' && req.cwd.trim().length > 0) {
        const cwdRes = await requireExistingWorkspaceCwd(req.cwd, assembly)
        if (!cwdRes.ok) return cwdRes.err

        const candidate = path.isAbsolute(rawTarget) || /^file:\/\//i.test(rawTarget)
          ? resolvedTarget
          : path.resolve(cwdRes.canonicalRoot, rawTarget)
        const inside = assertPathInsideRoot(cwdRes.canonicalRoot, candidate)
        if (!inside.ok) return inside.err
        resolvedTarget = inside.resolved
      } else if (!path.isAbsolute(rawTarget) && !/^file:\/\//i.test(rawTarget)) {
        return apiErr('invalid_input', '未提供 cwd 时，targetPath 必须是绝对路径')
      }

      try {
        if (typeof options.openPath === 'function') {
          const custom = await options.openPath(resolvedTarget)
          if (!custom.ok) {
            return apiErr('internal', custom.error || '打开目标路径失败')
          }
          return apiOk({ opened: true })
        }

        const res = await assembly.picker.handleOpenPath({ path: resolvedTarget }) as {
          ok?: boolean
          error?: string
          errorKind?: string
        } | null

        if (!res || res.ok !== true) {
          return mapHostErrorToApiErr(res, '打开目标路径失败')
        }
        return apiOk({ opened: true })
      } catch (err) {
        return safeUnexpectedError(err, '打开目标路径失败')
      }
    },

    async pickDirectory(req: ShellPickDirectoryRequest): Promise<ApiResult<ShellPickDirectoryData>> {
      if (req !== undefined && !isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }

      let normalizedInitialDir: string | undefined
      if (typeof req?.initialDir === 'string' && req.initialDir.trim().length > 0) {
        const trimmed = req.initialDir.trim()
        if (trimmed.includes('\0') || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) {
          return apiErr('invalid_input', 'initialDir 包含非法路径片段')
        }
        normalizedInitialDir = path.resolve(trimmed)
      }

      try {
        if (typeof options.pickDirectory === 'function') {
          const custom = await options.pickDirectory({
            ...(normalizedInitialDir ? { initialDir: normalizedInitialDir } : {}),
            ...(typeof req?.title === 'string' ? { title: req.title } : {}),
          })
          return apiOk({
            cancelled: custom.cancelled === true,
            selectedPath: custom.cancelled === true ? null : custom.selectedPath,
          })
        }

        const res = await assembly.picker.handlePickDirectory({
          ...(normalizedInitialDir && isExistingDirSync(normalizedInitialDir)
            ? { cwd: normalizedInitialDir, initialDir: normalizedInitialDir }
            : {}),
        }) as { ok?: boolean; path?: string; errorKind?: string; error?: string } | null

        if (res && res.ok === true && typeof res.path === 'string' && res.path.trim()) {
          return apiOk({
            cancelled: false,
            selectedPath: path.resolve(res.path),
          })
        }

        if (res && res.errorKind === 'cancelled') {
          return apiOk({ cancelled: true, selectedPath: null })
        }

        if (res && res.errorKind === 'no-picker') {
          return apiErr('backend_unsupported', String(res.error || '当前运行环境不支持系统目录选择器'))
        }

        return mapHostErrorToApiErr(res, '打开目录选择器失败')
      } catch (err) {
        return safeUnexpectedError(err, '打开目录选择器失败')
      }
    },

    async openExternal(req: ShellOpenExternalRequest): Promise<ApiResult<ShellOpenExternalData>> {
      if (!isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }
      if (typeof req.url !== 'string' || req.url.trim().length === 0) {
        return apiErr('invalid_input', 'url 不能为空')
      }

      let parsedUrl: URL
      try {
        parsedUrl = new URL(req.url.trim())
      } catch {
        return apiErr('invalid_input', '非法 URL 格式，请提供完整的 http:// 或 https:// 链接')
      }

      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return apiErr('invalid_input', `不支持的协议（${parsedUrl.protocol}）：出于安全原因，仅允许 http:// 与 https:// 链接`)
      }

      const normalizedUrl = parsedUrl.toString()

      try {
        if (typeof options.openExternal === 'function') {
          const custom = await options.openExternal(normalizedUrl)
          return apiOk({ opened: custom.opened === true })
        }

        const opened = await openExternalViaPlatform(assembly, normalizedUrl)
        return apiOk({ opened })
      } catch (err) {
        return safeUnexpectedError(err, '打开外部链接失败')
      }
    },

    async startConversation(req: ShellStartConversationRequest): Promise<ApiResult<ShellStartConversationData>> {
      if (!isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }

      const cwdRes = await requireExistingWorkspaceCwd(req.cwd, assembly)
      if (!cwdRes.ok) return cwdRes.err

      if (typeof req.message !== 'string' || req.message.trim().length === 0) {
        return apiErr('invalid_input', 'message 不能为空')
      }
      const message = req.message.trim()
      const cleanTitle = typeof req.title === 'string' && req.title.trim().length > 0 ? req.title.trim() : ''
      const cleanModel = typeof req.model === 'string' && req.model.trim().length > 0 ? req.model.trim() : ''

      const lsAddress = readServiceEnvVar(assembly, options, 'ANTIGRAVITY_LS_ADDRESS')
      const csrfToken = readServiceEnvVar(assembly, options, 'ANTIGRAVITY_CSRF_TOKEN')
      if (!lsAddress || !csrfToken) {
        return apiErr('runtime_unavailable', '未检测到 Antigravity 会话服务连接信息')
      }

      const fetchFn = options.fetchImpl ?? globalThis.fetch
      const lsBaseUrl = normalizeLsBaseUrl(lsAddress)
      const canonicalRoot = cwdRes.canonicalRoot
      const hostWsPath = path.join(assembly.ports.env.dataDir, 'host-workspace.json')
      const hostState = await readHostWorkspaceJson(hostWsPath)

      let projectId = ''
      let resolvedFromGetConversation = false
      let resolvedConversationId = ''

      // 3a. 先查 byWorkspace 中与 canonicalRoot 等价且带非空 projectId 的记录
      if (isPlainObject(hostState.byWorkspace)) {
        const wsMatches: Array<{ projectId: string; updatedAt: number }> = []
        for (const [wsKey, rawEntry] of Object.entries(hostState.byWorkspace)) {
          if (!isPlainObject(rawEntry)) continue
          const entryPid = typeof rawEntry.projectId === 'string' ? rawEntry.projectId.trim() : ''
          if (!entryPid) continue
          const entryCwd = typeof rawEntry.cwd === 'string' ? rawEntry.cwd.trim() : ''
          const matchesKey = Boolean(wsKey && sameFsPath(wsKey, canonicalRoot))
          const matchesCwd = Boolean(entryCwd && sameFsPath(entryCwd, canonicalRoot))
          if (matchesKey || matchesCwd) {
            wsMatches.push({ projectId: entryPid, updatedAt: Number(rawEntry.updatedAt || 0) })
          }
        }
        wsMatches.sort((a, b) => b.updatedAt - a.updatedAt)
        if (wsMatches.length > 0) {
          projectId = wsMatches[0].projectId
        }
      }

      // 3b. 未命中 byWorkspace 时，严格按 canonicalRoot 从 byConversation 匹配并必要时反查 GetConversation
      if (!projectId && isPlainObject(hostState.byConversation)) {
        const convMatches: Array<{ conversationId: string; projectId: string; updatedAt: number }> = []
        for (const [convId, rawEntry] of Object.entries(hostState.byConversation)) {
          if (!isPlainObject(rawEntry)) continue
          const entryCwd = typeof rawEntry.cwd === 'string' ? rawEntry.cwd.trim() : ''
          const entryPaths = Array.isArray(rawEntry.workspacePaths)
            ? rawEntry.workspacePaths.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
            : []
          const matched = Boolean(entryCwd && sameFsPath(entryCwd, canonicalRoot))
            || entryPaths.some((p) => sameFsPath(p, canonicalRoot))
          if (!matched) continue
          convMatches.push({
            conversationId: convId.trim(),
            projectId: typeof rawEntry.projectId === 'string' ? rawEntry.projectId.trim() : '',
            updatedAt: Number(rawEntry.updatedAt || 0),
          })
        }
        convMatches.sort((a, b) => b.updatedAt - a.updatedAt)

        const directConv = convMatches.find((item) => item.projectId.length > 0)
        if (directConv) {
          projectId = directConv.projectId
        } else {
          const latestConv = convMatches.find((item) => item.conversationId.length > 0)
          if (latestConv) {
            let getResp: Response
            try {
              getResp = await fetchFn(`${lsBaseUrl}/product.v1.ConversationService/GetConversation`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'Connect-Protocol-Version': '1',
                  'x-antigravity-csrf-token': csrfToken,
                },
                body: JSON.stringify({ conversationId: latestConv.conversationId }),
              })
            } catch (err) {
              return mapLsFetchException(err, csrfToken, '反查 Antigravity 会话项目失败')
            }

            if (getResp.ok) {
              const convData = (await getResp.json().catch(() => null)) as unknown
              const extracted = extractProjectIdFromConversation(convData)
              if (extracted) {
                projectId = extracted
                resolvedFromGetConversation = true
                resolvedConversationId = latestConv.conversationId
              }
            }
          }
        }
      }

      // 3c. 若来自 GetConversation，原子回写缓存至 host-workspace.json 的 byWorkspace
      if (projectId && resolvedFromGetConversation) {
        await cacheWorkspaceProjectIdQuietly(hostWsPath, canonicalRoot, projectId, resolvedConversationId)
      }

      if (!projectId) {
        return apiErr(
          'workspace_not_found',
          '未找到目标工作区对应的 Antigravity 项目映射，请先在目标项目下开启过一次对话后再使用「新会话」',
          { detail: { reason: 'project_id_not_found', cwd: canonicalRoot } },
        )
      }

      // 4. 调用官方 CreateConversation，在目标 projectId 下创建带标题的新会话
      const createBody: Record<string, unknown> = {
        projectId,
        ...(cleanTitle ? { title: cleanTitle } : {}),
        ...(cleanModel ? { model: cleanModel } : {}),
        prompt: [{ text: message }],
      }

      let createResp: Response
      try {
        createResp = await fetchFn(`${lsBaseUrl}/product.v1.ConversationService/CreateConversation`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Connect-Protocol-Version': '1',
            'x-antigravity-csrf-token': csrfToken,
          },
          body: JSON.stringify(createBody),
        })
      } catch (err) {
        return mapLsFetchException(err, csrfToken, '创建 Antigravity 会话失败')
      }

      if (!createResp.ok) {
        const rawErrBody = await createResp.text().catch(() => '')
        const safeDetail = redactSecret(rawErrBody, csrfToken).slice(0, 240).trim()
        const code = mapLsHttpStatusToApiCode(createResp.status)
        return apiErr(
          code,
          safeDetail
            ? `创建 Antigravity 会话失败（HTTP ${createResp.status}）：${safeDetail}`
            : `创建 Antigravity 会话失败（HTTP ${createResp.status}）`,
          { retryable: code === 'rate_limited' || code === 'runtime_unavailable' },
        )
      }

      const created = (await createResp.json().catch(() => null)) as Record<string, unknown> | null
      const createdConv = created && isPlainObject(created.conversation) ? created.conversation : null
      const conversationId = pickNonEmptyString(createdConv?.id, created?.id)

      return apiOk({
        conversationId,
        projectId,
        cwd: canonicalRoot,
        ...(cleanTitle ? { title: cleanTitle } : {}),
      })
    },
  }
}
