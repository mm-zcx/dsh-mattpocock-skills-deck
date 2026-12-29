/**
 * src/web/shell/NotificationCenter.tsx —— 同步状态与历史通知中心浮层组件
 *
 * 设计要点：
 *   1. 将「当前实时状态（正常 / 同步中 / 重连中 / 已断开 / 降级）」与「历史事件列表」
 *      拆分成两个视觉与语义都独立的分区，避免用户看到一条旧的降级记录时误以为面板现在仍在降级；
 *   2. 触发按钮为等宽图标钮并配紧凑状态圆点，极窄侧栏（280px）下不撑宽顶栏；
 *   3. 浮层声明 `aria-expanded`、`aria-controls="ms-notif-popover"`，支持 `Escape` 关闭并将焦点交还触发按钮。
 */

import * as React from 'react'

import type { ConnectionStatus } from '../api/client.js'
import type { LocaleCode } from '../inline/shared-prefs.js'
import type { SyncState, WorkspaceNotificationsState } from '../state/store.js'

export interface NotificationCenterProps {
  readonly open: boolean
  readonly locale: LocaleCode
  readonly connectionStatus: ConnectionStatus
  readonly syncState: SyncState
  readonly lastError: string | null
  readonly notifications: WorkspaceNotificationsState
  readonly loading: boolean
  readonly loadError: string | null
  readonly anchorRef: React.RefObject<HTMLDivElement | null>
  readonly triggerRef: React.RefObject<HTMLButtonElement | null>
  readonly onToggle: () => void
  readonly onClose: (restoreFocus: boolean) => void
  readonly onRetrySync: () => void
  readonly onRefreshList: () => void
  readonly onAckAll: () => void
  readonly onAckOne: (id: string) => void
}

function readEventText(item: Record<string, unknown>, locale: LocaleCode): string {
  const candidates = [item.title, item.message, item.summary, item.reason, item.text, item.kind, item.type]
  for (const raw of candidates) {
    if (typeof raw === 'string' && raw.trim()) return raw.trim()
  }
  return locale === 'zh' ? '历史通知记录' : 'Historical notification'
}

function formatEventTime(item: Record<string, unknown>, locale: LocaleCode): string {
  const raw = typeof item.at === 'number'
    ? item.at
    : (typeof item.ts === 'number' ? item.ts : (typeof item.createdAt === 'number' ? item.createdAt : 0))
  if (!raw || !Number.isFinite(raw)) return ''
  try {
    const d = new Date(raw)
    if (Number.isNaN(d.getTime())) return ''
    return d.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
  } catch {
    return ''
  }
}

