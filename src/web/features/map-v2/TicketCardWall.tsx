/**
 * src/web/features/map-v2/TicketCardWall.tsx —— 纯 CSS Grid 零抖动卡片墙与阻塞源平滑定位
 *
 * 严格按照 `model.cards.sequence`（open 接 closed，由 `orderTicketBoard` 排出：在办 → 可接 → 被挡 → 已完成）
 * 顺序渲染每张卡片；严禁在组件内执行任何 JS 布局测量或写回元素尺寸。
 */

import * as React from 'react'

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { isEditableElement, isImeComposingKeyEvent } from '../../shell/shell-parts.js'
import { MapTicketCard } from './MapTicketCard.js'
import type { MapDetailPageModel, TicketCardFacts } from './model/index.js'

export interface TicketCardWallProps {
  readonly model: MapDetailPageModel
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly drawerOpen?: boolean
}

/** 判定方向键事件是否应触发地图卡片墙焦点漫游（跳过抽屉打开态、输入框、组词态、修饰键与展开浮层）。 */
export function shouldHandleCardArrowKey(
  event: {
    readonly key?: string
    readonly defaultPrevented?: boolean
    readonly isComposing?: boolean
    readonly keyCode?: number
    readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number }
    readonly ctrlKey?: boolean
    readonly metaKey?: boolean
    readonly altKey?: boolean
    readonly shiftKey?: boolean
    readonly target?: EventTarget | null
  },
  drawerOpen: boolean,
): 'down' | 'up' | null {
  if (drawerOpen || event.defaultPrevented) return null
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return null
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null
  if (isImeComposingKeyEvent(event)) return null
  if (isEditableElement(event.target ?? null)) return null
  const targetEl = event.target as { closest?: (sel: string) => Element | null } | null
  if (targetEl && typeof targetEl.closest === 'function') {
    if (
      targetEl.closest('details[open]')
      || targetEl.closest('[role="menu"]')
      || targetEl.closest('[role="dialog"]')
      || targetEl.closest('[role="alertdialog"]')
    ) {
      return null
    }
  }
  return event.key === 'ArrowDown' ? 'down' : 'up'
}

export function TicketCardWall({ model, locale, tr, drawerOpen = false }: TicketCardWallProps) {
  const wallRef = React.useRef<HTMLDivElement | null>(null)
  const [litState, setLitState] = React.useState<{ cardId: string; phase: 'a' | 'b' } | null>(null)
  const [liveNotice, setLiveNotice] = React.useState('')

  const orderedFacts: TicketCardFacts[] = React.useMemo(
    () => model.board.open.concat(model.board.closed),
    [model.board.open, model.board.closed],
  )

  // 点击依赖/阻塞芯片后在事件回调内完成定位与焦点转移；限时高亮由 CSS 动画驱动并在 animationend 收口，避免 JS 定时器。
  const handleFocusTargetCard = React.useCallback((targetCardId: string | null, targetLabel?: string) => {
    if (!targetCardId) return
    setLitState((prev) => ({
      cardId: targetCardId,
      phase: prev && prev.cardId === targetCardId && prev.phase === 'a' ? 'b' : 'a',
    }))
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
  }, [locale])

  const handleLitEnd = React.useCallback((cardId: string | null, phase: 'a' | 'b') => {
    if (!cardId) return
    setLitState((prev) => (prev && prev.cardId === cardId && prev.phase === phase ? null : prev))
  }, [])

  const handleWallKeyDown = React.useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    const dir = shouldHandleCardArrowKey(e, drawerOpen)
    if (!dir) return
    const wallEl = wallRef.current
    if (!wallEl || typeof wallEl.querySelectorAll !== 'function') return
    const cards = Array.from(wallEl.querySelectorAll('.ms-map-card')) as HTMLElement[]
    if (cards.length === 0) return

    const targetEl = e.target as { closest?: (sel: string) => Element | null } | null
    const activeCard = targetEl && typeof targetEl.closest === 'function'
      ? targetEl.closest('.ms-map-card')
      : null
    const currentIdx = activeCard ? cards.indexOf(activeCard as HTMLElement) : -1
    const nextIdx = currentIdx < 0
      ? (dir === 'down' ? 0 : cards.length - 1)
      : (dir === 'down'
          ? (currentIdx + 1) % cards.length
          : (currentIdx - 1 + cards.length) % cards.length)
    const nextCard = cards[nextIdx]
    if (!nextCard || typeof nextCard.focus !== 'function') return
    e.preventDefault()
    nextCard.focus()
  }, [drawerOpen])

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
      ref={wallRef}
      className="ms-map-wall"
      data-testid="map-v2-wall"
      data-card-count={String(model.cards.sequence.length)}
      onKeyDown={handleWallKeyDown}
    >
      <span className="ms-sr-only" role="status" aria-live="polite" data-testid="map-v2-wall-live-notice">
        {liveNotice}
      </span>
      {model.cards.sequence.map((card, idx) => {
        const facts = orderedFacts[idx]
        if (!facts) return null
        const reactKey = card.cardId || facts.rowKey || String(idx)
        const isLit = Boolean(card.cardId && litState && litState.cardId === card.cardId)
        const litPhase = isLit && litState ? litState.phase : undefined
        return (
          <MapTicketCard
            key={reactKey}
            card={card}
            facts={facts}
            locale={locale}
            tr={tr}
            lit={isLit}
            litPhase={litPhase}
            onLitEnd={handleLitEnd}
            onFocusBlocker={handleFocusTargetCard}
          />
        )
      })}
    </div>
  )
}
