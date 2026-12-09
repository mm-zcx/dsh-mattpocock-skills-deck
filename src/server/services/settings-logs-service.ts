// src/server/services/settings-logs-service.ts —— 域 6：本机设置、共享 UI 偏好（ui-prefs.json）与诊断日志服务。

import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import {
  apiErr,
  apiOk,
  type ApiResult,
  type LogsExportData,
  type LogsExportRequest,
  type LogsOpenDirData,
  type LogsStatusData,
  type PrefsGetData,
  type PrefsRemoveRequest,
  type PrefsSetRequest,
  type SettingsGetData,
  type SettingsSetData,
  type SettingsSetRequest,
} from '../../shared/api-contract/index.js'
import type { SidecarAssembly } from '../assembly.js'
import {
  assertPathInsideRoot,
  isPlainObject,
  mapHostErrorToApiErr,
  safeUnexpectedError,
  SharedUiPrefsStore,
} from './shared.js'

export interface SettingsLogsServiceOptions {
  /** 可选覆盖打开日志目录的桌面动作（主要供自动化测试拦截 OS 弹窗）。 */
  openLogDir?: (dirPath: string) => Promise<{ opened: boolean }>
}

export interface SettingsLogsService {
  getSettings(): Promise<ApiResult<SettingsGetData>>
  setSettings(req: SettingsSetRequest): Promise<ApiResult<SettingsSetData>>
  getPrefs(): Promise<ApiResult<PrefsGetData>>
  setPrefs(req: PrefsSetRequest): Promise<ApiResult<PrefsGetData>>
  removePrefs(req: PrefsRemoveRequest): Promise<ApiResult<PrefsGetData>>
  logsStatus(): Promise<ApiResult<LogsStatusData>>
  logsExport(req: LogsExportRequest): Promise<ApiResult<LogsExportData>>
  logsOpenDir(): Promise<ApiResult<LogsOpenDirData>>
}

const DEFAULT_SETTINGS_DOC: Record<string, unknown> = {
  version: 1,
  ui: {},
  workspaces: {},
  debug: { enabled: false },
  templates: {},
}

