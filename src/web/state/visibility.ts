/**
 * src/web/state/visibility.ts —— 面板可见性（含 0x0 隐藏态）、窗口焦点感知与 ResizeObserver 订阅辅助
 */

export interface VisibilityWindowLike {
  readonly innerWidth: number
  readonly innerHeight: number
  addEventListener?(type: string, listener: () => void): void
  removeEventListener?(type: string, listener: () => void): void
  ResizeObserver?: typeof ResizeObserver
}

export interface VisibilityDocumentLike {
  readonly hidden: boolean
  readonly documentElement?: Element | null
  hasFocus?(): boolean
  addEventListener?(type: string, listener: () => void): void
  removeEventListener?(type: string, listener: () => void): void
}

/** Antigravity 宿主关闭/预热面板时会缩为 0x0 但保持 document.hidden=false，必须联合判断宽高。 */
export function isPaneVisible(
  win: VisibilityWindowLike | null | undefined,
  doc: VisibilityDocumentLike | null | undefined,
): boolean {
  if (!win || !doc) return false
  return !doc.hidden && win.innerWidth > 0 && win.innerHeight > 0
}

/**
 * 判断面板所在窗口是否处于聚焦态：
 * - 若显式收到过 blur 事件且尚未重新 focus，判定失焦；
 * - 若 document.hasFocus 存在，则以其返回值为准；
 * - 在 Node 无头/单元测试 mock 环境中若未提供 hasFocus，默认视为聚焦（true），避免破坏既有测试。
 */
export function isWindowFocused(
  win: VisibilityWindowLike | null | undefined,
  doc: VisibilityDocumentLike | null | undefined,
  explicitBlurred = false,
): boolean {
  if (!win || !doc) return false
  if (explicitBlurred) return false
  if (typeof doc.hasFocus === 'function') {
    try {
      return Boolean(doc.hasFocus())
    } catch {
      return true
    }
  }
  return true
}

export interface VisibilityWatchHandle {
  setElement(el: Element | null): void
  isFocused(): boolean
  dispose(): void
}

export function createVisibilityWatcher(opts: {
  readonly win: VisibilityWindowLike | null
  readonly doc: VisibilityDocumentLike | null
  readonly ResizeObserverCtor?: typeof ResizeObserver | null
  readonly onChange: () => void
}): VisibilityWatchHandle {
  const { win, doc, onChange } = opts
  let resizeObserver: ResizeObserver | null = null
  let observedEl: Element | null = null
  let explicitBlurred = false

  const handleFocus = (): void => {
    explicitBlurred = false
    onChange()
  }

  const handleBlur = (): void => {
    explicitBlurred = true
    onChange()
  }

  doc?.addEventListener?.('visibilitychange', onChange)
  win?.addEventListener?.('resize', onChange)
  win?.addEventListener?.('focus', handleFocus)
  win?.addEventListener?.('blur', handleBlur)

  const attach = (targetEl: Element | null): void => {
    const ObserverCtor = opts.ResizeObserverCtor !== undefined
      ? opts.ResizeObserverCtor
      : (win?.ResizeObserver ?? (typeof ResizeObserver === 'function' ? ResizeObserver : null))
    if (!ObserverCtor || !targetEl) return
    if (resizeObserver && observedEl === targetEl) return
    if (resizeObserver) {
      try { resizeObserver.disconnect() } catch {}
      resizeObserver = null
    }
    try {
      observedEl = targetEl
      resizeObserver = new ObserverCtor(() => onChange())
      resizeObserver.observe(targetEl)
    } catch {
      resizeObserver = null
    }
  }

  attach(doc?.documentElement ?? null)

  return {
    setElement: (el) => {
      if (el) attach(el)
    },
    isFocused: () => isWindowFocused(win, doc, explicitBlurred),
    dispose() {
      doc?.removeEventListener?.('visibilitychange', onChange)
      win?.removeEventListener?.('resize', onChange)
      win?.removeEventListener?.('focus', handleFocus)
      win?.removeEventListener?.('blur', handleBlur)
      if (resizeObserver) {
        try { resizeObserver.disconnect() } catch {}
        resizeObserver = null
      }
      observedEl = null
    },
  }
}
