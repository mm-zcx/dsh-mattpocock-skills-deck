/**
 * src/web/features/settings/useSettingsController.ts —— 设置、模板与诊断日志页签状态编排 Hook
 */

import * as React from 'react'

import type { LogsExportData, LogsStatusData } from '../../../shared/api-contract/index.js'
import type { PromptTemplateId } from '../../generated/prompt-data.js'
import { PREF_KEY_LOCALE } from '../../inline/shared-prefs.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import type { LogsBusyAction } from './LogsSection.js'
import {
  buildTemplateResetPatch,
  copyTextSafely,
  extractTemplatesMap,
} from './settings-utils.js'

export function useSettingsController({
  store,
  api,
  sync,
  locale,
  tr,
  activeCwd,
  flashToast,
}: Pick<FeatureTabProps, 'store' | 'api' | 'sync' | 'locale' | 'tr' | 'activeCwd' | 'flashToast'>) {
  const isZh = locale === 'zh'
  const [busyPrefKey, setBusyPrefKey] = React.useState<string | null>(null)
  const [refreshingPrefs, setRefreshingPrefs] = React.useState(false)

  const [settings, setSettings] = React.useState<Record<string, unknown> | null>(null)
  const [settingsLoading, setSettingsLoading] = React.useState(true)
  const [settingsError, setSettingsError] = React.useState<string | null>(null)
  const [savingTplId, setSavingTplId] = React.useState<string | null>(null)

  const [logsStatus, setLogsStatus] = React.useState<LogsStatusData | null>(null)
  const [logsLoading, setLogsLoading] = React.useState(true)
  const [logsError, setLogsError] = React.useState<string | null>(null)
  const [logsBusyAction, setLogsBusyAction] = React.useState<LogsBusyAction>(null)
  const [exportResult, setExportResult] = React.useState<LogsExportData | null>(null)
  const [copyFallbackVisible, setCopyFallbackVisible] = React.useState(false)

  const mountedRef = React.useRef(true)
  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadSettings = React.useCallback(async () => {
    setSettingsLoading(true)
    setSettingsError(null)
    const res = await api.call('/api/v1/settings.get', undefined, {
      workspaceScoped: false,
      domain: 'settings-get',
      abortPreviousInDomain: true,
    })
    if (!mountedRef.current) return
    setSettingsLoading(false)
    if (res.ok) setSettings(res.data.settings)
    else setSettingsError(res.error.message)
  }, [api])

  const loadLogsStatus = React.useCallback(async () => {
    setLogsLoading(true)
    setLogsError(null)
    const res = await api.call('/api/v1/logs.status', undefined, {
      workspaceScoped: false,
      domain: 'logs-status',
      abortPreviousInDomain: true,
    })
    if (!mountedRef.current) return
    setLogsLoading(false)
    if (res.ok) setLogsStatus(res.data)
    else setLogsError(res.error.message)
  }, [api])

  React.useEffect(() => {
    void loadSettings()
    void loadLogsStatus()
  }, [loadSettings, loadLogsStatus])

  const handleUpdatePref = async (key: string, value: string) => {
    setBusyPrefKey(key)
    const ok = await sync.updatePref(key, value)
    if (!mountedRef.current) return
    setBusyPrefKey(null)
    if (ok) {
      const nextZh = key === PREF_KEY_LOCALE ? value === 'zh' : isZh
      flashToast(nextZh ? '共享偏好已保存' : 'Preference saved')
    } else {
      flashToast(isZh ? '偏好保存失败，请重试' : 'Failed to save preference')
    }
  }

  const handleRefreshPrefs = async () => {
    setRefreshingPrefs(true)
    const res = await api.call('/api/v1/prefs.get', undefined, { workspaceScoped: false, domain: 'prefs' })
    if (!mountedRef.current) return
    setRefreshingPrefs(false)
    if (res.ok) {
      store.applyPrefsEntries(res.data.prefs)
      flashToast(isZh ? '已刷新共享偏好' : 'Preferences reloaded')
    } else {
      flashToast(res.error.message)
    }
  }

  const handleSaveTemplate = async (id: PromptTemplateId, nextText: string): Promise<boolean> => {
    setSavingTplId(id)
    setSettingsError(null)
    const res = await api.call(
      '/api/v1/settings.set',
      { patch: { templates: { [id]: nextText } } },
      { workspaceScoped: false, domain: 'settings-set' },
    )
    if (!mountedRef.current) return false
    setSavingTplId(null)
    if (res.ok) {
      setSettings(res.data.settings)
      flashToast(isZh ? `模板 ${id} 覆盖已保存` : `Saved override for ${id}`)
      return true
    }
    setSettingsError(res.error.message)
    flashToast(res.error.message)
    return false
  }

  const handleResetTemplate = async (id: PromptTemplateId): Promise<boolean> => {
    setSavingTplId(id)
    setSettingsError(null)
    const resetPatch = buildTemplateResetPatch(id, extractTemplatesMap(settings))
    const res = await api.call(
      '/api/v1/settings.set',
      { patch: { templates: resetPatch } },
      { workspaceScoped: false, domain: 'settings-set' },
    )
    if (!mountedRef.current) return false
    setSavingTplId(null)
    if (res.ok) {
      setSettings(res.data.settings)
      flashToast(isZh ? `模板 ${id} 已恢复默认` : `Reset ${id} to default`)
      return true
    }
    setSettingsError(res.error.message)
    flashToast(res.error.message)
    return false
  }

  const handleToggleLogsSwitch = async () => {
    const nextEnabled = !logsStatus?.enabled
    setLogsBusyAction('switch')
    setLogsError(null)
    const res = await api.call('/api/v1/logs.switch.set', { enabled: nextEnabled }, { workspaceScoped: false, domain: 'logs-switch' })
    if (!mountedRef.current) return
    setLogsBusyAction(null)
    if (res.ok) {
      const effective = res.data.enabled
      setLogsStatus((prev) => (prev
        ? { ...prev, enabled: effective, level: effective ? 'debug' : 'info' }
        : { enabled: effective, level: effective ? 'debug' : 'info', logDir: '', fileCount: 0 }))
      flashToast(effective ? tr('cfg.dbgSwitchOnToast') : tr('cfg.dbgSwitchOffToast'))
      void loadLogsStatus()
      void loadSettings()
    } else {
      setLogsError(res.error.message)
      flashToast(tr('cfg.dbgSwitchFail'))
    }
  }

  const handleExportLogs = async () => {
    setLogsBusyAction('export')
    setLogsError(null)
    setCopyFallbackVisible(false)
    const res = await api.call('/api/v1/logs.export', activeCwd ? { cwd: activeCwd } : {}, { workspaceScoped: false, domain: 'logs-export' })
    if (!mountedRef.current) return
    setLogsBusyAction(null)
    if (res.ok) {
      setExportResult(res.data)
      flashToast(tr('cfg.dbgExportOk', { file: res.data.exportPath }))
      void loadLogsStatus()
    } else {
      setLogsError(res.error.message)
      flashToast(tr('cfg.dbgExportFail'))
    }
  }

  const handleOpenLogsDir = async () => {
    setLogsBusyAction('openDir')
    setLogsError(null)
    const res = await api.call('/api/v1/logs.openDir', undefined, { workspaceScoped: false, domain: 'logs-open-dir' })
    if (!mountedRef.current) return
    setLogsBusyAction(null)
    if (res.ok) {
      flashToast(res.data.opened ? tr('cfg.dbgOpenedDir') : (isZh ? `目录路径：${res.data.dirPath}` : `Directory: ${res.data.dirPath}`))
    } else {
      setLogsError(res.error.message)
      flashToast(tr('cfg.dbgOpenDirFail'))
    }
  }

  const handleClearLogs = async (): Promise<boolean> => {
    setLogsBusyAction('clear')
    setLogsError(null)
    const res = await api.call('/api/v1/logs.clear', {}, { workspaceScoped: false, domain: 'logs-clear' })
    if (!mountedRef.current) return false
    setLogsBusyAction(null)
    if (res.ok) {
      setExportResult(null)
      setCopyFallbackVisible(false)
      flashToast(
        res.data.removed > 0
          ? (isZh ? `已清理 ${res.data.removed} 个历史日志文件` : `Cleared ${res.data.removed} log files`)
          : tr('cfg.dbgClearEmpty'),
      )
      void loadLogsStatus()
      return true
    }
    setLogsError(res.error.message)
    flashToast(tr('cfg.dbgClearFail'))
    return false
  }

  const handleCopyExportPath = async (targetPath: string) => {
    const res = await copyTextSafely(targetPath)
    if (!mountedRef.current) return
    if (res.copied) {
      setCopyFallbackVisible(false)
      flashToast(tr('cfg.dbgCopied'))
    } else {
      setCopyFallbackVisible(true)
      flashToast(isZh ? '请手动从下方输入框复制路径' : 'Copy path from the input field below')
    }
  }

  return {
    busyPrefKey,
    refreshingPrefs,
    settings,
    settingsLoading,
    settingsError,
    savingTplId,
    logsStatus,
    logsLoading,
    logsError,
    logsBusyAction,
    exportResult,
    copyFallbackVisible,
    loadSettings,
    loadLogsStatus,
    handleUpdatePref,
    handleRefreshPrefs,
    handleSaveTemplate,
    handleResetTemplate,
    handleToggleLogsSwitch,
    handleExportLogs,
    handleOpenLogsDir,
    handleClearLogs,
    handleCopyExportPath,
  }
}
