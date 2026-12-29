/**
 * src/web/shared/DetailShell.tsx —— 跨页签详情与全页子视图统一骨架
 *
 * 统一任务板单票详情、探索地图 V2 详情、新建工单向导与标签配色抽屉的
 * 吸顶返回头栏（`.ms-detail-header`）、独立单层滚动正文区（`.ms-detail-scroll-body`）
 * 与可选吸底操作栏（`.ms-detail-footer`），彻底消除局部双层滚动并兼容 280px–360px 窄侧栏。
 */

import * as React from 'react'

export interface DetailShellProps {
  readonly as?: 'section' | 'aside'
  readonly className?: string
  readonly testId?: string
  readonly ticketKey?: string
  readonly containerKind?: 'map' | 'spec' | 'issue'
  readonly ariaLabel?: string
  readonly backLabel: string
  readonly backAriaLabel?: string
  readonly backTitle?: string
  readonly backTestId: string
  readonly onBack: () => void
  readonly headerTitle?: string
  readonly headerLeading?: React.ReactNode
  readonly headerTrailing?: React.ReactNode
  readonly footer?: React.ReactNode
  readonly children: React.ReactNode
}

const STICKY_HEADER_STYLE: React.CSSProperties = {
  position: 'sticky',
  top: 0,
  zIndex: 10,
  maxWidth: '100%',
  boxSizing: 'border-box',
}

const HEADER_LEADING_STYLE: React.CSSProperties = {
  flex: '1 1 auto',
  minWidth: 0,
  maxWidth: '100%',
}

const HEADER_TRAILING_STYLE: React.CSSProperties = {
  minWidth: 0,
  maxWidth: '100%',
}

const BACK_BTN_STYLE: React.CSSProperties = {
  flexShrink: 0,
  maxWidth: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

const HEADER_TITLE_STYLE: React.CSSProperties = {
  minWidth: 0,
  maxWidth: '100%',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontWeight: 600,
  fontSize: 'var(--ms-text-sm)',
}

const SCROLL_BODY_STYLE: React.CSSProperties = {
  minWidth: 0,
  maxWidth: '100%',
  boxSizing: 'border-box',
}

const FOOTER_STYLE: React.CSSProperties = {
  flexShrink: 0,
  minWidth: 0,
  maxWidth: '100%',
  boxSizing: 'border-box',
}

function normalizeBackAccessibleText(backLabel: string): string {
  const cleaned = backLabel.replace(/^[←‹\s]+/, '').trim()
  return cleaned || backLabel.trim()
}

export function DetailShell({
  as = 'section',
  className,
  testId,
  ticketKey,
  containerKind,
  ariaLabel,
  backLabel,
  backAriaLabel,
  backTitle,
  backTestId,
  onBack,
  headerTitle,
  headerLeading,
  headerTrailing,
  footer,
  children,
}: DetailShellProps) {
  const Tag = as
  const fullClassName = className ? `ms-pixel-card ms-detail-shell ${className}` : 'ms-pixel-card ms-detail-shell'
  const fallbackBackText = normalizeBackAccessibleText(backLabel)
  const resolvedBackAriaLabel = backAriaLabel ?? fallbackBackText
  const resolvedBackTitle = backTitle ?? fallbackBackText

  return (
    <Tag
      className={fullClassName}
      data-testid={testId}
      data-ticket-key={ticketKey}
      data-container-kind={containerKind && containerKind !== 'issue' ? containerKind : undefined}
      aria-label={ariaLabel}
    >
      <header className="ms-detail-header" style={STICKY_HEADER_STYLE}>
        <div className="ms-detail-header-leading" style={HEADER_LEADING_STYLE}>
          <button
            type="button"
            className="ms-btn is-ghost ms-detail-back-btn"
            data-testid={backTestId}
            aria-label={resolvedBackAriaLabel}
            title={resolvedBackTitle}
            style={BACK_BTN_STYLE}
            onClick={onBack}
          >
            {backLabel}
          </button>
          {headerTitle && (
            <span
              className="ms-detail-header-title"
              title={headerTitle}
              style={HEADER_TITLE_STYLE}
            >
              {headerTitle}
            </span>
          )}
          {headerLeading}
        </div>
        {headerTrailing && (
          <div className="ms-detail-header-trailing" style={HEADER_TRAILING_STYLE}>
            {headerTrailing}
          </div>
        )}
      </header>

      <div className="ms-detail-scroll-body" style={SCROLL_BODY_STYLE}>
        {children}
      </div>

      {footer && (
        <footer className="ms-detail-footer" style={FOOTER_STYLE}>
          {footer}
        </footer>
      )}
    </Tag>
  )
}