export function createSettingsLogsService(
  assembly: SidecarAssembly,
  options: SettingsLogsServiceOptions = {},
): SettingsLogsService {
  const prefsStore = new SharedUiPrefsStore(assembly.ports.env.dataDir)

  function getLogDir(): string {
    return path.join(assembly.ports.env.cacheDir, 'logs')
  }

  return {
    async getSettings(): Promise<ApiResult<SettingsGetData>> {
      try {
        const res = await assembly.settings.handleGetSettings() as {
          ok?: boolean
          value?: unknown
          error?: { kind?: string }
        } | null

        if (res && res.ok === true && isPlainObject(res.value)) {
          return apiOk({ settings: { ...res.value } })
        }

        if (res && res.error?.kind === 'absent') {
          return apiOk({ settings: { ...DEFAULT_SETTINGS_DOC } })
        }

        return mapHostErrorToApiErr(res, '读取本机设置失败')
      } catch (err) {
        return safeUnexpectedError(err, '读取本机设置失败')
      }
    },

    async setSettings(req: SettingsSetRequest): Promise<ApiResult<SettingsSetData>> {
      if (!isPlainObject(req) || !isPlainObject(req.patch)) {
        return apiErr('invalid_input', 'patch 必须是普通键值对象')
      }

      try {
        const res = await assembly.settings.handleSetSettings({ patch: req.patch }) as {
          ok?: boolean
          value?: unknown
        } | null

        if (!res || res.ok !== true) {
          return mapHostErrorToApiErr(res, '保存本机设置失败')
        }

        const nextSettings = isPlainObject(res.value) ? { ...res.value } : { ...req.patch }
        return apiOk({ settings: nextSettings })
      } catch (err) {
        return safeUnexpectedError(err, '保存本机设置失败')
      }
    },

    async getPrefs(): Promise<ApiResult<PrefsGetData>> {
      try {
        const prefs = await prefsStore.getAll()
        return apiOk({ prefs })
      } catch (err) {
        return safeUnexpectedError(err, '读取共享 UI 偏好失败')
      }
    },

    async setPrefs(req: PrefsSetRequest): Promise<ApiResult<PrefsGetData>> {
      if (!isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }
      if (typeof req.key !== 'string' || req.key.trim().length === 0 || req.key.length > 256) {
        return apiErr('invalid_input', 'prefs.key 必须是非空且不超过 256 字符的字符串')
      }
      if (typeof req.value !== 'string') {
        return apiErr('invalid_input', 'prefs.value 必须是字符串')
      }

      try {
        const prefs = await prefsStore.set(req.key.trim(), req.value)
        return apiOk({ prefs })
      } catch (err) {
        return safeUnexpectedError(err, '写入共享 UI 偏好失败')
      }
    },

    async removePrefs(req: PrefsRemoveRequest): Promise<ApiResult<PrefsGetData>> {
      if (!isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }
      if (typeof req.key !== 'string' || req.key.trim().length === 0 || req.key.length > 256) {
        return apiErr('invalid_input', 'prefs.key 必须是非空且不超过 256 字符的字符串')
      }

      try {
        const prefs = await prefsStore.remove(req.key.trim())
        return apiOk({ prefs })
      } catch (err) {
        return safeUnexpectedError(err, '删除共享 UI 偏好失败')
      }
    },

    async logsStatus(): Promise<ApiResult<LogsStatusData>> {
      try {
        const logDir = getLogDir()
        let fileCount = 0
        try {
          const entries = await fsp.readdir(logDir, { withFileTypes: true })
          fileCount = entries.filter((e) => e.isFile()).length
        } catch {
          fileCount = 0
        }

        let enabled = assembly.logger.isEnabled('debug')
        try {
          const sw = await assembly.logger.getSwitchState?.() as { effective?: boolean; enabled?: boolean } | null
          if (sw && typeof sw.effective === 'boolean') enabled = sw.effective
          else if (sw && typeof sw.enabled === 'boolean') enabled = sw.enabled
        } catch {
          // 维持 isEnabled('debug') 判定
        }

        return apiOk({
          enabled,
          level: enabled ? 'debug' : 'info',
          logDir,
          fileCount,
        })
      } catch (err) {
        return safeUnexpectedError(err, '读取诊断日志状态失败')
      }
    },

    async logsExport(req: LogsExportRequest): Promise<ApiResult<LogsExportData>> {
      if (req !== undefined && !isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }

      try {
        const logDir = getLogDir()
        await fsp.mkdir(logDir, { recursive: true })

        let exportedPath = ''
        let exportedBytes = 0
        let exportText = ''

        try {
          const raw = await assembly.logger.handleLogExport?.({}) as Record<string, unknown> | undefined
          if (raw && raw.ok === true) {
            if (typeof raw.path === 'string' && raw.path.trim()) {
              const inside = assertPathInsideRoot(assembly.ports.env.cacheDir, raw.path)
              if (inside.ok) {
                exportedPath = inside.resolved
                exportedBytes = Number(raw.bytes ?? 0)
              }
            }
            if (typeof raw.text === 'string') {
              exportText = raw.text
            }
          }
        } catch {
          // 导出接口异常时兜底生成诊断摘要文件
        }

        if (!exportedPath) {
          const fileName = `sidecar-diagnostic-export-${Date.now()}.txt`
          const targetPath = path.join(logDir, fileName)
          const bodyText = exportText || [
            `# MattSkillsDeck Sidecar Diagnostic Export`,
            `generatedAt: ${new Date().toISOString()}`,
            `instanceId: ${assembly.instanceId}`,
            `pluginVersion: ${assembly.ports.env.pluginVersion}`,
            `nodeVersion: ${assembly.runtime.nodeVersion}`,
            `sqliteAvailable: ${String(assembly.runtime.sqliteAvailable)}`,
            `activeRoots: ${JSON.stringify(assembly.attention.getActiveRoots())}`,
            `gateStats: ${JSON.stringify(assembly.hostAccess.getGateStats())}`,
          ].join('\n')

          await fsp.writeFile(targetPath, bodyText, 'utf8')
          const stat = await fsp.stat(targetPath)
          exportedPath = targetPath
          exportedBytes = stat.size
        } else if (exportedBytes <= 0) {
          try {
            const stat = await fsp.stat(exportedPath)
            exportedBytes = stat.size
          } catch {
            exportedBytes = Buffer.byteLength(exportText, 'utf8')
          }
        }

        return apiOk({
          exportPath: exportedPath,
          sizeBytes: exportedBytes,
        })
      } catch (err) {
        return safeUnexpectedError(err, '导出诊断日志失败')
      }
    },

    async logsOpenDir(): Promise<ApiResult<LogsOpenDirData>> {
      try {
        const logDir = getLogDir()
        await fsp.mkdir(logDir, { recursive: true })

        if (typeof options.openLogDir === 'function') {
          const custom = await options.openLogDir(logDir)
          return apiOk({ opened: custom.opened === true, dirPath: logDir })
        }

        const res = await assembly.platform.openFolder(logDir)
        return apiOk({
          opened: res?.ok === true,
          dirPath: logDir,
        })
      } catch (err) {
        return safeUnexpectedError(err, '打开日志目录失败')
      }
    },
  }
}