export function NotificationCenter({
  open,
  locale,
  connectionStatus,
  syncState,
  lastError,
  notifications,
  loading,
  loadError,
  anchorRef,
  triggerRef,
  onToggle,
  onClose,
  onRetrySync,
  onRefreshList,
  onAckAll,
  onAckOne,
}: NotificationCenterProps) {
  const isOffline = connectionStatus === 'disconnected'
  const isReconnecting = connectionStatus === 'reconnecting' || syncState === 'reconnecting'
  const isDegraded = !isOffline && !isReconnecting && syncState === 'degraded'
  const isLoading = !isOffline && !isReconnecting && !isDegraded && syncState === 'loading'
  const hasCurrentIssue = isOffline || isReconnecting || isDegraded
  const unreadCount = Math.max(0, notifications.unreadCount)

  const currentTone = isDegraded
    ? 'is-danger'
    : (isOffline || isReconnecting ? 'is-warning' : (isLoading ? 'is-info' : 'is-ok'))

  const currentHeading = isOffline
    ? (locale === 'zh' ? '当前状态：已断开连接' : 'Current status: Disconnected')
    : isReconnecting
      ? (locale === 'zh' ? '当前状态：正在重连' : 'Current status: Reconnecting')
      : isDegraded
        ? (locale === 'zh' ? '当前状态：处于降级模式' : 'Current status: Degraded')
        : isLoading
          ? (locale === 'zh' ? '当前状态：正在同步' : 'Current status: Syncing')
          : (locale === 'zh' ? '当前状态：连接正常' : 'Current status: Healthy')

  const currentDetail = isOffline
    ? (locale === 'zh'
        ? '暂时无法连接到本地服务，恢复后会自动重新同步。'
        : 'Unable to reach the local service right now. It will resync automatically when restored.')
    : isReconnecting
      ? (locale === 'zh'
          ? '连接暂时中断，正在自动尝试恢复。'
          : 'Connection was interrupted. Attempting to reconnect automatically.')
      : isDegraded
        ? (locale === 'zh'
            ? (lastError
                ? `当前展示最近一次可用数据，暂未取得最新更新（原因：${lastError}）。`
                : '当前展示最近一次可用数据，暂未取得最新更新。')
            : (lastError
                ? `Showing last available data while live refresh is unavailable (${lastError}).`
                : 'Showing last available data while live refresh is unavailable.'))
        : isLoading
          ? (locale === 'zh' ? '正在拉取当前工作区的最新任务与状态。' : 'Fetching the latest workspace data.')
          : (locale === 'zh'
              ? '当前工作区未处于降级状态，下方列表仅展示已记录的历史事件。'
              : 'This workspace is not currently degraded. Items below are historical events only.')

  const triggerLabel = hasCurrentIssue
    ? (locale === 'zh' ? '状态与通知（当前异常）' : 'Status & notifications (issue active)')
    : unreadCount > 0
      ? (locale === 'zh' ? `状态与通知（${unreadCount} 条未读）` : `Status & notifications (${unreadCount} unread)`)
      : (locale === 'zh' ? '状态与通知' : 'Status & notifications')

  return (
    <div className="ms-notif-anchor" ref={anchorRef}>
      <button
        ref={triggerRef}
        id="ms-notif-popover-btn"
        type="button"
        className={`ms-btn is-icon ms-notif-trigger ${open ? 'is-active' : ''} ${hasCurrentIssue ? 'is-alert' : ''}`}
        data-testid="notif-popover-btn"
        aria-expanded={open}
        aria-controls="ms-notif-popover"
        aria-haspopup="dialog"
        aria-label={triggerLabel}
        title={triggerLabel}
        onClick={onToggle}
      >
        <svg className="ms-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12.2 6.6a4.2 4.2 0 1 0-8.4 0c0 3.2-1.3 4.3-1.3 4.3h11s-1.3-1.1-1.3-4.3Z" />
          <path d="M6.6 13.1a1.5 1.5 0 0 0 2.8 0" />
        </svg>
        {(hasCurrentIssue || unreadCount > 0) && (
          <span
            className={`ms-notif-dot ${hasCurrentIssue ? 'is-alert' : 'is-unread'}`}
            data-testid="notif-badge-dot"
            aria-hidden="true"
          />
        )}
      </button>

      <div
        id="ms-notif-popover"
        className="ms-notif-popover"
        role="dialog"
        aria-labelledby="ms-notif-popover-title"
        aria-label={locale === 'zh' ? '状态与通知中心' : 'Status & notifications'}
        hidden={!open}
        aria-hidden={!open}
        data-testid="notif-popover"
      >
        <div className="ms-prefs-popover-header">
          <span id="ms-notif-popover-title" className="ms-prefs-popover-title">
            {locale === 'zh' ? '状态与通知' : 'Status & Notifications'}
          </span>
          <button
            type="button"
            className="ms-btn is-ghost is-icon ms-popover-close"
            aria-label={locale === 'zh' ? '关闭通知中心' : 'Close notifications'}
            title={locale === 'zh' ? '关闭（Esc）' : 'Close (Esc)'}
            onClick={() => onClose(true)}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>

        <section
          className={`ms-notif-status ${currentTone}`}
          data-testid="notif-current-status"
          data-degraded={isDegraded ? 'true' : 'false'}
          data-connection-status={connectionStatus}
          aria-live="polite"
        >
          <div className="ms-notif-status-head">
            <span className="ms-sync-dot" aria-hidden="true" />
            <strong>{currentHeading}</strong>
          </div>
          <p className="ms-notif-status-desc">{currentDetail}</p>
          {hasCurrentIssue && (
            <div className="ms-notif-status-actions">
              <button
                type="button"
                className="ms-btn"
                data-testid="notif-retry-sync-btn"
                onClick={onRetrySync}
              >
                {locale === 'zh' ? '立即重试' : 'Retry now'}
              </button>
            </div>
          )}
        </section>

        <section className="ms-notif-history" data-testid="notif-history-section">
          <div className="ms-notif-history-head">
            <span className="ms-notif-section-title">
              {locale === 'zh' ? '历史事件' : 'History'}
              {unreadCount > 0 ? ` (${unreadCount})` : ''}
            </span>
            <div className="ms-notif-history-actions">
              <button
                type="button"
                className="ms-btn is-ghost"
                data-testid="notif-refresh-btn"
                disabled={loading}
                onClick={onRefreshList}
              >
                {loading ? (locale === 'zh' ? '加载中…' : 'Loading…') : (locale === 'zh' ? '刷新' : 'Refresh')}
              </button>
              <button
                type="button"
                className="ms-btn is-ghost"
                data-testid="notif-ack-all-btn"
                disabled={unreadCount === 0}
                onClick={onAckAll}
              >
                {locale === 'zh' ? '全部已读' : 'Mark all read'}
              </button>
            </div>
          </div>

          {loadError && (
            <div className="ms-notif-load-error" role="alert">
              {locale === 'zh' ? `历史记录读取失败：${loadError}` : `Failed to load history: ${loadError}`}
            </div>
          )}

          {notifications.items.length === 0 ? (
            <div className="ms-notif-empty" data-testid="notif-empty">
              {locale === 'zh' ? '暂无历史通知记录' : 'No historical notifications'}
            </div>
          ) : (
            <ul className="ms-notif-list" data-testid="notif-list">
              {notifications.items.map((item, idx) => {
                const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `notif-${idx}`
                const isRead = Boolean(item.read)
                const timeText = formatEventTime(item, locale)
                const eventText = readEventText(item, locale)
                return (
                  <li key={id} className={`ms-notif-item ${isRead ? 'is-read' : 'is-unread'}`}>
                    <div className="ms-notif-item-main">
                      <span className="ms-notif-item-text">{eventText}</span>
                      <div className="ms-notif-item-meta">
                        <span className="ms-notif-kind-tag">
                          {locale === 'zh' ? '历史' : 'Past'}
                        </span>
                        {timeText && <span>{timeText}</span>}
                        {!isRead && (
                          <span className="ms-notif-unread-tag">
                            {locale === 'zh' ? '未读' : 'Unread'}
                          </span>
                        )}
                      </div>
                    </div>
                    {!isRead && (
                      <button
                        type="button"
                        className="ms-btn is-ghost"
                        aria-label={locale === 'zh' ? '标记此条为已读' : 'Mark notification read'}
                        onClick={() => onAckOne(id)}
                      >
                        {locale === 'zh' ? '已读' : 'Read'}
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  )
}
