// src/server/services/workspace-service.ts —— 域 2：工作区解析、后端探测、绑定选择、标签配色与单核视野上报。

import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import {
  apiErr,
  apiOk,
  type ApiResult,
  type LabelColorEntry,
  type WorkspaceAttentionData,
  type WorkspaceAttentionRequest,
  type WorkspaceDetectData,
  type WorkspaceDetectRequest,
  type WorkspaceLabelColorsListData,
  type WorkspaceLabelColorsSaveData,
  type WorkspaceLabelColorsSaveRequest,
  type WorkspaceListData,
  type WorkspaceListRequest,
  type WorkspaceScopedRequest,
  type WorkspaceSelectBackendData,
  type WorkspaceSelectBackendRequest,
  type WorkspaceSummaryItem,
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
} from './shared.js'

export interface WorkspaceService {
  list(req: WorkspaceListRequest): Promise<ApiResult<WorkspaceListData>>
  detect(req: WorkspaceDetectRequest): Promise<ApiResult<WorkspaceDetectData>>
  selectBackend(req: WorkspaceSelectBackendRequest): Promise<ApiResult<WorkspaceSelectBackendData>>
  listLabelColors(req: WorkspaceScopedRequest): Promise<ApiResult<WorkspaceLabelColorsListData>>
  saveLabelColors(req: WorkspaceLabelColorsSaveRequest): Promise<ApiResult<WorkspaceLabelColorsSaveData>>
  reportAttention(req: WorkspaceAttentionRequest): Promise<ApiResult<WorkspaceAttentionData>>
}

async function lookupConversationCwd(dataDir: string, conversationId: string): Promise<string | null> {
  if (!conversationId) return null
  try {
    const raw = await fsp.readFile(path.join(dataDir, 'host-workspace.json'), 'utf8')
    const parsed = JSON.parse(raw) as {
      byConversation?: Record<string, { cwd?: unknown; workspacePaths?: unknown[] }>
    }
    const entry = parsed?.byConversation?.[conversationId]
    if (!entry) return null
    if (typeof entry.cwd === 'string' && isExistingDirSync(entry.cwd)) {
      return path.resolve(entry.cwd)
    }
    if (Array.isArray(entry.workspacePaths)) {
      for (const p of entry.workspacePaths) {
        if (typeof p === 'string' && isExistingDirSync(p)) return path.resolve(p)
      }
    }
  } catch {
    // 无钩子工作区记录时安静回落
  }
  return null
}

async function readRecentWorkspaces(dataDir: string): Promise<string[]> {
  try {
    const raw = await fsp.readFile(path.join(dataDir, 'workspaces.json'), 'utf8')
    const parsed = JSON.parse(raw) as { globalCwd?: unknown; activeCwd?: unknown; recentCwds?: unknown[] }
    const dirs: string[] = []
    const pushIfDir = (v: unknown): void => {
      if (typeof v !== 'string' || !v.trim()) return
      const resolved = fileUriToLocalPathSafe(v)
      if (resolved && isExistingDirSync(resolved)) dirs.push(resolved)
    }
    pushIfDir(parsed?.globalCwd)
    pushIfDir(parsed?.activeCwd)
    if (Array.isArray(parsed?.recentCwds)) {
      for (const item of parsed.recentCwds) pushIfDir(item)
    }
    return dirs
  } catch {
    return []
  }
}

