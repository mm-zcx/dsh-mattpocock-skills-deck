/**
 * src/web/features/map-v2/MapProfileHeader.tsx —— 探索地图 / 规格容器档案头与馈送状态条
 *
 * 所有计数（总数 / 可接 / 在办 / 被挡 / 已完成）100% 直接读取 `model.counts` / `model.profile`，
 * 不在视图层另写第二套统计口径；并通过 `data-container-kind="map" | "spec"` 严格区分探索地图紫
 * `#c084fc`（`--ms-map-purple`）与规格蓝 `#1D4ED8`（`--ms-spec-blue`）身份色。
 */

import * as React from 'react'

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { MapProfile, TicketBoardCounts, TicketFeed } from './model/index.js'

export interface MapProfileHeaderProps {
  readonly profile: MapProfile
  readonly counts: TicketBoardCounts
  readonly feed: TicketFeed
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly liveSyncing: boolean
  readonly feedErrorMessage: string
  readonly feedPartial: boolean
  readonly feedSource: string
  readonly containerActionLabel: string
  readonly hasSourceUrl: boolean
  readonly archived?: boolean
  readonly onRetry: () => void
  readonly onOpenContainerArchive: () => void
  readonly onOpenContainerSource: () => void
  readonly onTriggerContainerAction: () => void
}

function formatBadgeText(profile: MapProfile): string {
  if (profile.badgeKey === null || profile.badgeKey === undefined) return ''
  return profile.badgeEffortId
    ? `#${profile.badgeEffortId}/${String(profile.badgeKey)}`
    : `#${String(profile.badgeKey)}`
}

