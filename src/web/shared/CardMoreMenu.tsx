/**
 * src/web/shared/CardMoreMenu.tsx —— 零 JS 测量的卡片「···」更多操作浮层原语
 *
 * 契约约定：
 *   1. 基于原生 `<details>` + 绝对定位 `.ms-more-popover`，零几何测量、零卡片撑高抖动；
 *   2. 闭合态下子 `<button role="menuitem">` 始终保留在 DOM 中，100% 兼容既有 `data-testid` 自动化查询与点击；
 *   3. 同屏多个菜单互斥展开：打开任一菜单时自动收起其他已展开菜单；
 *   4. 点击菜单项、点击菜单外部（`pointerdown` / `mousedown`）自动收起，不抢夺外部焦点；
 *   5. 按 `Escape` 收起（跳过输入法组词态）并把焦点归还 `<summary>` 触发器；
 *   6. 展开态支持 `ArrowDown` / `ArrowUp` / `Home` / `End` 在未禁用的菜单项间循环移动焦点，
 *      按 `Tab` / `Shift+Tab` 平滑收起菜单且不拦截浏览器默认焦点转移。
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

interface MenuControllerEntry {
  close: () => void
}

// 模块级已挂载菜单集合，确保同屏任意时刻最多展开一个卡片「更多操作」菜单。
const openMenuRegistry = new Set<MenuControllerEntry>()

function closeOtherOpenMenus(current: MenuControllerEntry): void {
  for (const entry of Array.from(openMenuRegistry)) {
    if (entry !== current) {
      entry.close()
    }
  }
}

function isImeComposingKeyEvent(ev: KeyboardEvent): boolean {
  return Boolean(ev.isComposing || (ev as { keyCode?: number }).keyCode === 229)
}

export function CardMoreMenu({
  items,
  testId,
  ariaLabel,
  title,
}: CardMoreMenuProps) {
  const detailsRef = React.useRef<HTMLDetailsElement | null>(null)
  const summaryRef = React.useRef<HTMLElement | null>(null)
  const itemRefs = React.useRef<Array<HTMLButtonElement | null>>([])
  const itemsRef = React.useRef(items)
  itemsRef.current = items
  const [isOpen, setIsOpen] = React.useState(false)

  const closeMenu = React.useCallback((restoreFocus = false) => {
    const el = detailsRef.current
    if (el) {
      el.open = false
      if (typeof el.removeAttribute === 'function') {
        el.removeAttribute('open')
      }
    }
    setIsOpen(false)
    if (restoreFocus) {
      const trigger = summaryRef.current
      if (trigger && typeof trigger.focus === 'function') {
        trigger.focus()
      }
    }
  }, [])

  const controllerRef = React.useRef<MenuControllerEntry | null>(null)
  if (!controllerRef.current) {
    controllerRef.current = { close: () => closeMenu(false) }
  } else {
    // 原地更新闭包引用，保证注册表里登记与卸载清理的是同一个对象实例。
    controllerRef.current.close = () => closeMenu(false)
  }

  React.useEffect(() => {
    const entry = controllerRef.current
    if (!entry) return
    openMenuRegistry.add(entry)
    return () => {
      openMenuRegistry.delete(entry)
    }
  }, [])

  React.useEffect(() => {
    const entry = controllerRef.current
    if (isOpen && entry) {
      closeOtherOpenMenus(entry)
    }
  }, [isOpen])

  React.useEffect(() => {
    if (!isOpen || typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
      return
    }
    const handleOutsidePointer = (ev: Event) => {
      const el = detailsRef.current
      const target = ev.target as Node | null
      if (el && target && typeof el.contains === 'function' && el.contains(target)) {
        return
      }
      closeMenu(false)
    }
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (isImeComposingKeyEvent(ev)) {
        return
      }
      if (ev.key === 'Escape') {
        if (typeof ev.preventDefault === 'function') ev.preventDefault()
        if (typeof ev.stopPropagation === 'function') ev.stopPropagation()
        closeMenu(true)
        return
      }
      const el = detailsRef.current
      const target = ev.target as Node | null
      const active = typeof document.activeElement !== 'undefined' ? (document.activeElement as Node | null) : null
      const inMenu = Boolean(
        el && typeof el.contains === 'function'
        && ((target && el.contains(target)) || (active && el.contains(active))),
      )
      if (!inMenu || ev.ctrlKey || ev.metaKey || ev.altKey) {
        return
      }
      if (ev.key === 'Tab') {
        // 允许默认 Tab / Shift+Tab 焦点转移，仅平滑收起浮层。
        closeMenu(false)
        return
      }
      if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp' && ev.key !== 'Home' && ev.key !== 'End') {
        return
      }
      const currentItems = itemsRef.current
      const enabledButtons: HTMLButtonElement[] = []
      for (let idx = 0; idx < currentItems.length; idx += 1) {
        const btn = itemRefs.current[idx]
        if (!currentItems[idx]?.disabled && btn) {
          enabledButtons.push(btn)
        }
      }
      if (typeof ev.preventDefault === 'function') ev.preventDefault()
      if (typeof ev.stopPropagation === 'function') ev.stopPropagation()
      if (enabledButtons.length === 0) return
      const currentIdx = active ? enabledButtons.indexOf(active as HTMLButtonElement) : -1
      let nextIdx = 0
      if (ev.key === 'ArrowDown') {
        nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % enabledButtons.length
      } else if (ev.key === 'ArrowUp') {
        nextIdx = currentIdx < 0 ? enabledButtons.length - 1 : (currentIdx - 1 + enabledButtons.length) % enabledButtons.length
      } else if (ev.key === 'End') {
        nextIdx = enabledButtons.length - 1
      }
      const nextBtn = enabledButtons[nextIdx]
      if (nextBtn && typeof nextBtn.focus === 'function') {
        nextBtn.focus()
      }
    }
    document.addEventListener('pointerdown', handleOutsidePointer, true)
    document.addEventListener('mousedown', handleOutsidePointer, true)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointer, true)
      document.removeEventListener('mousedown', handleOutsidePointer, true)
      document.removeEventListener('keydown', handleKeyDown, true)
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
        if (nextOpen && controllerRef.current) {
          closeOtherOpenMenus(controllerRef.current)
        }
        setIsOpen(nextOpen)
      }}
    >
      <summary
        ref={summaryRef}
        className="ms-btn is-ghost is-icon ms-more-trigger"
        data-testid={testId}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        title={title ?? ariaLabel}
      >
        <span aria-hidden="true">···</span>
      </summary>
      <div className="ms-more-popover" role="menu" aria-label={ariaLabel}>
        {items.map((item, idx) => (
          <button
            key={item.id}
            ref={(el) => { itemRefs.current[idx] = el }}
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
              closeMenu(false)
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