export function createWorkspaceService(assembly: SidecarAssembly): WorkspaceService {
  const dataDir = assembly.ports.env.dataDir

  async function quickBackendOf(cwd: string): Promise<string | null> {
    try {
      const selRes = (await assembly.workspace.handleSelection({ cwd })) as {
        ok?: boolean
        selection?: { backendId?: unknown }
      } | null
      const id = selRes?.ok && selRes.selection && typeof selRes.selection.backendId === 'string'
        ? selRes.selection.backendId.trim()
        : ''
      return id || null
    } catch {
      return null
    }
  }

  return {
    async list(req: WorkspaceListRequest): Promise<ApiResult<WorkspaceListData>> {
      try {
        if (req !== undefined && !isPlainObject(req)) {
          return apiErr('invalid_input', 'workspace.list 请求体必须是 JSON 对象')
        }
        const rawUris = Array.isArray(req?.workspaceUris) ? req.workspaceUris.slice(0, 64) : []
        const rawConvId = typeof req?.conversationId === 'string' ? req.conversationId.trim() : ''
        const conversationId = rawConvId.length <= 128 && !hasInvalidControlChars(rawConvId) ? rawConvId : ''

        const candidates: string[] = []
        const addUnique = (dir: string | null): void => {
          if (!dir || !isExistingDirSync(dir)) return
          if (candidates.some((item) => sameFsPath(item, dir))) return
          candidates.push(dir)
        }

        for (const rawUri of rawUris) {
          if (typeof rawUri !== 'string') continue
          addUnique(fileUriToLocalPathSafe(rawUri))
        }

        const convCwd = await lookupConversationCwd(dataDir, conversationId)
        if (convCwd) addUnique(convCwd)

        const recentDirs = await readRecentWorkspaces(dataDir)
        for (const recent of recentDirs) addUnique(recent)

        // 绝不保留跨请求的全局 activeCwd：每次请求独立基于当前入参推导出 resolvedCwd
        const resolvedCwd = candidates.length > 0 ? candidates[0] : null
        const activeRoots = assembly.attention.getActiveRoots()
        const workspaces: WorkspaceSummaryItem[] = []

        for (const cwd of candidates) {
          const canon = await assembly.canonicalKey(cwd).catch(() => cwd)
          const backendId = await quickBackendOf(canon)
          const isActive = activeRoots.some((r) => sameFsPath(r, canon)) || assembly.attention.isActive(canon)
          workspaces.push({
            cwd,
            name: path.basename(cwd) || cwd,
            backendId,
            active: isActive,
          })
        }

        return apiOk({
          workspaces,
          resolvedCwd,
        })
      } catch (err) {
        return safeUnexpectedError(err, '获取工作区列表失败')
      }
    },

    async detect(req: WorkspaceDetectRequest): Promise<ApiResult<WorkspaceDetectData>> {
      try {
        if (!isPlainObject(req)) {
          return apiErr('invalid_input', 'workspace.detect 请求体必须是 JSON 对象')
        }
        const cwdCheck = await requireExistingWorkspaceCwd(req.cwd, assembly)
        if (!cwdCheck.ok) return cwdCheck.err

        const det = (await assembly.checks.handleDetect({
          cwd: cwdCheck.canonicalRoot,
          force: Boolean(req.force),
        })) as {
          ok?: boolean
          selection?: { backendId?: unknown; source?: unknown; multiHit?: unknown[] } | null
          error?: unknown
        } | null

        const backendId = det?.selection && typeof det.selection.backendId === 'string'
          ? det.selection.backendId
          : null
        const source = det?.selection && typeof det.selection.source === 'string'
          ? det.selection.source
          : 'fallback'

        const candidates: Array<{ id: string; available: boolean; reason?: string }> = []
        const mods = typeof assembly.trackerRegistry.modules === 'function'
          ? assembly.trackerRegistry.modules()
          : []
        const plat = await assembly.hostAccess.getPlatform().catch(() => null)
        for (const mod of mods) {
          const id = String(mod.id || '')
          if (!id) continue
          let available = id === backendId
          let reason: string | undefined
          if (!available && typeof mod.matches === 'function') {
            try {
              const hit = await mod.matches(
                { cwd: cwdCheck.canonicalRoot },
                { cwd: cwdCheck.canonicalRoot, platform: plat as never, fs: assembly.ports.fs as never } as never,
              )
              available = Boolean(hit)
            } catch (err) {
              reason = humanizeErrorMessage(err, '探测该后端时发生异常，请稍后重试')
            }
          }
          candidates.push(reason ? { id, available, reason } : { id, available })
        }

        return apiOk({
          cwd: cwdCheck.canonicalRoot,
          backendId,
          source,
          candidates,
        })
      } catch (err) {
        return safeUnexpectedError(err, '工作区后端探测失败')
      }
    },

    async selectBackend(req: WorkspaceSelectBackendRequest): Promise<ApiResult<WorkspaceSelectBackendData>> {
      try {
        if (!isPlainObject(req)) {
          return apiErr('invalid_input', 'workspace.selectBackend 请求体必须是 JSON 对象')
        }
        const cwdCheck = await requireExistingWorkspaceCwd(req.cwd, assembly)
        if (!cwdCheck.ok) return cwdCheck.err

        if (req.backendId !== null && typeof req.backendId !== 'string') {
          return apiErr('invalid_input', 'backendId 必须是字符串或 null')
        }
        if (typeof req.backendId === 'string' && (req.backendId.trim().length === 0 || req.backendId.trim().length > 64 || hasInvalidControlChars(req.backendId))) {
          return apiErr('invalid_input', 'backendId 非法、含控制字符或超过长度上限')
        }

        const res = (await assembly.workspace.handleBind({
          cwd: cwdCheck.canonicalRoot,
          backendId: req.backendId === null ? null : req.backendId.trim(),
        })) as {
          ok?: boolean
          cwd?: string
          backendId?: string | null
          rev?: number
          kind?: string
          errorKind?: string
          error?: unknown
        } | null

        if (!res || res.ok !== true) {
          return mapHostErrorToApiErr(res, '保存工作区后端选择失败', 'invalid_input')
        }

        const meta = typeof res.rev === 'number' ? { rev: res.rev } : undefined
        return apiOk(
          {
            cwd: res.cwd || cwdCheck.canonicalRoot,
            backendId: res.backendId ?? null,
          },
          meta,
        )
      } catch (err) {
        return safeUnexpectedError(err, '切换工作区后端失败')
      }
    },

    async listLabelColors(req: WorkspaceScopedRequest): Promise<ApiResult<WorkspaceLabelColorsListData>> {
      try {
        if (!isPlainObject(req)) {
          return apiErr('invalid_input', 'workspace.labelColors.list 请求体必须是 JSON 对象')
        }
        const cwdCheck = await requireExistingWorkspaceCwd(req.cwd, assembly)
        if (!cwdCheck.ok) return cwdCheck.err

        const res = (await assembly.workspace.handleListLabels({
          cwd: cwdCheck.canonicalRoot,
        })) as {
          ok?: boolean
          backendId?: string | null
          labels?: Array<{ name?: unknown; color?: unknown; description?: unknown }>
          error?: unknown
        } | null

        if (!res || res.ok !== true) {
          return mapHostErrorToApiErr(res, '获取标签颜色列表失败', 'backend_unsupported')
        }

        const rows: LabelColorEntry[] = Array.isArray(res.labels)
          ? res.labels.map((item) => ({
              name: String(item?.name || ''),
              color: String(item?.color || ''),
              ...(typeof item?.description === 'string' ? { description: item.description } : {}),
            }))
          : []

        return apiOk({
          cwd: cwdCheck.canonicalRoot,
          backendId: res.backendId ?? null,
          rows,
        })
      } catch (err) {
        return safeUnexpectedError(err, '获取标签颜色列表失败')
      }
    },

    async saveLabelColors(req: WorkspaceLabelColorsSaveRequest): Promise<ApiResult<WorkspaceLabelColorsSaveData>> {
      try {
        if (!isPlainObject(req)) {
          return apiErr('invalid_input', 'workspace.labelColors.save 请求体必须是 JSON 对象')
        }
        const cwdCheck = await requireExistingWorkspaceCwd(req.cwd, assembly)
        if (!cwdCheck.ok) return cwdCheck.err

        if (!Array.isArray(req.changes)) {
          return apiErr('invalid_input', 'changes 必须是标签配色更改数组')
        }
        for (const item of req.changes) {
          if (
            !isPlainObject(item)
            || typeof item.name !== 'string' || !item.name.trim() || item.name.trim().length > 100 || hasInvalidControlChars(item.name)
            || typeof item.color !== 'string' || item.color.length > 40 || hasInvalidControlChars(item.color)
          ) {
            return apiErr('invalid_input', 'changes 数组中的每一项都必须包含合法的 name 和 color 字符串')
          }
        }

        const res = (await assembly.workspace.handleSetLabelColors({
          cwd: cwdCheck.canonicalRoot,
          changes: req.changes,
        })) as {
          ok?: boolean
          applied?: unknown[]
          failed?: unknown[]
          error?: unknown
        } | null

        if (!res || res.ok !== true) {
          return mapHostErrorToApiErr(res, '保存标签颜色失败', 'backend_unsupported')
        }

        return apiOk({
          cwd: cwdCheck.canonicalRoot,
          updated: Array.isArray(res.applied) ? res.applied.length : 0,
          skipped: Array.isArray(res.failed) ? res.failed.length : 0,
        })
      } catch (err) {
        return safeUnexpectedError(err, '保存标签颜色失败')
      }
    },

    async reportAttention(req: WorkspaceAttentionRequest): Promise<ApiResult<WorkspaceAttentionData>> {
      try {
        if (!isPlainObject(req)) {
          return apiErr('invalid_input', 'workspace.attention 请求体必须是 JSON 对象')
        }
        if (typeof req.windowId !== 'string' || req.windowId.trim().length === 0 || req.windowId.trim().length > 128 || hasInvalidControlChars(req.windowId)) {
          return apiErr('invalid_input', 'workspace.attention 必须提供合法的非空 windowId')
        }
        if (typeof req.visible !== 'boolean') {
          return apiErr('invalid_input', 'workspace.attention 的 visible 字段必须是布尔值')
        }
        if (req.cwd !== null && typeof req.cwd !== 'string') {
          return apiErr('invalid_input', 'workspace.attention 的 cwd 字段必须是字符串或 null')
        }
        if (typeof req.cwd === 'string' && (req.cwd.length > MAX_PATH_ARG_LEN || hasInvalidControlChars(req.cwd) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(req.cwd))) {
          return apiErr('invalid_input', 'workspace.attention 的 cwd 含非法控制字符、越界段或长度超限')
        }

        if (req.cwd === null && !req.visible) {
          await assembly.attention.forget(req.windowId.trim())
        } else {
          await assembly.attention.reportAttention(
            req.windowId.trim(),
            typeof req.cwd === 'string' ? req.cwd.trim() : '',
            req.visible,
          )
        }

        return apiOk({
          activeRoots: assembly.attention.getActiveRoots(),
          maxActiveRoots: assembly.attention.maxActive,
        })
      } catch (err) {
        return safeUnexpectedError(err, '上报工作区视野状态失败')
      }
    },
  }
}
