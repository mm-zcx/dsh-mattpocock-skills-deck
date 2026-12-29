// src/server/services/shell-service.ts —— 域 7：本机目录打开、目录选择器与外链安全打开服务。

import * as path from 'node:path'

import {
  apiErr,
  apiOk,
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
import { humanizeErrorMessage } from './error-sanitize.js'
import {
  fileUriToLocalPathSafe,
  hasInvalidControlChars,
  isExistingDirSync,
  isPlainObject,
  mapHostErrorToApiErr,
  MAX_PATH_ARG_LEN,
  requireExistingWorkspaceCwd,
  safeUnexpectedError,
  sameFsPath,
  validateSafeText,
} from './shared.js'
import {
  cacheWorkspaceProjectIdQuietly,
  describeLsHttpFailure,
  extractProjectIdFromConversation,
  mapLsFetchException,
  mapLsHttpStatusToApiCode,
  normalizeLsBaseUrl,
  openExternalViaPlatform,
  pickNonEmptyString,
  readHostWorkspaceJson,
  readServiceEnvVar,
  type ShellServiceOptions,
} from './shell-helpers.js'

const WINDOWS_RENAME_RETRY_DELAYS_MS = [20, 30, 40, 50, 50] as const

export type { ShellServiceOptions }

export interface ShellService {
  openPath(req: ShellOpenPathRequest): Promise<ApiResult<ShellOpenPathData>>
  pickDirectory(req: ShellPickDirectoryRequest): Promise<ApiResult<ShellPickDirectoryData>>
  openExternal(req: ShellOpenExternalRequest): Promise<ApiResult<ShellOpenExternalData>>
  startConversation(req: ShellStartConversationRequest): Promise<ApiResult<ShellStartConversationData>>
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
      if (rawTarget.length > MAX_PATH_ARG_LEN || hasInvalidControlChars(rawTarget) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawTarget)) {
        return apiErr('invalid_input', '非法 targetPath：禁止包含控制字符、超长路径或路径穿越（..）片段')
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
        const inside = { resolved: candidate }
        const rel = path.relative(
          process.platform === 'win32' ? cwdRes.canonicalRoot.toLowerCase() : cwdRes.canonicalRoot,
          process.platform === 'win32' ? candidate.toLowerCase() : candidate,
        )
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
          return apiErr('invalid_input', '越界路径已被拒绝：禁止写入或访问工作区根目录之外的位置')
        }
        resolvedTarget = inside.resolved
      } else if (!path.isAbsolute(rawTarget) && !/^file:\/\//i.test(rawTarget)) {
        return apiErr('invalid_input', '未提供 cwd 时，targetPath 必须是绝对路径')
      }

      try {
        if (typeof options.openPath === 'function') {
          const custom = await options.openPath(resolvedTarget)
          if (!custom.ok) {
            return apiErr('internal', humanizeErrorMessage(custom.error, '打开目标路径失败'))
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
        if (trimmed.length > MAX_PATH_ARG_LEN || hasInvalidControlChars(trimmed) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) {
          return apiErr('invalid_input', 'initialDir 包含非法路径片段或控制字符')
        }
        normalizedInitialDir = path.resolve(trimmed)
      }
      if (req?.title !== undefined && req.title !== null) {
        const titleCheck = validateSafeText(req.title, 'title', { maxLen: 200, allowEmpty: true })
        if (!titleCheck.ok) return titleCheck.err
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
          return apiErr('backend_unsupported', humanizeErrorMessage(res.error, '当前运行环境不支持系统目录选择器'))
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
      const rawUrl = req.url.trim()
      if (rawUrl.length > MAX_PATH_ARG_LEN || hasInvalidControlChars(rawUrl)) {
        return apiErr('invalid_input', 'url 含非法控制字符或长度超出上限')
      }

      let parsedUrl: URL
      try {
        parsedUrl = new URL(rawUrl)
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

      const msgCheck = validateSafeText(req.message, 'message', { maxLen: 64 * 1024, allowMultilineWhitespace: true })
      if (!msgCheck.ok) return msgCheck.err
      const message = msgCheck.value.trim()
      const cleanTitle = typeof req.title === 'string' && req.title.trim().length > 0 ? req.title.trim() : ''
      if (cleanTitle && (cleanTitle.length > 200 || hasInvalidControlChars(cleanTitle))) {
        return apiErr('invalid_input', 'title 含非法控制字符或超过 200 字符上限')
      }
      const cleanModel = typeof req.model === 'string' && req.model.trim().length > 0 ? req.model.trim() : ''
      if (cleanModel && (cleanModel.length > 120 || hasInvalidControlChars(cleanModel))) {
        return apiErr('invalid_input', 'model 含非法控制字符或超过 120 字符上限')
      }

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
          if ((wsKey && sameFsPath(wsKey, canonicalRoot)) || (entryCwd && sameFsPath(entryCwd, canonicalRoot))) {
            wsMatches.push({ projectId: entryPid, updatedAt: Number(rawEntry.updatedAt || 0) })
          }
        }
        wsMatches.sort((a, b) => b.updatedAt - a.updatedAt)
        if (wsMatches.length > 0) projectId = wsMatches[0].projectId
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

      if (projectId && resolvedFromGetConversation) {
        await cacheWorkspaceProjectIdQuietly(
          hostWsPath,
          canonicalRoot,
          projectId,
          resolvedConversationId,
          WINDOWS_RENAME_RETRY_DELAYS_MS,
        )
      }

      if (!projectId) {
        return apiErr(
          'workspace_not_found',
          '未找到目标工作区对应的 Antigravity 项目映射，请先在目标项目下开启过一次对话后再使用「新会话」',
          { detail: { reason: 'project_id_not_found', cwd: canonicalRoot } },
        )
      }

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
        const code = mapLsHttpStatusToApiCode(createResp.status)
        return apiErr(
          code,
          describeLsHttpFailure(createResp.status, '创建 Antigravity 会话失败'),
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