export function MapProfileHeader({
  profile,
  counts,
  feed,
  locale,
  tr,
  liveSyncing,
  feedErrorMessage,
  feedPartial,
  feedSource,
  containerActionLabel,
  hasSourceUrl,
  archived = false,
  onRetry,
  onOpenContainerArchive,
  onOpenContainerSource,
  onTriggerContainerAction,
}: MapProfileHeaderProps) {
  const isSpec = profile.kind === 'spec'
  const accentColor = isSpec ? 'var(--ms-spec-blue, #1D4ED8)' : 'var(--ms-map-purple, #c084fc)'
  const badgeText = formatBadgeText(profile)
  const kindText = tr(isSpec ? 'type.spec' : 'type.map')

  const segmentsText = profile.feedSegments
    .map((seg) => tr(seg.key, seg.params))
    .filter(Boolean)
    .join(' · ')

  const showRetry = Boolean(feedErrorMessage || feed.state === 'failed' || feedPartial)

  return (
    <section
      className={`ms-pixel-card ms-map-header ${isSpec ? 'is-spec' : 'is-map'}${archived ? ' is-archived' : ''}`}
      data-testid="map-v2-profile-header"
      data-container-kind={profile.kind}
      data-archived={archived ? '1' : '0'}
      style={{
        borderColor: archived ? 'var(--ms-border)' : accentColor,
        gap: '8px',
      }}
    >
      <div className="ms-pixel-card-hd ms-map-header-top">
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', minWidth: 0 }}>
          <span
            className={`ms-pixel-badge ${isSpec ? 'is-spec' : 'is-map'}`}
            data-testid="map-v2-kind-badge"
            data-container-kind={profile.kind}
            style={{ borderColor: accentColor, color: accentColor }}
          >
            {kindText}
          </span>
          {badgeText && (
            <span className="ms-pixel-num ms-map-badge-key" data-testid="map-v2-badge-key">
              {badgeText}
            </span>
          )}
          {archived && (
            <span className="ms-pixel-badge is-archived" data-testid="map-v2-archived-badge">
              {locale === 'zh' ? '已归档' : 'Archived'}
            </span>
          )}
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
          {!archived && (
            <button
              type="button"
              className="ms-btn is-active"
              data-testid="map-v2-container-action-btn"
              onClick={onTriggerContainerAction}
            >
              {containerActionLabel}
            </button>
          )}
          <button
            type="button"
            className={`ms-btn${archived ? ' is-active' : ''}`}
            data-testid="map-v2-container-archive-btn"
            title={tr('map.archiveTitle')}
            onClick={onOpenContainerArchive}
          >
            {tr('map.archive')}
          </button>
          {hasSourceUrl && (
            <button
              type="button"
              className="ms-btn"
              data-testid="map-v2-container-open-btn"
              onClick={onOpenContainerSource}
            >
              {tr('card.openLink')}
            </button>
          )}
        </div>
      </div>

      <h2
        className="ms-pixel-card-title ms-map-header-title"
        data-testid="map-v2-profile-title"
        style={{ fontSize: '14px', margin: 0 }}
      >
        {profile.title || badgeText}
      </h2>

      {profile.hasDestination ? (
        <p className="ms-muted-text ms-map-destination" data-testid="map-v2-destination" style={{ margin: 0 }}>
          {profile.destination}
        </p>
      ) : (
        profile.kind === 'map' && (
          <p className="ms-muted-text ms-map-destination is-empty" data-testid="map-v2-destination-empty" style={{ margin: 0 }}>
            {tr('list.noDest')}
          </p>
        )
      )}

      {/* 计数行 100% 源自 model.counts，与卡片墙渲染张数严格一致 */}
      <div
        className="ms-map-counts"
        data-testid="map-v2-counts"
        style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}
      >
        <span className="ms-pixel-chip" data-testid="map-v2-count-total">
          {locale === 'zh' ? `总计 ${counts.total}` : `Total ${counts.total}`}
        </span>
        <span className="ms-pixel-chip is-ready" data-testid="map-v2-count-ready">
          {tr('map.grpTakeable', { n: counts.ready })}
        </span>
        <span className="ms-pixel-chip" data-testid="map-v2-count-doing">
          {tr('map.grpClaimed', { n: counts.doing })}
        </span>
        <span className="ms-pixel-chip is-triage" data-testid="map-v2-count-blocked">
          {tr('map.grpBlocked', { n: counts.blocked })}
        </span>
        <span className="ms-pixel-chip" data-testid="map-v2-count-closed">
          {tr('map.grpClosed', { n: counts.closed })}
        </span>
      </div>

      {/* 进度条 + 馈送状态条 */}
      <div
        className="ms-map-feed-bar"
        data-testid="map-v2-feed-status"
        data-feed-state={feed.state}
        data-feed-source={feedSource}
        data-live-syncing={liveSyncing ? '1' : '0'}
        style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}
      >
        <span className="ms-pixel-num">{tr('map.progressCap')}</span>
        <div
          className="ms-map-progress-track"
          data-testid="map-v2-progress-track"
          style={{
            flex: '1 1 80px',
            height: '6px',
            minWidth: '64px',
            borderRadius: '999px',
            background: 'var(--ms-muted)',
            overflow: 'hidden',
          }}
        >
          <div
            className="ms-map-progress-fill"
            data-testid="map-v2-progress-fill"
            style={{
              width: `${profile.progressPercent}%`,
              height: '100%',
              background: accentColor,
            }}
          />
        </div>
        <span className="ms-pixel-num" data-testid="map-v2-progress-percent">
          {`${profile.progressPercent}%`}
        </span>

        {segmentsText && (
          <span className="ms-pixel-num ms-map-feed-segments" data-testid="map-v2-feed-segments">
            {segmentsText}
          </span>
        )}

        {liveSyncing && (
          <span className="ms-sync-badge" data-testid="map-v2-live-syncing">
            {tr('map.subCountLoading')}
          </span>
        )}

        {feedPartial && !liveSyncing && (
          <span className="ms-sync-badge is-reconnecting" data-testid="map-v2-feed-partial">
            {locale === 'zh' ? '部分/降级数据' : 'Partial / fallback'}
          </span>
        )}

        {feed.capped && (
          <span className="ms-sync-badge is-reconnecting" data-testid="map-v2-feed-capped">
            {tr('map.subCountCapped', { n: 1000 })}
          </span>
        )}

        {feedErrorMessage && (
          <span className="ms-sync-badge is-degraded" data-testid="map-v2-feed-error" role="alert">
            {feedErrorMessage}
          </span>
        )}

        {showRetry && (
          <button
            type="button"
            className="ms-btn"
            data-testid="map-v2-retry-btn"
            onClick={onRetry}
          >
            {tr('map.subCountRetry')}
          </button>
        )}
      </div>

      {profile.errorText && (
        <div className="ms-error-card" data-testid="map-v2-profile-error" role="alert" style={{ padding: '6px 8px' }}>
          {profile.errorText}
        </div>
      )}
    </section>
  )
}
