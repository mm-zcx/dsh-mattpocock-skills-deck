// src/server/services/settings-logs-service.ts —— 域 6：本机设置、共享 UI 偏好（ui-prefs.json）与诊断日志服务。

import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import {
  apiErr,
  apiOk,
  type ApiResult,
  type LogsBatchData,
  type LogsBatchRequest,
  type LogsClearData,
  type LogsClearRequest,
  type LogsExportData,
  type LogsExportRequest,
  type LogsOpenDirData,
  type LogsStatusData,
  type LogsSwitchSetData,
  type LogsSwitchSetRequest,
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
  logsSwitchSet(req: LogsSwitchSetRequest): Promise<ApiResult<LogsSwitchSetData>>
  logsClear(req: LogsClearRequest): Promise<ApiResult<LogsClearData>>
  logsBatch(req: LogsBatchRequest): Promise<ApiResult<LogsBatchData>>
}

const SENSITIVE_KEY_RE = /(?:token|secret|password|passwd|authorization|cookie|credential|api[-_]?key|private[-_]?key)/i
const SENSITIVE_VAL_RE = /^(?:Bearer\s+\S+|Basic\s+\S+|(?:ghp|gho|ghu|ghs|ghr|glpat)-[A-Za-z0-9_-]{8,}|[0-9a-f]{64})$/i
const ALLOWED_LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error'])

function sanitizeLogScalar(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'boolean' || typeof value === 'number') {
    return typeof value === 'number' && !Number.isFinite(value) ? null : value
  }
  if (typeof value === 'string') {
    if (SENSITIVE_VAL_RE.test(value.trim())) return '[REDACTED]'
    return value.length > 512 ? `${value.slice(0, 512)}…` : value
  }
  if (depth >= 2) return '[Object]'
  if (Array.isArray(value)) {
    return value.slice(0, 32).map((item) => sanitizeLogScalar(item, depth + 1))
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]'
      } else {
        out[k] = sanitizeLogScalar(v, depth + 1)
      }
    }
    return out
  }
  return String(value)
}

function sanitizeLogFields(rawFields: unknown): Record<string, unknown> {
  if (!isPlainObject(rawFields)) return {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(rawFields)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]'
    } else {
      out[k] = sanitizeLogScalar(v, 0)
    }
  }
  return out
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

    async logsSwitchSet(req: LogsSwitchSetRequest): Promise<ApiResult<LogsSwitchSetData>> {
      if (!isPlainObject(req) || typeof req.enabled !== 'boolean') {
        return apiErr('invalid_input', 'enabled 必须是布尔值')
      }

      try {
        if (typeof assembly.logger.handleLogSetSwitch === 'function') {
          const raw = await assembly.logger.handleLogSetSwitch({ enabled: req.enabled })
          const enabled = typeof raw?.enabled === 'boolean' ? raw.enabled : req.enabled
          return apiOk({
            ok: raw?.ok !== false,
            enabled,
          })
        }

        const res = await assembly.settings.handleSetSettings({ patch: { debug: { enabled: req.enabled } } }) as {
          ok?: boolean
        } | null
        if (!res || res.ok !== true) {
          return mapHostErrorToApiErr(res, '切换诊断日志开关失败')
        }
        return apiOk({ ok: true, enabled: req.enabled })
      } catch (err) {
        return safeUnexpectedError(err, '切换诊断日志开关失败')
      }
    },

    async logsClear(req: LogsClearRequest): Promise<ApiResult<LogsClearData>> {
      if (req !== undefined && !isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }

      let dateArg = 'all'
      if (req?.date !== undefined) {
        if (typeof req.date !== 'string') {
          return apiErr('invalid_input', 'date 必须是字符串（YYYY-MM-DD 或 all）')
        }
        const trimmed = req.date.trim()
        if (trimmed !== 'all' && !/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
          return apiErr('invalid_input', 'date 必须是 YYYY-MM-DD 格式日期或 all')
        }
        dateArg = trimmed
      }

      try {
        const logDirCheck = assertPathInsideRoot(assembly.ports.env.cacheDir, getLogDir())
        if (!logDirCheck.ok) return logDirCheck.err

        if (typeof assembly.logger.handleLogClear === 'function') {
          const raw = await assembly.logger.handleLogClear({ date: dateArg })
          return apiOk({
            ok: raw?.ok === true,
            removed: typeof raw?.removed === 'number' && Number.isFinite(raw.removed) ? raw.removed : 0,
          })
        }
        return apiOk({ ok: false, removed: 0 })
      } catch (err) {
        return safeUnexpectedError(err, '清理诊断日志失败')
      }
    },

    async logsBatch(req: LogsBatchRequest): Promise<ApiResult<LogsBatchData>> {
      if (!isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }
      if (!Array.isArray(req.entries)) {
        return apiErr('invalid_input', 'entries 必须是日志条目数组')
      }
      if (
        req.droppedCount !== undefined
        && (typeof req.droppedCount !== 'number' || !Number.isFinite(req.droppedCount) || req.droppedCount < 0)
      ) {
        return apiErr('invalid_input', 'droppedCount 必须是非负数字')
      }

      const sanitizedEntries: Array<{ level: string; event: string; fields: Record<string, unknown> }> = []
      for (const item of req.entries) {
        if (!isPlainObject(item) || typeof item.event !== 'string' || item.event.trim().length === 0) {
          return apiErr('invalid_input', 'entries 中每条日志必须包含非空字符串 event')
        }
        const rawLevel = typeof item.level === 'string' ? item.level.trim().toLowerCase() : 'info'
        const level = ALLOWED_LOG_LEVELS.has(rawLevel) ? rawLevel : 'info'
        sanitizedEntries.push({
          level,
          event: item.event.trim().slice(0, 128),
          fields: sanitizeLogFields(item.fields),
        })
      }

      try {
        const logDirCheck = assertPathInsideRoot(assembly.ports.env.cacheDir, getLogDir())
        if (!logDirCheck.ok) return logDirCheck.err

        if (typeof assembly.logger.handleLogBatch === 'function') {
          const raw = (await assembly.logger.handleLogBatch({
            entries: sanitizedEntries,
            ...(req.droppedCount !== undefined ? { droppedCount: Math.floor(req.droppedCount) } : {}),
          })) as { ok?: unknown; accepted?: unknown } | undefined
          return apiOk({
            ok: raw?.ok !== false,
            accepted: typeof raw?.accepted === 'number' && Number.isFinite(raw.accepted)
              ? raw.accepted
              : sanitizedEntries.length,
          })
        }
        return apiOk({ ok: false, accepted: 0 })
      } catch (err) {
        return safeUnexpectedError(err, '接收批量诊断日志失败')
      }
    },
  }
}
