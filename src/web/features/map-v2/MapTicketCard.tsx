/**
 * src/web/features/map-v2/MapTicketCard.tsx —— 探索地图 V2 纯 CSS 像素子票卡片
 *
 * 零 JS 测量约定：严禁调用 getBoundingClientRect / offsetHeight / clientWidth 或写回 style.height；
 * 所有宽度适配、折行与多列网格排版完全由 `ms-map-card` / `ms-pixel-card` 语义类名驱动。
 */

import * as React from 'react'

import { normalizeColor } from '../../../shared/label-color/src/colors.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { IssueCardProps, TicketCardFacts } from './model/index.js'

export interface MapTicketCardProps {
  readonly card: IssueCardProps
  readonly facts: TicketCardFacts
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly lit: boolean
  readonly onFocusBlocker?: (blockerCardId: string | null) => void
}

function resolveTagColorHex(rawColor: string | undefined, colorOf: Record<string, string> | null | undefined, label: string): string {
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
  onFocusBlocker,
}: MapTicketCardProps) {
  const isClosed = Boolean(card.closed)
  const actionDisabled = Boolean(card.actionGate?.disabled)
  const actionTip = card.actionGate?.tip || ''
  const actionLabel = tr(`card.act.${card.action || 'execute'}`)
  const rowKey = facts.rowKey || facts.noText.replace(/^#/, '') || 'item'

  const statusBadgeClass = isClosed
    ? 'ms-pixel-badge'
    : facts.status === 'ready'
      ? 'ms-pixel-badge is-ready'
      : facts.status === 'doing'
        ? 'ms-pixel-badge is-spec'
        : 'ms-pixel-badge'

  const statusText = isClosed
    ? tr('card.closedSeal')
    : facts.status === 'ready'
      ? tr('card.pickReady')
      : facts.status === 'doing'
        ? tr('card.doing')
        : tr('card.blockedCount')

  const borderColor = lit
    ? 'var(--ms-warning)'
    : isClosed
      ? 'var(--ms-border)'
      : facts.status === 'blocked'
        ? 'var(--ms-danger)'
        : facts.status === 'ready'
          ? 'var(--ms-success)'
          : 'var(--ms-card-border)'

  return (
    <article
      id={card.cardId ?? undefined}
      className={`ms-pixel-card ms-map-card is-${facts.status}${isClosed ? ' is-closed' : ''}${lit ? ' is-lit' : ''}`}
      data-testid={`map-v2-card-${rowKey}`}
      data-ticket-key={rowKey}
      data-ticket-status={facts.status}
      data-ticket-action={card.action || 'execute'}
      data-lit={lit ? '1' : '0'}
      style={{
        borderColor,
        opacity: isClosed ? 0.78 : 1,
        minWidth: 0,
      }}
    >
      <div className="ms-pixel-card-hd ms-map-card-hd">
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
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

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
          {card.claimedBy && (
            <span className="ms-pixel-chip" data-testid={`map-v2-card-claimed-${rowKey}`}>
              {tr('card.claimedBy', { n: card.claimedBy })}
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
        onClick={() => card.onCard?.()}
        style={{
          textAlign: 'left',
          border: 'none',
          background: 'transparent',
          padding: 0,
          color: 'inherit',
          cursor: card.onCard ? 'pointer' : 'default',
          font: 'inherit',
          fontWeight: 600,
          fontSize: '13px',
          wordBreak: 'break-word',
        }}
      >
        {card.title || card.noText}
      </button>

      {Array.isArray(card.tags) && card.tags.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
          {card.tags.map((tag, idx) => {
            const labelText = tag.text || ''
            if (!labelText) return null
            const dotColor = resolveTagColorHex(tag.color, card.colorOf, labelText)
            return (
              <span key={`${labelText}-${idx}`} className="ms-pixel-chip ms-map-tag">
                <span
                  aria-hidden="true"
                  style={{
                    width: '7px',
                    height: '7px',
                    borderRadius: '50%',
                    background: dotColor,
                    display: 'inline-block',
                    flexShrink: 0,
                  }}
                />
                <span>{labelText}</span>
              </span>
            )
          })}
        </div>
      )}

      {card.blockedBy && (
        <button
          type="button"
          className="ms-pixel-chip is-bug ms-map-blocked-seal"
          data-testid={`map-v2-card-blocked-${rowKey}`}
          onClick={() => onFocusBlocker?.(card.blockedBy?.cardId ?? null)}
          style={{
            justifyContent: 'flex-start',
            textAlign: 'left',
            cursor: card.blockedBy.cardId ? 'pointer' : 'default',
            width: '100%',
            overflow: 'hidden',
          }}
        >
          <span>{tr('card.blockedSeal', { n: `#${card.blockedBy.no || ''}` })}</span>
          {card.blockedBy.title && (
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {card.blockedBy.title}
            </span>
          )}
        </button>
      )}

      {card.blocksChip && (
        <div
          className="ms-pixel-chip ms-map-blocks-chip"
          data-testid={`map-v2-card-blocks-${rowKey}`}
          style={{ width: '100%', overflow: 'hidden' }}
        >
          <span>{tr('card.blockerIs')}</span>
          <span>{`#${card.blocksChip.no || ''}`}</span>
          {card.blocksChip.title && (
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {card.blocksChip.title}
            </span>
          )}
        </div>
      )}

      <div
        className="ms-map-card-actions"
        style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginTop: 'auto', paddingTop: '4px' }}
      >
        <button
          type="button"
          className="ms-btn is-active ms-map-card-btn-main"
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
          className="ms-btn ms-map-card-btn-new"
          data-testid={`map-v2-card-new-${rowKey}`}
          disabled={actionDisabled}
          aria-disabled={actionDisabled ? 'true' : undefined}
          title={actionTip || tr('card.newSession')}
          onClick={() => {
            if (!actionDisabled) card.onNew?.()
          }}
        >
          {tr('card.newSession')}
        </button>

        <button
          type="button"
          className="ms-btn ms-map-card-btn-detail"
          data-testid={`map-v2-card-detail-${rowKey}`}
          onClick={() => card.onCard?.()}
        >
          {locale === 'zh' ? '详情' : 'Detail'}
        </button>

        <button
          type="button"
          className="ms-btn ms-map-card-btn-copy"
          data-testid={`map-v2-card-copy-${rowKey}`}
          onClick={() => card.onCopy?.()}
        >
          {tr('card.copyLink')}
        </button>

        <button
          type="button"
          className="ms-btn ms-map-card-btn-open"
          data-testid={`map-v2-card-open-source-${rowKey}`}
          onClick={() => card.onOpen?.()}
        >
          {tr('card.openLink')}
        </button>
      </div>
    </article>
  )
}
