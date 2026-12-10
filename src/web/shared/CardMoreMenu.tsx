/**
 * src/web/shared/CardMoreMenu.tsx —— 零 JS 测量的卡片「···」更多操作浮层原语
 *
 * 契约约定：
 *   1. 基于原生 `<details>` + 绝对定位 `.ms-more-popover`，零几何测量、零卡片撑高抖动；
 *   2. 闭合态下子 `<button role="menuitem">` 始终保留在 DOM 中，100% 兼容既有 `data-testid` 自动化查询与点击；
 *   3. 点击菜单项、点击菜单外部（`pointerdown`）或按下 `Escape` 时自动收起。
 */

import * as React from 'react'

export interface CardMoreMenuItem {
  readonly id: string
  readonly label: string
  readonly testId?: string
  readonly title?: string
  readonly disabled?: boolean
  readonly onClick: () => void
}

export interface CardMoreMenuProps {
  readonly items: ReadonlyArray<CardMoreMenuItem>
  readonly testId?: string
  readonly ariaLabel: string
  readonly title?: string
}

export function CardMoreMenu({
  items,
  testId,
  ariaLabel,
  title,
}: CardMoreMenuProps) {
  const detailsRef = React.useRef<HTMLDetailsElement | null>(null)
  const [isOpen, setIsOpen] = React.useState(false)

  const closeMenu = React.useCallback(() => {
    const el = detailsRef.current
    if (el) {
      el.open = false
      if (typeof el.removeAttribute === 'function') {
        el.removeAttribute('open')
      }
    }
    setIsOpen(false)
  }, [])

  React.useEffect(() => {
    if (!isOpen || typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
      return
    }
    const handlePointerDown = (ev: Event) => {
      const el = detailsRef.current
      const target = ev.target as Node | null
      if (el && target && typeof el.contains === 'function' && el.contains(target)) {
        return
      }
      closeMenu()
    }
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        closeMenu()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [closeMenu, isOpen])

  if (items.length === 0) return null

  return (
    <details
      ref={detailsRef}
      className="ms-more-menu"
      onClick={(e) => e.stopPropagation()}
      onToggle={(e) => {
        const nextOpen = Boolean((e.currentTarget as HTMLDetailsElement).open)
        setIsOpen(nextOpen)
      }}
    >
      <summary
        className="ms-btn is-ghost is-icon ms-more-trigger"
        data-testid={testId}
        aria-label={ariaLabel}
        title={title ?? ariaLabel}
      >
        <span aria-hidden="true">···</span>
      </summary>
      <div className="ms-more-popover" role="menu">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            className="ms-more-item"
            data-testid={item.testId}
            disabled={item.disabled}
            aria-disabled={item.disabled ? 'true' : undefined}
            title={item.title ?? item.label}
            onClick={(e) => {
              e.stopPropagation()
              if (item.disabled) return
              closeMenu()
              item.onClick()
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
    </details>
  )
}
