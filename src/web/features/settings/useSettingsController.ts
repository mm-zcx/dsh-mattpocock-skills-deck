/**
 * src/web/features/settings/useSettingsController.ts —— 设置、模板与诊断日志页签状态编排 Hook
 *
 * 约定：
 *   - 诊断日志、模板保存/恢复与单键偏好写入均配备同步 ref 防连点锁，防止同一事件循环内重复发起请求；
 *   - 诊断日志开关切换严格以宿主返回值对齐，失败或宿主拒收时回滚至切换前状态并保留错误原因；
 *   - 清理历史日志同时检查外层请求 ok 与宿主返回值 data.ok，避免假成功误关确认条。
 */

import * as React from 'react'

import type { LogsExportData, LogsStatusData } from '../../../shared/api-contract/index.js'
import type { PromptTemplateId } from '../../generated/prompt-data.js'
import { PREF_KEY_LOCALE } from '../../inline/shared-prefs.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import type { LogsBusyAction, LogsFeedbackState } from './LogsSection.js'
import {
  buildTemplateResetPatch,
  copyTextSafely,
  extractTemplatesMap,
} from './settings-utils.js'

export interface TemplateActionResult {
  readonly ok: boolean
  readonly error?: string
}

export interface PrefsFeedbackState {
  readonly tone: 'success' | 'danger' | 'info'
  readonly message: string
}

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
  const [busyPrefKeys, setBusyPrefKeys] = React.useState<ReadonlyArray<string>>([])
  const [refreshingPrefs, setRefreshingPrefs] = React.useState(false)
  const [prefsFeedback, setPrefsFeedback] = React.useState<PrefsFeedbackState | null>(null)

  const [settings, setSettings] = React.useState<Record<string, unknown> | null>(null)
  const [settingsLoading, setSettingsLoading] = React.useState(true)
  const [settingsError, setSettingsError] = React.useState<string | null>(null)
  const [savingTplId, setSavingTplId] = React.useState<string | null>(null)

  const [logsStatus, setLogsStatus] = React.useState<LogsStatusData | null>(null)
  const [logsLoading, setLogsLoading] = React.useState(true)
  const [logsError, setLogsError] = React.useState<string | null>(null)
  const [logsFeedback, setLogsFeedback] = React.useState<LogsFeedbackState | null>(null)
  const [logsBusyAction, setLogsBusyAction] = React.useState<LogsBusyAction>(null)
  const [copyingPath, setCopyingPath] = React.useState(false)
  const [exportResult, setExportResult] = React.useState<LogsExportData | null>(null)
  const [copyFallbackVisible, setCopyFallbackVisible] = React.useState(false)

  const mountedRef = React.useRef(true)
  const busyPrefKeysRef = React.useRef(new Set<string>())
  const refreshingPrefsRef = React.useRef(false)
  const savingTplRef = React.useRef<string | null>(null)
  const logsBusyRef = React.useRef<LogsBusyAction>(null)
  const copyingPathRef = React.useRef(false)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const setLogsBusy = React.useCallback((next: LogsBusyAction) => {
    logsBusyRef.current = next
    if (mountedRef.current) setLogsBusyAction(next)
  }, [])

  const failLogsAction = (detail: string, toastMsg: string, feedbackMsg = detail) => {
    setLogsError(detail)
    setLogsFeedback({ tone: 'danger', message: feedbackMsg })
    flashToast(toastMsg)
  }

  const loadSettings = React.useCallback(async (opts?: { preserveError?: boolean }) => {
    setSettingsLoading(true)
    if (!opts?.preserveError) setSettingsError(null)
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

  const loadLogsStatus = React.useCallback(async (opts?: { preserveError?: boolean }) => {
    setLogsLoading(true)
    if (!opts?.preserveError) setLogsError(null)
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
    // 按偏好键独立加同步锁：阻止同键连点，同时允许同一时刻并发修改不同偏好项。
    if (busyPrefKeysRef.current.has(key)) return
    busyPrefKeysRef.current.add(key)
    setBusyPrefKeys(Array.from(busyPrefKeysRef.current))
    const ok = await sync.updatePref(key, value)
    busyPrefKeysRef.current.delete(key)
    if (!mountedRef.current) return
    setBusyPrefKeys(Array.from(busyPrefKeysRef.current))
    if (ok) {
      const nextZh = key === PREF_KEY_LOCALE ? value === 'zh' : isZh
      const msg = nextZh ? '共享偏好已保存' : 'Preference saved'
      setPrefsFeedback({ tone: 'success', message: msg })
      flashToast(msg)
    } else {
      const msg = isZh ? '偏好保存失败，已保持原值，请重试' : 'Failed to save preference; previous value kept'
      setPrefsFeedback({ tone: 'danger', message: msg })
      flashToast(msg)
    }
  }

  const handleRefreshPrefs = async () => {
    if (refreshingPrefsRef.current) return
    refreshingPrefsRef.current = true
    setRefreshingPrefs(true)
    const res = await api.call('/api/v1/prefs.get', undefined, { workspaceScoped: false, domain: 'prefs' })
    refreshingPrefsRef.current = false
    if (!mountedRef.current) return
    setRefreshingPrefs(false)
    if (res.ok) {
      store.applyPrefsEntries(res.data.prefs)
      const msg = isZh ? '已刷新共享偏好' : 'Preferences reloaded'
      setPrefsFeedback({ tone: 'success', message: msg })
      flashToast(msg)
    } else {
      setPrefsFeedback({ tone: 'danger', message: res.error.message })
      flashToast(res.error.message)
    }
  }

  const handleSaveTemplate = async (id: PromptTemplateId, nextText: string): Promise<TemplateActionResult> => {
    if (savingTplRef.current !== null) return { ok: false }
    savingTplRef.current = id
    setSavingTplId(id)
    setSettingsError(null)
    const res = await api.call(
      '/api/v1/settings.set',
      { patch: { templates: { [id]: nextText } } },
      { workspaceScoped: false, domain: 'settings-set' },
    )
    savingTplRef.current = null
    if (!mountedRef.current) return { ok: false }
    setSavingTplId(null)
    if (res.ok) {
      setSettings(res.data.settings)
      flashToast(isZh ? `模板 ${id} 覆盖已保存` : `Saved override for ${id}`)
      return { ok: true }
    }
    const reason = res.error.message || (isZh ? '保存失败，请重试' : 'Save failed, please retry')
    flashToast(reason)
    return { ok: false, error: reason }
  }

  const handleResetTemplate = async (id: PromptTemplateId): Promise<TemplateActionResult> => {
    if (savingTplRef.current !== null) return { ok: false }
    savingTplRef.current = id
    setSavingTplId(id)
    setSettingsError(null)
    const resetPatch = buildTemplateResetPatch(id, extractTemplatesMap(settings))
    const res = await api.call(
      '/api/v1/settings.set',
      { patch: { templates: resetPatch } },
      { workspaceScoped: false, domain: 'settings-set' },
    )
    savingTplRef.current = null
    if (!mountedRef.current) return { ok: false }
    setSavingTplId(null)
    if (res.ok) {
      setSettings(res.data.settings)
      flashToast(isZh ? `模板 ${id} 已恢复默认` : `Reset ${id} to default`)
      return { ok: true }
    }
    const reason = res.error.message || (isZh ? '恢复默认失败，请重试' : 'Reset failed, please retry')
    flashToast(reason)
    return { ok: false, error: reason }
  }

  const handleToggleLogsSwitch = async () => {
    if (logsBusyRef.current !== null) return
    const prevStatus = logsStatus
    const nextEnabled = !prevStatus?.enabled
    setLogsBusy('switch')
    setLogsError(null)
    setLogsFeedback({ tone: 'info', message: isZh ? '正在切换详细诊断日志开关…' : 'Switching detailed logs…' })
    const res = await api.call('/api/v1/logs.switch.set', { enabled: nextEnabled }, { workspaceScoped: false, domain: 'logs-switch' })
    if (!mountedRef.current) return
    setLogsBusy(null)
    if (!res.ok) {
      // 请求失败时明确回滚至切换前快照，避免界面显示与宿主实际状态脱节。
      setLogsStatus(prevStatus)
      const baseFail = tr('cfg.dbgSwitchFail')
      const detail = res.error.message && !baseFail.includes(res.error.message)
        ? `${baseFail}：${res.error.message}`
        : baseFail
      failLogsAction(detail, baseFail)
      return
    }
    if (res.data.ok === false) {
      setLogsStatus(prevStatus)
      const reason = isZh
        ? `${tr('cfg.dbgSwitchFail')}（宿主未接受此次开关变更）`
        : `${tr('cfg.dbgSwitchFail')} (host rejected the switch change)`
      failLogsAction(reason, tr('cfg.dbgSwitchFail'))
      void loadLogsStatus({ preserveError: true })
      return
    }
    const effective = res.data.enabled
    setLogsStatus((prev) => (prev
      ? { ...prev, enabled: effective, level: effective ? 'debug' : 'info' }
      : { enabled: effective, level: effective ? 'debug' : 'info', logDir: '', fileCount: 0 }))
    if (effective !== nextEnabled) {
      const mismatchMsg = isZh
        ? `已按宿主实际状态对齐：当前详细诊断日志为「${effective ? '开' : '关'}」。`
        : `Aligned with host state: detailed logs are currently ${effective ? 'ON' : 'OFF'}.`
      // 状态对齐属于非阻断警告，仅写入 logsFeedback 播报，避免与 logsError 重复渲染双横幅。
      setLogsError(null)
      setLogsFeedback({ tone: 'warning', message: mismatchMsg })
      flashToast(mismatchMsg)
      void loadLogsStatus({ preserveError: true })
      void loadSettings({ preserveError: true })
      return
    }
    const toastMsg = effective ? tr('cfg.dbgSwitchOnToast') : tr('cfg.dbgSwitchOffToast')
    setLogsFeedback({ tone: 'success', message: toastMsg })
    flashToast(toastMsg)
    void loadLogsStatus()
    void loadSettings()
  }

  const handleExportLogs = async () => {
    if (logsBusyRef.current !== null) return
    setLogsBusy('export')
    setLogsError(null)
    setCopyFallbackVisible(false)
    setLogsFeedback({ tone: 'info', message: isZh ? '正在生成诊断日志包…' : 'Exporting diagnostic log bundle…' })
    const res = await api.call('/api/v1/logs.export', activeCwd ? { cwd: activeCwd } : {}, { workspaceScoped: false, domain: 'logs-export' })
    if (!mountedRef.current) return
    setLogsBusy(null)
    if (res.ok) {
      setExportResult(res.data)
      const okMsg = tr('cfg.dbgExportOk', { file: res.data.exportPath })
      setLogsFeedback({ tone: 'success', message: okMsg })
      flashToast(okMsg)
      void loadLogsStatus()
    } else {
      failLogsAction(res.error.message || tr('cfg.dbgExportFail'), tr('cfg.dbgExportFail'), tr('cfg.dbgExportFail'))
    }
  }

  const handleOpenLogsDir = async () => {
    if (logsBusyRef.current !== null) return
    setLogsBusy('openDir')
    setLogsError(null)
    setLogsFeedback({ tone: 'info', message: isZh ? '正在打开日志目录…' : 'Opening log directory…' })
    const res = await api.call('/api/v1/logs.openDir', undefined, { workspaceScoped: false, domain: 'logs-open-dir' })
    if (!mountedRef.current) return
    setLogsBusy(null)
    if (res.ok) {
      const msg = res.data.opened
        ? tr('cfg.dbgOpenedDir')
        : (isZh ? `无法自动拉起系统文件夹，请手动打开目录：${res.data.dirPath}` : `Could not open folder automatically. Directory: ${res.data.dirPath}`)
      setLogsFeedback({ tone: res.data.opened ? 'success' : 'warning', message: msg })
      flashToast(msg)
    } else {
      failLogsAction(res.error.message || tr('cfg.dbgOpenDirFail'), tr('cfg.dbgOpenDirFail'), tr('cfg.dbgOpenDirFail'))
    }
  }

  const handleClearLogs = async (): Promise<boolean> => {
    if (logsBusyRef.current !== null) return false
    setLogsBusy('clear')
    setLogsError(null)
    setLogsFeedback({ tone: 'info', message: isZh ? '正在清理历史诊断日志…' : 'Clearing history logs…' })
    const res = await api.call('/api/v1/logs.clear', {}, { workspaceScoped: false, domain: 'logs-clear' })
    if (!mountedRef.current) return false
    setLogsBusy(null)
    if (!res.ok) {
      failLogsAction(res.error.message || tr('cfg.dbgClearFail'), tr('cfg.dbgClearFail'), tr('cfg.dbgClearFail'))
      return false
    }
    if (!res.data.ok) {
      const failMsg = isZh ? `${tr('cfg.dbgClearFail')}（宿主未完成清理操作）` : `${tr('cfg.dbgClearFail')} (host did not complete clearing)`
      failLogsAction(failMsg, tr('cfg.dbgClearFail'))
      return false
    }
    setExportResult(null)
    setCopyFallbackVisible(false)
    const msg = res.data.removed > 0
      ? (isZh ? `已清理 ${res.data.removed} 个历史日志文件` : `Cleared ${res.data.removed} log files`)
      : tr('cfg.dbgClearEmpty')
    setLogsFeedback({ tone: 'success', message: msg })
    flashToast(msg)
    void loadLogsStatus()
    return true
  }

  const handleCopyExportPath = async (targetPath: string) => {
    if (copyingPathRef.current) return
    copyingPathRef.current = true
    setCopyingPath(true)
    const res = await copyTextSafely(targetPath)
    copyingPathRef.current = false
    if (!mountedRef.current) return
    setCopyingPath(false)
    if (res.copied) {
      setCopyFallbackVisible(false)
      const msg = tr('cfg.dbgCopied')
      setLogsFeedback({ tone: 'success', message: msg })
      flashToast(msg)
    } else {
      setCopyFallbackVisible(true)
      const msg = isZh ? '当前环境无法直接复制，请从下方只读输入框手动复制路径' : 'Copy path from the readonly input field below'
      setLogsFeedback({ tone: 'warning', message: msg })
      flashToast(msg)
    }
  }

  return {
    busyPrefKeys,
    refreshingPrefs,
    prefsFeedback,
    settings,
    settingsLoading,
    settingsError,
    savingTplId,
    logsStatus,
    logsLoading,
    logsError,
    logsFeedback,
    logsBusyAction,
    copyingPath,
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
