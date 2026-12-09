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

const INFO_BOX_STYLE: React.CSSProperties = {
  padding: 8,
  borderRadius: 6,
  border: '1px solid var(--ms-border)',
  background: 'var(--ms-bg)',
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  fontSize: 11.5,
}

const PATH_TEXT_STYLE: React.CSSProperties = {
  fontFamily: 'var(--ms-font-mono)',
  fontSize: 11,
  color: 'var(--ms-code-fg)',
  wordBreak: 'break-all',
}

const CONFIRM_BOX_STYLE: React.CSSProperties = {
  marginTop: 6,
  padding: 8,
  borderRadius: 6,
  border: '1px solid var(--ms-danger)',
  background: 'var(--ms-bg)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
}

const READONLY_INPUT_STYLE: React.CSSProperties = {
  width: '100%',
  minWidth: 0,
  height: 26,
  padding: '0 7px',
  borderRadius: 6,
  border: '1px solid var(--ms-card-border)',
  background: 'var(--ms-muted)',
  color: 'var(--ms-fg)',
  fontFamily: 'var(--ms-font-mono)',
  fontSize: 11,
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

      <p className="ms-muted-text" style={{ margin: '2px 0' }}>
        {tr('cfg.dbgDesc')}
      </p>

      {error && (
        <div className="ms-muted-text" role="alert" style={{ color: 'var(--ms-danger)' }}>
          {error}
        </div>
      )}

      <div style={INFO_BOX_STYLE} data-testid="logs-status-card">
        <div className="ms-chip-row" style={{ marginTop: 0 }}>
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
        <div>
          <span style={{ color: 'var(--ms-muted-fg)' }}>
            {isZh ? '日志目录：' : 'Log directory: '}
          </span>
          <span style={PATH_TEXT_STYLE} data-testid="logs-dir-path">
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
          className="ms-btn is-active"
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
          className="ms-btn"
          data-testid="logs-clear-btn"
          disabled={isBusy}
          onClick={() => setConfirmingClear((prev) => !prev)}
        >
          {isZh ? '清理历史日志' : 'Clear History Logs'}
        </button>
      </div>

      {confirmingClear && (
        <div style={CONFIRM_BOX_STYLE} role="alertdialog" data-testid="logs-clear-confirm-box">
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--ms-danger)' }}>
            {isZh ? '确认清理历史诊断日志？' : 'Confirm clearing history logs?'}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--ms-muted-fg)' }}>
            {tr('cfg.dbgClearDesc')}
          </div>
          <div className="ms-action-row" style={{ marginTop: 0 }}>
            <button
              type="button"
              className="ms-btn"
              style={{ borderColor: 'var(--ms-danger)', color: 'var(--ms-danger)' }}
              data-testid="logs-clear-confirm-btn"
              disabled={busyAction === 'clear'}
              onClick={() => void handleConfirmClear()}
            >
              {busyAction === 'clear' ? (isZh ? '清理中…' : 'Clearing…') : tr('cfg.dbgConfirmClear')}
            </button>
            <button
              type="button"
              className="ms-btn"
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
        <div style={INFO_BOX_STYLE} data-testid="logs-export-result">
          <div className="ms-pixel-card-hd">
            <span className="ms-pixel-badge is-ready">
              {isZh ? '已落盘至服务端缓存目录' : 'Saved to Server Cache'}
            </span>
            <span className="ms-pixel-num" data-testid="logs-export-size">
              {formatBytes(exportResult.sizeBytes)} ({exportResult.sizeBytes} B)
            </span>
          </div>

          <div style={PATH_TEXT_STYLE} data-testid="logs-export-path">
            {exportResult.exportPath}
          </div>

          <div className="ms-action-row" style={{ marginTop: 2 }}>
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
              className="ms-btn is-active"
              data-testid="logs-export-copy-btn"
              onClick={() => void onCopyExportPath(exportResult.exportPath)}
            >
              {tr('cfg.dbgCopy')}
            </button>
          </div>

          {copyFallbackVisible && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
              <span style={{ fontSize: 11, color: 'var(--ms-warning)' }}>
                {isZh
                  ? '当前环境不支持直接写入剪贴板，请手动选中下方路径复制：'
                  : 'Clipboard write unavailable; please copy the path below manually:'}
              </span>
              <input
                type="text"
                readOnly
                value={exportResult.exportPath}
                aria-label={isZh ? '导出日志包路径' : 'Exported log bundle path'}
                data-testid="logs-export-fallback-input"
                style={READONLY_INPUT_STYLE}
                onFocus={(e) => e.currentTarget.select()}
              />
            </div>
          )}
        </div>
      )}
    </section>
  )
}
