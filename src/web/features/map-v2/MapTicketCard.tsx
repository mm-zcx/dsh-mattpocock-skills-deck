/**
 * src/web/features/map-v2/MapTicketCard.tsx —— 探索地图 V2 纯 CSS 子票卡片（动作收敛 + 焦橙阻塞语义）
 *
 * 零 JS 测量约定：严禁调用几何读取或写回元素尺寸；
 * 所有宽度适配、状态色阶与多列网格排版完全由语义类名与 Design Token 驱动。
 */

import * as React from 'react'

import { normalizeColor } from '../../../shared/label-color/src/colors.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import { CardMoreMenu } from '../../shared/CardMoreMenu.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { IssueCardProps, TicketCardFacts } from './model/index.js'

export interface MapTicketCardProps {
  readonly card: IssueCardProps
  readonly facts: TicketCardFacts
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly lit: boolean
  readonly litPhase?: 'a' | 'b'
  readonly onLitEnd?: (cardId: string | null, phase: 'a' | 'b') => void
  readonly onFocusBlocker?: (blockerCardId: string | null, targetLabel?: string) => void
}

function resolveTagColorHex(
  rawColor: string | undefined,
  colorOf: Record<string, string> | null | undefined,
  label: string,
): string {
  const direct = normalizeColor(rawColor)
  if (direct) return `#${direct}`
  const mapped = colorOf ? normalizeColor(colorOf[label]) : null
  return mapped ? `#${mapped}` : 'var(--ms-primary)'
}

