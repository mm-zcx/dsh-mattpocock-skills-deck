/**
 * src/web/features/map-v2/TicketCardWall.tsx —— 纯 CSS Grid 零抖动卡片墙与阻塞源平滑定位
 *
 * 严格按照 `model.cards.sequence`（open 接 closed，由 `orderTicketBoard` 排出：在办 → 可接 → 被挡 → 已完成）
 * 顺序渲染每张卡片；严禁在组件内执行任何 JS 布局测量或写回元素尺寸。
 */

import * as React from 'react'

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { MapTicketCard } from './MapTicketCard.js'
import type { MapDetailPageModel, TicketCardFacts } from './model/index.js'

export interface TicketCardWallProps {
  readonly model: MapDetailPageModel
  readonly locale: LocaleCode
  readonly tr: TranslateFn
}

const HIGHLIGHT_DURATION_MS = 2200

export function TicketCardWall({ model, locale, tr }: TicketCardWallProps) {
  const [litCardId, setLitCardId] = React.useState<string | null>(null)
  const [liveNotice, setLiveNotice] = React.useState('')
  const highlightTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const orderedFacts: TicketCardFacts[] = React.useMemo(
    () => model.board.open.concat(model.board.closed),
    [model.board.open, model.board.closed],
  )

  React.useEffect(() => () => {
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current)
      highlightTimerRef.current = null
    }
  }, [])

  // 点击依赖/阻塞芯片后在事件回调内完成定位与焦点转移，避免在状态更新器中触发副作用。
  const handleFocusTargetCard = React.useCallback((targetCardId: string | null, targetLabel?: string) => {
    if (!targetCardId) return
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current)
      highlightTimerRef.current = null
    }
    setLitCardId(targetCardId)
    const labelText = (targetLabel || '').trim()
    setLiveNotice(
      labelText
        ? (locale === 'zh' ? `已定位到工单 ${labelText}` : `Focused ticket ${labelText}`)
        : (locale === 'zh' ? '已定位到关联工单卡片' : 'Focused linked ticket card'),
    )
    if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
      const target = document.getElementById(targetCardId)
      if (target) {
        if (typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
        }
        if (typeof (target as HTMLElement).focus === 'function') {
          (target as HTMLElement).focus({ preventScroll: true })
        }
      }
    }
    highlightTimerRef.current = setTimeout(() => {
      setLitCardId((prev) => (prev === targetCardId ? null : prev))
      highlightTimerRef.current = null
    }, HIGHLIGHT_DURATION_MS)
  }, [locale])

  if (model.feed.empty || model.cards.sequence.length === 0) {
    return (
      <div className="ms-empty-state ms-map-empty-wall" data-testid="map-v2-empty-wall">
        <span className="ms-muted-text ms-map-empty-text">
          {tr(model.profile.kind === 'spec' ? 'map.specSubCount' : 'map.subCount', { n: 0, c: 0 })}
        </span>
      </div>
    )
  }

  return (
    <div
      className="ms-map-wall"
      data-testid="map-v2-wall"
      data-card-count={String(model.cards.sequence.length)}
    >
      <span className="ms-sr-only" role="status" aria-live="polite" data-testid="map-v2-wall-live-notice">
        {liveNotice}
      </span>
      {model.cards.sequence.map((card, idx) => {
        const facts = orderedFacts[idx]
        if (!facts) return null
        const reactKey = card.cardId || facts.rowKey || String(idx)
        return (
          <MapTicketCard
            key={reactKey}
            card={card}
            facts={facts}
            locale={locale}
            tr={tr}
            lit={Boolean(card.cardId && litCardId === card.cardId)}
            onFocusBlocker={handleFocusTargetCard}
          />
        )
      })}
    </div>
  )
}
