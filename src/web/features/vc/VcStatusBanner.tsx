/**
 * 原生 Git 顶部状态横幅与全局操作确认卡片。
 * 面向 300px–480px 窄侧栏排版，展示当前分支、HEAD 短哈希、领先/落后计数、进行中状态与预检影响确认。
 */

import { vcText } from './vc-helpers.js'
import type { LocaleCode, VcFirstScreenState, VcPrecheckPreview } from './vc-types.js'

export interface VcStatusBannerProps {
  readonly locale: LocaleCode
  readonly firstScreen: VcFirstScreenState
  readonly loading: boolean
  readonly busy: boolean
  readonly bannerNotice: string | null
  readonly bannerError: string | null
  readonly pendingConfirm: VcPrecheckPreview | null
  readonly onRefresh: () => void
  readonly onClearNotices: () => void
  readonly onConfirmPending: () => void
  readonly onCancelPending: () => void
}

export function VcStatusBanner(props: VcStatusBannerProps) {
  const {
    locale,
    firstScreen,
    loading,
    busy,
    bannerNotice,
    bannerError,
    pendingConfirm,
    onRefresh,
    onClearNotices,
    onConfirmPending,
    onCancelPending,
  } = props

  const totalDirty =
    firstScreen.stagedCount + firstScreen.unstaged.length + firstScreen.untracked.length

  const opFlags: string[] = []
  if (firstScreen.merging) opFlags.push('MERGING')
  if (firstScreen.rebasing) opFlags.push('REBASING')
  if (firstScreen.cherryPicking) opFlags.push('CHERRY-PICK')
  if (firstScreen.reverting) opFlags.push('REVERTING')
  if (firstScreen.bisecting) opFlags.push('BISECTING')

  return (
    <section
      className="ms-vc-banner ms-pixel-card"
      data-testid="vc-status-banner"
      aria-label={vcText(locale, '仓库状态概览', 'Repository status summary')}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '8px 10px',
        border: '1px solid var(--ms-border, #334155)',
        borderRadius: '6px',
        background: 'var(--ms-surface-2, rgba(30, 41, 59, 0.45))',
      }}
    >
      <div
        className="ms-vc-banner-top"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '6px',
          flexWrap: 'wrap',
        }}
      >
        <div
          className="ms-vc-branch-summary"
          style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', minWidth: 0 }}
        >
          <span
            className="ms-pixel-badge ms-vc-branch-badge"
            data-testid="vc-current-branch"
            style={{ fontWeight: 700, overflowWrap: 'anywhere' }}
          >
            {firstScreen.repoKind === 'ready'
              ? firstScreen.branch
              : vcText(locale, '非 Git 仓库', 'Not a Git repo')}
          </span>
          {firstScreen.shortOid ? (
            <code
              className="ms-vc-head-oid"
              data-testid="vc-head-oid"
              style={{ fontSize: '12px', opacity: 0.85 }}
            >
              {firstScreen.shortOid}
            </code>
          ) : null}
          {firstScreen.detached ? (
            <span className="ms-pixel-badge ms-vc-badge-warn">DETACHED</span>
          ) : null}
          {firstScreen.ahead > 0 ? (
            <span className="ms-pixel-badge ms-vc-ahead" data-testid="vc-ahead-badge">
              ↑{firstScreen.ahead}
            </span>
          ) : null}
          {firstScreen.behind > 0 ? (
            <span className="ms-pixel-badge ms-vc-behind" data-testid="vc-behind-badge">
              ↓{firstScreen.behind}
            </span>
          ) : null}
        </div>

        <button
          type="button"
          className="ms-btn ms-vc-refresh-btn"
          data-testid="vc-refresh-btn"
          disabled={loading || busy}
          onClick={onRefresh}
        >
          {loading ? vcText(locale, '刷新中…', 'Refreshing...') : vcText(locale, '刷新', 'Refresh')}
        </button>
      </div>

      {firstScreen.repoKind === 'ready' ? (
        <div
          className="ms-chip-row ms-vc-metrics"
          style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', fontSize: '12px' }}
        >
          <span className="ms-muted-text" data-testid="vc-counts-summary">
            {vcText(
              locale,
              `改动 ${totalDirty}（已暂存 ${firstScreen.stagedCount} / 未暂存 ${firstScreen.unstaged.length} / 未跟踪 ${firstScreen.untracked.length}）`,
              `Changes ${totalDirty} (staged ${firstScreen.stagedCount} / unstaged ${firstScreen.unstaged.length} / untracked ${firstScreen.untracked.length})`,
            )}
          </span>
          {firstScreen.conflictCount > 0 ? (
            <span className="ms-pixel-badge ms-vc-conflict-badge" data-testid="vc-conflict-count">
              {vcText(locale, `冲突 ${firstScreen.conflictCount}`, `Conflicts ${firstScreen.conflictCount}`)}
            </span>
          ) : null}
          {opFlags.map((flag) => (
            <span key={flag} className="ms-pixel-badge ms-vc-op-badge" data-testid={`vc-op-${flag.toLowerCase()}`}>
              {flag}
            </span>
          ))}
        </div>
      ) : null}

      {bannerNotice ? (
        <div
          className="ms-vc-notice"
          data-testid="vc-banner-notice"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '6px',
            fontSize: '12px',
            padding: '4px 8px',
            borderRadius: '4px',
            background: 'var(--ms-success-bg, rgba(16, 185, 129, 0.14))',
          }}
        >
          <span>{bannerNotice}</span>
          <button type="button" className="ms-btn" onClick={onClearNotices}>
            {vcText(locale, '关闭', 'Dismiss')}
          </button>
        </div>
      ) : null}

      {bannerError ? (
        <div
          className="ms-error-card ms-vc-error"
          data-testid="vc-banner-error"
          role="alert"
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '6px',
            fontSize: '12px',
            padding: '6px 8px',
          }}
        >
          <span style={{ overflowWrap: 'anywhere' }}>{bannerError}</span>
          <button type="button" className="ms-btn" onClick={onClearNotices}>
            {vcText(locale, '关闭', 'Dismiss')}
          </button>
        </div>
      ) : null}

      {pendingConfirm ? (
        <div
          className="ms-vc-confirm-card ms-pixel-card"
          data-testid="vc-confirm-card"
          role="region"
          aria-label={vcText(locale, '操作影响预检确认', 'Precheck impact confirmation')}
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            padding: '8px',
            border: '1px solid var(--ms-warn-border, #d97706)',
            borderRadius: '6px',
            background: 'var(--ms-warn-bg, rgba(245, 158, 11, 0.12))',
          }}
        >
          <strong style={{ fontSize: '13px' }}>{pendingConfirm.title}</strong>
          <div style={{ fontSize: '12px', overflowWrap: 'anywhere' }}>{pendingConfirm.summary}</div>
          {pendingConfirm.command ? (
            <code style={{ fontSize: '11px', overflowWrap: 'anywhere' }}>{pendingConfirm.command}</code>
          ) : null}
          {pendingConfirm.danger ? (
            <div style={{ fontSize: '12px', color: 'var(--ms-danger, #f87171)' }}>
              {vcText(locale, `风险提示：${pendingConfirm.danger}`, `Risk: ${pendingConfirm.danger}`)}
            </div>
          ) : null}
          {pendingConfirm.recovery ? (
            <div className="ms-muted-text" style={{ fontSize: '11px' }}>
              {vcText(locale, `恢复说明：${pendingConfirm.recovery}`, `Recovery: ${pendingConfirm.recovery}`)}
            </div>
          ) : null}
          <div className="ms-action-row" style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="ms-btn ms-vc-btn-primary"
              data-testid="vc-confirm-execute-btn"
              disabled={busy}
              onClick={onConfirmPending}
            >
              {vcText(locale, '确认执行', 'Confirm & Execute')}
            </button>
            <button
              type="button"
              className="ms-btn"
              data-testid="vc-confirm-cancel-btn"
              disabled={busy}
              onClick={onCancelPending}
            >
              {vcText(locale, '取消', 'Cancel')}
            </button>
          </div>
        </div>
      ) : null}
    </section>
  )
}