export function MapTicketCard({
  card,
  facts,
  locale,
  tr,
  lit,
  litPhase,
  onLitEnd,
  onFocusBlocker,
}: MapTicketCardProps) {
  const isClosed = Boolean(card.closed)
  const actionDisabled = Boolean(card.actionGate?.disabled)
  const actionTip = card.actionGate?.tip || ''
  const actionLabel = tr(`card.act.${card.action || 'execute'}`)
  const rowKey = facts.rowKey || facts.noText.replace(/^#/, '') || 'item'
  const fullTitle = card.title || card.noText || ''
  const blockedTargetId = card.blockedBy?.cardId ?? null
  const blocksTargetId = card.blocksChip?.cardId ?? null
  const blockedRefNo = card.blockedBy?.no ? `#${card.blockedBy.no}` : ''
  const blocksRefNo = card.blocksChip?.no ? `#${card.blocksChip.no}` : ''
  const blockedLabelFull = card.blockedBy
    ? `${tr('card.blockedSeal', { n: blockedRefNo })}${card.blockedBy.title ? ` ${card.blockedBy.title}` : ''}`
    : ''
  const blocksLabelFull = card.blocksChip
    ? `${tr('card.blockerIs')} ${blocksRefNo}${card.blocksChip.title ? ` ${card.blocksChip.title}` : ''}`
    : ''

  const statusBadgeClass = isClosed
    ? 'ms-pixel-badge'
    : facts.status === 'ready'
      ? 'ms-pixel-badge is-ready'
      : facts.status === 'doing'
        ? 'ms-pixel-badge is-spec'
        : 'ms-pixel-badge is-blocked'

  const statusText = isClosed
    ? tr('card.closedSeal')
    : facts.status === 'ready'
      ? tr('card.pickReady')
      : facts.status === 'doing'
        ? tr('card.doing')
        : tr('card.blockedCount')

  const moreItems = [
    {
      id: 'new-session',
      label: tr('card.newSession'),
      testId: `map-v2-card-new-${rowKey}`,
      disabled: actionDisabled,
      title: actionTip || tr('card.newSession'),
      onClick: () => {
        if (!actionDisabled) card.onNew?.()
      },
    },
    {
      id: 'copy-link',
      label: tr('card.copyLink'),
      testId: `map-v2-card-copy-${rowKey}`,
      onClick: () => card.onCopy?.(),
    },
    {
      id: 'open-source',
      label: tr('card.openLink'),
      testId: `map-v2-card-open-source-${rowKey}`,
      onClick: () => card.onOpen?.(),
    },
  ]

  return (
    <article
      id={card.cardId ?? undefined}
      tabIndex={-1}
      className={`ms-pixel-card ms-map-card is-${facts.status}${isClosed ? ' is-closed' : ''}${lit ? ` is-lit is-lit-${litPhase || 'a'}` : ''}`}
      data-testid={`map-v2-card-${rowKey}`}
      data-ticket-key={rowKey}
      data-ticket-status={facts.status}
      data-ticket-action={card.action || 'execute'}
      data-lit={lit ? '1' : '0'}
      data-lit-phase={lit ? (litPhase || 'a') : undefined}
      onAnimationEnd={(e) => {
        if (lit && e.currentTarget === e.target) {
          onLitEnd?.(card.cardId ?? null, litPhase || 'a')
        }
      }}
    >
      <div className="ms-pixel-card-hd ms-map-card-hd">
        <div className="ms-map-card-hd-leading">
          {card.noText && (
            <span className="ms-pixel-num ms-map-card-no" data-testid={`map-v2-card-no-${rowKey}`}>
              {card.noText}
            </span>
          )}
          {card.bugCorner && (
            <span className="ms-pixel-chip is-bug" data-testid={`map-v2-card-bug-${rowKey}`}>
              {tr('card.bug')}
            </span>
          )}
          <span className={statusBadgeClass} data-testid={`map-v2-card-status-${rowKey}`}>
            {statusText}
          </span>
        </div>

        <div className="ms-map-card-hd-trailing">
          {card.claimedBy && (
            <span
              className="ms-pixel-chip ms-map-claimed-chip"
              data-testid={`map-v2-card-claimed-${rowKey}`}
              title={tr('card.claimedBy', { n: card.claimedBy })}
            >
              <span className="ms-map-ellipsis-text">{tr('card.claimedBy', { n: card.claimedBy })}</span>
            </span>
          )}
          {card.updatedText && (
            <span className="ms-pixel-num">
              {tr('card.updated', { n: card.updatedText })}
            </span>
          )}
        </div>
      </div>

      <button
        type="button"
        className="ms-pixel-card-title ms-map-card-title-btn"
        data-testid={`map-v2-card-open-${rowKey}`}
        title={fullTitle}
        onClick={() => card.onCard?.()}
      >
        {fullTitle}
      </button>

      {Array.isArray(card.tags) && card.tags.length > 0 && (
        <div className="ms-map-card-tags">
          {card.tags.map((tag, idx) => {
            const labelText = tag.text || ''
            if (!labelText) return null
            const dotColor = resolveTagColorHex(tag.color, card.colorOf, labelText)
            return (
              <span key={`${labelText}-${idx}`} className="ms-pixel-chip ms-map-tag" title={labelText}>
                <span
                  className="ms-label-dot"
                  aria-hidden="true"
                  style={{ background: dotColor }}
                />
                <span className="ms-map-tag-text">{labelText}</span>
              </span>
            )
          })}
        </div>
      )}

      {card.blockedBy && (
        <button
          type="button"
          className="ms-pixel-chip is-blocked ms-map-blocked-seal"
          data-testid={`map-v2-card-blocked-${rowKey}`}
          disabled={!blockedTargetId}
          title={blockedTargetId
            ? `${blockedLabelFull}${locale === 'zh' ? '（点击定位）' : ' (Click to locate)'}`
            : `${blockedLabelFull}${locale === 'zh' ? '（不在当前列表）' : ' (Outside current wall)'}`}
          aria-label={blockedTargetId
            ? (locale === 'zh' ? `${blockedLabelFull}，点击定位到阻塞源` : `${blockedLabelFull}, click to focus blocker`)
            : blockedLabelFull}
          onClick={() => onFocusBlocker?.(blockedTargetId, blockedRefNo)}
        >
          <span className="ms-map-chip-prefix">{tr('card.blockedSeal', { n: blockedRefNo })}</span>
          {card.blockedBy.title && (
            <span className="ms-map-ellipsis-text">
              {card.blockedBy.title}
            </span>
          )}
        </button>
      )}

      {card.blocksChip && (
        blocksTargetId ? (
          <button
            type="button"
            className="ms-pixel-chip ms-map-blocks-chip is-interactive"
            data-testid={`map-v2-card-blocks-${rowKey}`}
            title={`${blocksLabelFull}${locale === 'zh' ? '（点击定位）' : ' (Click to locate)'}`}
            aria-label={locale === 'zh' ? `${blocksLabelFull}，点击定位到被阻塞工单` : `${blocksLabelFull}, click to focus blocked ticket`}
            onClick={() => onFocusBlocker?.(blocksTargetId, blocksRefNo)}
          >
            <span className="ms-map-chip-prefix">{tr('card.blockerIs')}</span>
            <span className="ms-map-chip-prefix">{blocksRefNo}</span>
            {card.blocksChip.title && (
              <span className="ms-map-ellipsis-text">
                {card.blocksChip.title}
              </span>
            )}
          </button>
        ) : (
          <div
            className="ms-pixel-chip ms-map-blocks-chip"
            data-testid={`map-v2-card-blocks-${rowKey}`}
            title={blocksLabelFull}
          >
            <span className="ms-map-chip-prefix">{tr('card.blockerIs')}</span>
            <span className="ms-map-chip-prefix">{blocksRefNo}</span>
            {card.blocksChip.title && (
              <span className="ms-map-ellipsis-text">
                {card.blocksChip.title}
              </span>
            )}
          </div>
        )
      )}

      <div className="ms-map-card-actions">
        <button
          type="button"
          className="ms-btn is-primary ms-map-card-btn-main"
          data-testid={`map-v2-card-main-${rowKey}`}
          disabled={actionDisabled}
          aria-disabled={actionDisabled ? 'true' : undefined}
          title={actionTip || actionLabel}
          onClick={() => {
            if (!actionDisabled) card.onMain?.()
          }}
        >
          {actionLabel}
        </button>

        <button
          type="button"
          className="ms-btn is-ghost ms-map-card-btn-detail"
          data-testid={`map-v2-card-detail-${rowKey}`}
          onClick={() => card.onCard?.()}
        >
          {tr('card.detail')}
        </button>

        <CardMoreMenu
          items={moreItems}
          testId={`map-v2-card-more-${rowKey}`}
          ariaLabel={tr('card.moreActions')}
        />
      </div>
    </article>
  )
}
