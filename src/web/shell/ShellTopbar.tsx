/**
 * src/web/shell/ShellTopbar.tsx —— 面板主壳顶栏组件
 *
 * 承载工作区最短唯一后缀下拉、跟随/目录/刷新操作、同步状态徽章，以及互斥的
 * 通知中心与快捷偏好浮层入口。280px–359px 极窄侧栏下通过短标签与图标切换保证零水平溢出。
 */

import * as React from 'react'

import type { WorkspaceSummaryItem } from '../../shared/api-contract/index.js'
import type { ConnectionStatus } from '../api/client.js'
import type { LocaleCode, PaneBarPos, SendMode } from '../inline/shared-prefs.js'
import type { SyncState, WorkspaceFollowMode, WorkspaceNotificationsState } from '../state/store.js'
import { tr } from './i18n.js'
import { NotificationCenter } from './NotificationCenter.js'
import { PrefsPopover } from './PrefsPopover.js'
import { buildWorkspaceDisplayMap } from './workspace-display.js'

export interface ShellTopbarProps {
  readonly locale: LocaleCode
  readonly mode: WorkspaceFollowMode
  readonly activeCwd: string
  readonly selectedWorkspaceValue: string
  readonly hasActiveInList: boolean
  readonly workspaces: ReadonlyArray<WorkspaceSummaryItem>
  readonly connectionStatus: ConnectionStatus
  readonly syncState: SyncState
  readonly lastError: string | null
  readonly notifications: WorkspaceNotificationsState
  readonly notifLoading: boolean
  readonly notifLoadError: string | null
  readonly sendMode: SendMode
  readonly paneBarPos: PaneBarPos
  readonly autoInlineBar: boolean
  readonly notifOpen: boolean
  readonly prefsOpen: boolean
  readonly notifAnchorRef: React.RefObject<HTMLDivElement | null>
  readonly notifTriggerRef: React.RefObject<HTMLButtonElement | null>
  readonly prefsAnchorRef: React.RefObject<HTMLDivElement | null>
  readonly prefsTriggerRef: React.RefObject<HTMLButtonElement | null>
  readonly onSelectWorkspace: (cwd: string) => void
  readonly onFollowHost: () => void
  readonly onPickDir: () => void
  readonly onRefresh: () => void
  readonly onToggleNotif: () => void
  readonly onTogglePrefs: () => void
  readonly onClosePopover: (restoreFocus: boolean) => void
  readonly onRefreshNotifList: () => void
  readonly onAckAllNotifs: () => void
  readonly onAckOneNotif: (id: string) => void
  readonly onToggleSendMode: () => void
  readonly onToggleLocale: () => void
  readonly onCyclePaneBarPos: () => void
  readonly onToggleAutoInlineBar: () => void
  readonly onOpenSettings: () => void
}

