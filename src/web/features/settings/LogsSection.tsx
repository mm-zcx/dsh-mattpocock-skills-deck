/**
 * src/web/features/settings/LogsSection.tsx —— 诊断日志全流程控制面
 *
 * 严格遵循沙箱约束：
 *   - 导出日志包完全由本地缓存目录落盘，严禁使用 `<a download>`；
 *   - 清理历史日志采用内联二次确认条防误点，默认聚焦「取消」，支持 Escape 取消并回焦触发按钮，严禁调用 window.confirm；
 *   - 常驻 aria-live 反馈区域播报切换、导出、打开目录、复制与清理结果。
 */

import * as React from 'react'

import type { LogsExportData, LogsStatusData } from '../../../shared/api-contract/index.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { LogHealthStrip } from './LogHealthStrip.js'
import { formatBytes, isCancelEscapeKey } from './settings-utils.js'

export type LogsBusyAction = 'status' | 'switch' | 'export' | 'openDir' | 'clear' | null

export interface LogsFeedbackState {
  readonly tone: 'success' | 'warning' | 'danger' | 'info'
  readonly message: string
}

export interface LogsSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly status: LogsStatusData | null
  readonly loading: boolean
  readonly error: string | null
  readonly feedback?: LogsFeedbackState | null
  readonly exportResult: LogsExportData | null
  readonly copyFallbackVisible: boolean
  readonly busyAction: LogsBusyAction
  readonly copyingPath?: boolean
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
  feedback = null,
  exportResult,
  copyFallbackVisible,
  busyAction,
  copyingPath = false,
  onRefreshStatus,
  onToggleSwitch,
  onExportLogs,
  onOpenDir,
  onClearLogs,
  onCopyExportPath,
}: LogsSectionProps) {
  const isZh = locale === 'zh'
  const [confirmingClear, setConfirmingClear] = React.useState(false)
  const clearBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const cancelBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const restoreFocusRef = React.useRef(false)
  const isBusy = busyAction !== null
  const enabled = Boolean(status?.enabled)
  // 当 error 与 feedback 文案相同时仅展示一处 role="alert" 横幅，避免视觉重复与读屏双重播报。
  const showFeedback = Boolean(feedback && (!error || feedback.message !== error))

  React.useEffect(() => {
    if (confirmingClear) {
      cancelBtnRef.current?.focus?.()
    } else if (restoreFocusRef.current) {
      restoreFocusRef.current = false
      clearBtnRef.current?.focus?.()
    }
  }, [confirmingClear])

  const cancelClearConfirm = (restoreFocus: boolean) => {
    if (busyAction === 'clear') return
    restoreFocusRef.current = restoreFocus
    setConfirmingClear(false)
  }

  const handleConfirmClear = async () => {
    if (busyAction === 'clear') return
    const ok = await onClearLogs()
    if (ok) {
      restoreFocusRef.current = false
      setConfirmingClear(false)
    }
  }

  const handleConfirmKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isCancelEscapeKey(e)) {
      e.preventDefault()
      e.stopPropagation()
      cancelClearConfirm(true)
    }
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
          aria-busy={loading || busyAction === 'status'}
          disabled={loading || isBusy}
          onClick={() => void onRefreshStatus()}
        >
          {loading ? tr('cfg.wsLoading') : tr('cfg.wsRefresh')}
        </button>
      </div>

      <p className="ms-muted-text ms-settings-desc">{tr('cfg.dbgDesc')}</p>

      {error && (
        <div className="ms-settings-feedback is-danger" role="alert" data-testid="logs-error">
          {error}
        </div>
      )}

      <div
        className={showFeedback && feedback ? `ms-settings-feedback is-${feedback.tone}` : 'ms-sr-only'}
        role="status"
        aria-live="polite"
        data-testid="logs-feedback"
      >
        {showFeedback && feedback ? feedback.message : ''}
      </div>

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
        <LogHealthStrip locale={locale} tr={tr} summary={status?.logSummary} />
      </div>

      <div className="ms-action-row">
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-busy={busyAction === 'switch'}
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
          aria-busy={busyAction === 'export'}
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
          aria-busy={busyAction === 'openDir'}
          disabled={isBusy}
          onClick={() => void onOpenDir()}
        >
          {busyAction === 'openDir' ? (isZh ? '打开中…' : 'Opening…') : tr('cfg.dbgOpen')}
        </button>

        <button
          ref={clearBtnRef}
          type="button"
          className="ms-btn is-ghost"
          data-testid="logs-clear-btn"
          aria-expanded={confirmingClear}
          disabled={isBusy}
          onClick={() => {
            if (confirmingClear) cancelClearConfirm(false)
            else setConfirmingClear(true)
          }}
        >
          {isZh ? '清理历史日志' : 'Clear History Logs'}
        </button>
      </div>

      {confirmingClear && (
        <div
          className="ms-logs-confirm"
          role="alertdialog"
          aria-labelledby="logs-clear-confirm-title"
          aria-describedby="logs-clear-confirm-desc"
          data-testid="logs-clear-confirm-box"
          onKeyDown={handleConfirmKeyDown}
        >
          <div className="ms-logs-confirm-title" id="logs-clear-confirm-title">
            {isZh ? '确认清理历史诊断日志？' : 'Confirm clearing history logs?'}
          </div>
          <div className="ms-logs-confirm-desc" id="logs-clear-confirm-desc">
            {tr('cfg.dbgClearDesc')}
            {isZh ? ' 按 Esc 可取消。' : ' Press Esc to cancel.'}
          </div>
          <div className="ms-action-row ms-logs-confirm-actions">
            <button
              type="button"
              className="ms-btn is-danger"
              data-testid="logs-clear-confirm-btn"
              aria-busy={busyAction === 'clear'}
              disabled={busyAction === 'clear'}
              onClick={() => void handleConfirmClear()}
            >
              {busyAction === 'clear' ? (isZh ? '清理中…' : 'Clearing…') : tr('cfg.dbgConfirmClear')}
            </button>
            <button
              ref={cancelBtnRef}
              type="button"
              className="ms-btn is-ghost"
              data-testid="logs-clear-cancel-btn"
              disabled={busyAction === 'clear'}
              onClick={() => cancelClearConfirm(true)}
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
              {isZh ? '已保存到诊断日志缓存目录' : 'Saved to Log Cache Directory'}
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
              aria-busy={busyAction === 'openDir'}
              disabled={isBusy}
              onClick={() => void onOpenDir()}
            >
              {busyAction === 'openDir' ? (isZh ? '打开中…' : 'Opening…') : (isZh ? '打开所在目录' : 'Open Folder')}
            </button>
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid="logs-export-copy-btn"
              aria-busy={copyingPath}
              disabled={copyingPath}
              onClick={() => void onCopyExportPath(exportResult.exportPath)}
            >
              {copyingPath ? (isZh ? '复制中…' : 'Copying…') : tr('cfg.dbgCopy')}
            </button>
          </div>

          {copyFallbackVisible && (
            <div className="ms-logs-fallback">
              <span className="ms-logs-fallback-hint" role="status" aria-live="polite">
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
