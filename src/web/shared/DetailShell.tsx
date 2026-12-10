/**
 * src/web/shared/DetailShell.tsx —— 跨页签详情与全页子视图统一骨架
 *
 * 统一任务板单票详情、探索地图 V2 详情、新建工单向导与标签配色抽屉的
 * 吸顶返回头栏（`.ms-detail-header`）、独立单层滚动正文区（`.ms-detail-scroll-body`）
 * 与可选吸底操作栏（`.ms-detail-footer`），彻底消除局部双层滚动。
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
  readonly backTestId: string
  readonly onBack: () => void
  readonly headerLeading?: React.ReactNode
  readonly headerTrailing?: React.ReactNode
  readonly footer?: React.ReactNode
  readonly children: React.ReactNode
}

export function DetailShell({
  as = 'section',
  className,
  testId,
  ticketKey,
  containerKind,
  ariaLabel,
  backLabel,
  backTestId,
  onBack,
  headerLeading,
  headerTrailing,
  footer,
  children,
}: DetailShellProps) {
  const Tag = as
  const fullClassName = className ? `ms-pixel-card ms-detail-shell ${className}` : 'ms-pixel-card ms-detail-shell'

  return (
    <Tag
      className={fullClassName}
      data-testid={testId}
      data-ticket-key={ticketKey}
      data-container-kind={containerKind && containerKind !== 'issue' ? containerKind : undefined}
      aria-label={ariaLabel}
    >
      <header className="ms-detail-header">
        <div className="ms-detail-header-leading">
          <button
            type="button"
            className="ms-btn is-ghost ms-detail-back-btn"
            data-testid={backTestId}
            onClick={onBack}
          >
            {backLabel}
          </button>
          {headerLeading}
        </div>
        {headerTrailing && (
          <div className="ms-detail-header-trailing">
            {headerTrailing}
          </div>
        )}
      </header>

      <div className="ms-detail-scroll-body">
        {children}
      </div>

      {footer && (
        <footer className="ms-detail-footer">
          {footer}
        </footer>
      )}
    </Tag>
  )
}