export function ShellTopbar(props: ShellTopbarProps) {
  const { locale, activeCwd, hasActiveInList, workspaces, selectedWorkspaceValue, syncState, connectionStatus } = props

  const displayInputs = React.useMemo(() => {
    const base = workspaces.map((ws) => ({ cwd: ws.cwd, name: ws.name }))
    return activeCwd && !hasActiveInList ? [{ cwd: activeCwd, name: null }, ...base] : base
  }, [activeCwd, hasActiveInList, workspaces])
  const displayMap = React.useMemo(() => buildWorkspaceDisplayMap(displayInputs), [displayInputs])
  const selectedDisplay = displayMap.get(selectedWorkspaceValue)

  const syncStatusLabel = connectionStatus === 'reconnecting' || syncState === 'reconnecting'
    ? (locale === 'zh' ? '重连中…' : 'Reconnecting…')
    : connectionStatus === 'disconnected'
      ? (locale === 'zh' ? '已断开' : 'Disconnected')
      : syncState === 'loading'
        ? tr(locale, 'list.refreshing')
        : syncState === 'degraded'
          ? tr(locale, 'list.fallbackMark')
          : (locale === 'zh' ? '已同步' : 'Synced')

  const syncStatusTitle = props.lastError && syncState === 'degraded'
    ? `${syncStatusLabel} — ${props.lastError}`
    : syncStatusLabel

  const followFullLabel = props.mode === 'pinned'
    ? (locale === 'zh' ? '已固定 · 恢复跟随' : 'Pinned · Follow')
    : (locale === 'zh' ? '跟随当前' : 'Following')
  const followShortLabel = props.mode === 'pinned'
    ? (locale === 'zh' ? '跟随' : 'Pin')
    : (locale === 'zh' ? '跟随' : 'Sync')

  return (
    <header className="ms-topbar">
      <select
        className="ms-ws-select"
        aria-label={locale === 'zh' ? '工作区' : 'Workspace'}
        title={selectedDisplay?.fullPath || activeCwd || (locale === 'zh' ? '选择工作区' : 'Select workspace')}
        value={selectedWorkspaceValue}
        onChange={(e) => props.onSelectWorkspace(e.target.value)}
      >
        {workspaces.length === 0 && !activeCwd && (
          <option value="">{locale === 'zh' ? '未选择工作区…' : 'Select workspace…'}</option>
        )}
        {activeCwd && !hasActiveInList && (
          <option value={activeCwd} title={activeCwd}>
            {displayMap.get(activeCwd)?.label ?? activeCwd}
          </option>
        )}
        {workspaces.map((ws) => {
          const entry = displayMap.get(ws.cwd)
          return (
            <option key={ws.cwd} value={ws.cwd} title={entry?.fullPath ?? ws.cwd}>
              {entry?.label ?? ws.name}
            </option>
          )
        })}
      </select>

      <button
        type="button"
        className={`ms-btn ${props.mode === 'pinned' ? 'is-pinned' : 'is-follow'}`}
        data-testid="follow-toggle"
        aria-label={followFullLabel}
        title={followFullLabel}
        onClick={props.onFollowHost}
      >
        <span className="ms-label-full">{followFullLabel}</span>
        <span className="ms-label-short">{followShortLabel}</span>
      </button>

      <button
        type="button"
        className="ms-btn"
        data-testid="pick-dir-btn"
        aria-label={locale === 'zh' ? '切换目录' : 'Switch directory'}
        title={locale === 'zh' ? '切换工作区目录' : 'Switch workspace directory'}
        onClick={props.onPickDir}
      >
        <span className="ms-label-full">{locale === 'zh' ? '切换目录' : 'Dir'}</span>
        <span className="ms-label-short">{locale === 'zh' ? '目录' : 'Dir'}</span>
      </button>

      <span
        className={`ms-sync-badge is-${connectionStatus !== 'connected' ? connectionStatus : syncState}`}
        data-testid="sync-status-badge"
        data-sync-state={syncState}
        role="status"
        aria-live="polite"
        title={syncStatusTitle}
      >
        <span className="ms-sync-dot" aria-hidden="true" />
        <span className="ms-sync-label">{syncStatusLabel}</span>
      </span>

      <button
        type="button"
        className="ms-btn ms-topbar-refresh"
        data-testid="refresh-btn"
        aria-label={tr(locale, 'nav.refresh')}
        title={tr(locale, 'nav.refreshTitle')}
        onClick={props.onRefresh}
      >
        <span className="ms-label-full">{tr(locale, 'nav.refresh')}</span>
        <svg className="ms-ico ms-label-short" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <path d="M13.2 8A5.2 5.2 0 1 1 11.7 4.3" />
          <polyline points="11.8,2.2 12.1,4.6 9.6,4.9" strokeLinejoin="round" />
        </svg>
      </button>

      <NotificationCenter
        open={props.notifOpen}
        locale={locale}
        connectionStatus={connectionStatus}
        syncState={syncState}
        lastError={props.lastError}
        notifications={props.notifications}
        loading={props.notifLoading}
        loadError={props.notifLoadError}
        anchorRef={props.notifAnchorRef}
        triggerRef={props.notifTriggerRef}
        onToggle={props.onToggleNotif}
        onClose={props.onClosePopover}
        onRetrySync={props.onRefresh}
        onRefreshList={props.onRefreshNotifList}
        onAckAll={props.onAckAllNotifs}
        onAckOne={props.onAckOneNotif}
      />

      <PrefsPopover
        open={props.prefsOpen}
        locale={locale}
        sendMode={props.sendMode}
        paneBarPos={props.paneBarPos}
        autoInlineBar={props.autoInlineBar}
        anchorRef={props.prefsAnchorRef}
        triggerRef={props.prefsTriggerRef}
        onToggle={props.onTogglePrefs}
        onClose={props.onClosePopover}
        onToggleSendMode={props.onToggleSendMode}
        onToggleLocale={props.onToggleLocale}
        onCyclePaneBarPos={props.onCyclePaneBarPos}
        onToggleAutoInlineBar={props.onToggleAutoInlineBar}
        onOpenSettings={props.onOpenSettings}
      />
    </header>
  )
}
