/**
 * src/web/features/map-v2/MapProfileHeader.tsx —— 探索地图 / 规格容器档案头与折叠式馈送状态条
 *
 * 所有计数（总数 / 可接 / 在办 / 被挡 / 已完成）100% 直接读取 `model.counts` / `model.profile`，
 * 身份色由双模语义属性 `[data-container-kind="map"|"spec"]` 驱动（移除覆写暗色补丁的内联颜色）。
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
  const [feedDetailsOpen, setFeedDetailsOpen] = React.useState(false)
  const isSpec = profile.kind === 'spec'
  const badgeText = formatBadgeText(profile)
  const kindText = tr(isSpec ? 'type.spec' : 'type.map')

  const segmentsText = profile.feedSegments
    .map((seg) => tr(seg.key, seg.params))
    .filter(Boolean)
    .join(' · ')

  const showRetry = Boolean(feedErrorMessage || feed.state === 'failed' || feedPartial)
  const hasFeedAlert = Boolean(liveSyncing || feedErrorMessage || feed.state === 'failed' || feedPartial || feed.capped)

  return (
    <section
      className={`ms-pixel-card ms-map-header ${isSpec ? 'is-spec' : 'is-map'}${archived ? ' is-archived' : ''}`}
      data-testid="map-v2-profile-header"
      data-container-kind={profile.kind}
      data-archived={archived ? '1' : '0'}
    >
      <div className="ms-pixel-card-hd ms-map-header-top">
        <div className="ms-map-header-meta">
          <span
            className={`ms-pixel-badge ${isSpec ? 'is-spec' : 'is-map'}`}
            data-testid="map-v2-kind-badge"
            data-container-kind={profile.kind}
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

        <div className="ms-map-header-actions">
          {!archived && (
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid="map-v2-container-action-btn"
              onClick={onTriggerContainerAction}
            >
              {containerActionLabel}
            </button>
          )}
          <button
            type="button"
            className={`ms-btn${archived ? ' is-primary' : ''}`}
            data-testid="map-v2-container-archive-btn"
            title={tr('map.archiveTitle')}
            onClick={onOpenContainerArchive}
          >
            {tr('map.archive')}
          </button>
          {hasSourceUrl && (
            <button
              type="button"
              className="ms-btn is-ghost"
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
        title={profile.title || badgeText}
      >
        {profile.title || badgeText}
      </h2>

      {profile.hasDestination ? (
        <p className="ms-muted-text ms-map-destination" data-testid="map-v2-destination">
          {profile.destination}
        </p>
      ) : (
        profile.kind === 'map' && (
          <p className="ms-muted-text ms-map-destination is-empty" data-testid="map-v2-destination-empty">
            {tr('list.noDest')}
          </p>
        )
      )}

      {/* 合并 5 枚统计胶囊与紧凑进度条 */}
      <div className="ms-map-metrics-block">
        <div className="ms-map-counts" data-testid="map-v2-counts">
          <span className="ms-pixel-chip" data-testid="map-v2-count-total">
            {locale === 'zh' ? `总计 ${counts.total}` : `Total ${counts.total}`}
          </span>
          <span className="ms-pixel-chip is-ready" data-testid="map-v2-count-ready">
            {tr('map.grpTakeable', { n: counts.ready })}
          </span>
          <span className="ms-pixel-chip" data-testid="map-v2-count-doing">
            {tr('map.grpClaimed', { n: counts.doing })}
          </span>
          <span className="ms-pixel-chip is-blocked" data-testid="map-v2-count-blocked">
            {tr('map.grpBlocked', { n: counts.blocked })}
          </span>
          <span className="ms-pixel-chip" data-testid="map-v2-count-closed">
            {tr('map.grpClosed', { n: counts.closed })}
          </span>
        </div>

        <div
          className="ms-map-feed-bar"
          data-testid="map-v2-feed-status"
          data-feed-state={feed.state}
          data-feed-source={feedSource}
          data-live-syncing={liveSyncing ? '1' : '0'}
        >
          <span className="ms-pixel-num ms-map-progress-label">{tr('map.progressCap')}</span>
          <div
            className="ms-map-progress-track"
            data-testid="map-v2-progress-track"
            role="progressbar"
            aria-label={tr('map.progressCap')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={profile.progressPercent}
          >
            <div
              className="ms-map-progress-fill"
              data-testid="map-v2-progress-fill"
              style={{ width: `${profile.progressPercent}%` }}
            />
          </div>
          {counts.total > 0 && (
            <span className="ms-pixel-num ms-map-progress-ratio" data-testid="map-v2-progress-ratio">
              {`${counts.closed}/${counts.total}`}
            </span>
          )}
          <span className="ms-pixel-num ms-map-progress-percent" data-testid="map-v2-progress-percent">
            {`${profile.progressPercent}%`}
          </span>
        </div>

        {(segmentsText || hasFeedAlert) && (
          <details
            className="ms-map-feed-details"
            data-testid="map-v2-feed-details"
            open={hasFeedAlert || feedDetailsOpen}
            onToggle={(e) => setFeedDetailsOpen(Boolean((e.currentTarget as HTMLDetailsElement).open))}
          >
            <summary className="ms-map-feed-summary">
              <span>{tr('map.feedDetailsSummary')}</span>
              {liveSyncing && (
                <span className="ms-sync-badge is-loading" data-testid="map-v2-live-syncing">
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
            </summary>

            <div className="ms-map-feed-details-body">
              {segmentsText && (
                <span className="ms-pixel-num ms-map-feed-segments" data-testid="map-v2-feed-segments">
                  {segmentsText}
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
          </details>
        )}
      </div>

      {profile.errorText && (
        <div className="ms-error-card ms-map-profile-error" data-testid="map-v2-profile-error" role="alert">
          {profile.errorText}
        </div>
      )}
    </section>
  )
}
