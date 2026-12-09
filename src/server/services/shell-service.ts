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
} from './shared.js'

export interface ShellServiceOptions {
  /** 可选覆盖本机路径打开（便于单测在不拉起系统资源管理器的情况下验证行为）。 */
  openPath?: (resolvedPath: string) => Promise<{ ok: boolean; error?: string }>
  /** 可选覆盖本机目录选择器（便于单测验证选择与取消分支）。 */
  pickDirectory?: (req: ShellPickDirectoryRequest) => Promise<{ cancelled: boolean; selectedPath: string | null }>
  /** 可选覆盖外链打开（便于单测在不拉起系统浏览器的情况下验证协议拦截与打开）。 */
  openExternal?: (normalizedUrl: string) => Promise<{ opened: boolean }>
}

export interface ShellService {
  openPath(req: ShellOpenPathRequest): Promise<ApiResult<ShellOpenPathData>>
  pickDirectory(req: ShellPickDirectoryRequest): Promise<ApiResult<ShellPickDirectoryData>>
  openExternal(req: ShellOpenExternalRequest): Promise<ApiResult<ShellOpenExternalData>>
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
  }
}
