/**
 * src/web/features/settings/LogsSection.tsx —— 诊断日志全流程控制面
 *
 * 严格遵循沙箱约束：
 *   - 导出日志包完全由服务端落盘至 `${PLUGIN_DATA}/cache/logs/`，严禁使用 `<a download>`；
 *   - 清理历史日志采用内联二次确认条防误点，不依赖被禁用的 window.confirm。
 */

import * as React from 'react'

import type { LogsExportData, LogsStatusData } from '../../../shared/api-contract/index.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { formatBytes } from './settings-utils.js'

export type LogsBusyAction = 'status' | 'switch' | 'export' | 'openDir' | 'clear' | null

export interface LogsSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly status: LogsStatusData | null
  readonly loading: boolean
  readonly error: string | null
  readonly exportResult: LogsExportData | null
  readonly copyFallbackVisible: boolean
  readonly busyAction: LogsBusyAction
  readonly onRefreshStatus: () => Promise<void>
  readonly onToggleSwitch: () => Promise<void>
  readonly onExportLogs: () => Promise<void>
  readonly onOpenDir: () => Promise<void>
  readonly onClearLogs: () => Promise<boolean>
  readonly onCopyExportPath: (targetPath: string) => Promise<void>
}

export function LogsSection({
  locale,
  tr,
  status,
  loading,
  error,
  exportResult,
  copyFallbackVisible,
  busyAction,
  onRefreshStatus,
  onToggleSwitch,
  onExportLogs,
  onOpenDir,
  onClearLogs,
  onCopyExportPath,
}: LogsSectionProps) {
  const isZh = locale === 'zh'
  const [confirmingClear, setConfirmingClear] = React.useState(false)
  const isBusy = busyAction !== null
  const enabled = Boolean(status?.enabled)

  const handleConfirmClear = async () => {
    const ok = await onClearLogs()
    if (ok) setConfirmingClear(false)
  }

  return (
    <section
      className="ms-pixel-card"
      aria-label={tr('cfg.dbgTitle')}
      data-testid="logs-section"
    >
      <div className="ms-pixel-card-hd">
        <span className={`ms-pixel-badge ${enabled ? 'is-ready' : ''}`}>
          {tr('cfg.dbgTitle')}
        </span>
        <button
          type="button"
          className="ms-btn"
          data-testid="logs-refresh-btn"
          disabled={loading || isBusy}
          onClick={() => void onRefreshStatus()}
        >
          {loading ? tr('cfg.wsLoading') : tr('cfg.wsRefresh')}
        </button>
      </div>

      <p className="ms-muted-text ms-settings-desc">{tr('cfg.dbgDesc')}</p>

      {error && (
        <div className="ms-muted-text ms-settings-error" role="alert">
          {error}
        </div>
      )}

      <div className="ms-logs-box" data-testid="logs-status-card">
        <div className="ms-chip-row ms-settings-chips">
          <span className={`ms-pixel-chip ${enabled ? 'is-ready' : ''}`} data-testid="logs-switch-state">
            {enabled ? tr('cfg.dbgSwitchOn') : tr('cfg.dbgSwitchOff')}
          </span>
          <span className="ms-pixel-chip" data-testid="logs-level">
            {isZh ? '级别' : 'Level'}: {status?.level ?? '--'}
          </span>
          <span className="ms-pixel-chip" data-testid="logs-file-count">
            {isZh ? '文件数' : 'Files'}: {status ? status.fileCount : '--'}
          </span>
        </div>
        <div className="ms-logs-dir-row">
          <span className="ms-logs-dir-label">
            {isZh ? '日志目录：' : 'Log directory: '}
          </span>
          <span className="ms-logs-path" data-testid="logs-dir-path">
            {status?.logDir ?? '--'}
          </span>
        </div>
      </div>

      <div className="ms-action-row">
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          className={`ms-btn ${enabled ? 'is-active' : ''}`}
          data-testid="logs-switch-btn"
          disabled={isBusy}
          onClick={() => void onToggleSwitch()}
        >
          {busyAction === 'switch'
            ? (isZh ? '切换中…' : 'Switching…')
            : (isZh ? `详细诊断日志：${enabled ? '开' : '关'}` : `Detailed Logs: ${enabled ? 'ON' : 'OFF'}`)}
        </button>

        <button
          type="button"
          className="ms-btn is-primary"
          data-testid="logs-export-btn"
          disabled={isBusy}
          onClick={() => void onExportLogs()}
        >
          {busyAction === 'export'
            ? (isZh ? '导出中…' : 'Exporting…')
            : (isZh ? '导出诊断日志包' : 'Export Diagnostic Bundle')}
        </button>

        <button
          type="button"
          className="ms-btn"
          data-testid="logs-open-dir-btn"
          disabled={isBusy}
          onClick={() => void onOpenDir()}
        >
          {tr('cfg.dbgOpen')}
        </button>

        <button
          type="button"
          className="ms-btn is-ghost"
          data-testid="logs-clear-btn"
          disabled={isBusy}
          onClick={() => setConfirmingClear((prev) => !prev)}
        >
          {isZh ? '清理历史日志' : 'Clear History Logs'}
        </button>
      </div>

      {confirmingClear && (
        <div className="ms-logs-confirm" role="alertdialog" data-testid="logs-clear-confirm-box">
          <div className="ms-logs-confirm-title">
            {isZh ? '确认清理历史诊断日志？' : 'Confirm clearing history logs?'}
          </div>
          <div className="ms-logs-confirm-desc">{tr('cfg.dbgClearDesc')}</div>
          <div className="ms-action-row ms-logs-confirm-actions">
            <button
              type="button"
              className="ms-btn is-danger"
              data-testid="logs-clear-confirm-btn"
              disabled={busyAction === 'clear'}
              onClick={() => void handleConfirmClear()}
            >
              {busyAction === 'clear' ? (isZh ? '清理中…' : 'Clearing…') : tr('cfg.dbgConfirmClear')}
            </button>
            <button
              type="button"
              className="ms-btn is-ghost"
              data-testid="logs-clear-cancel-btn"
              disabled={busyAction === 'clear'}
              onClick={() => setConfirmingClear(false)}
            >
              {isZh ? '取消' : 'Cancel'}
            </button>
          </div>
        </div>
      )}

      {exportResult && (
        <div className="ms-logs-box" data-testid="logs-export-result">
          <div className="ms-pixel-card-hd">
            <span className="ms-pixel-badge is-ready">
              {isZh ? '已落盘至服务端缓存目录' : 'Saved to Server Cache'}
            </span>
            <span className="ms-pixel-num" data-testid="logs-export-size">
              {formatBytes(exportResult.sizeBytes)} ({exportResult.sizeBytes} B)
            </span>
          </div>

          <div className="ms-logs-path" data-testid="logs-export-path">
            {exportResult.exportPath}
          </div>

          <div className="ms-action-row ms-logs-export-actions">
            <button
              type="button"
              className="ms-btn"
              data-testid="logs-export-open-dir-btn"
              disabled={isBusy}
              onClick={() => void onOpenDir()}
            >
              {isZh ? '打开所在目录' : 'Open Folder'}
            </button>
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid="logs-export-copy-btn"
              onClick={() => void onCopyExportPath(exportResult.exportPath)}
            >
              {tr('cfg.dbgCopy')}
            </button>
          </div>

          {copyFallbackVisible && (
            <div className="ms-logs-fallback">
              <span className="ms-logs-fallback-hint">
                {isZh
                  ? '当前环境不支持直接写入剪贴板，请手动选中下方路径复制：'
                  : 'Clipboard write unavailable; please copy the path below manually:'}
              </span>
              <input
                type="text"
                readOnly
                className="ms-logs-readonly-input"
                value={exportResult.exportPath}
                aria-label={isZh ? '导出日志包路径' : 'Exported log bundle path'}
                data-testid="logs-export-fallback-input"
                onFocus={(e) => e.currentTarget.select()}
              />
            </div>
          )}
        </div>
      )}
    </section>
  )
}
