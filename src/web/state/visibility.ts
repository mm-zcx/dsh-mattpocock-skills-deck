/**
 * src/web/state/visibility.ts —— 面板可见性（含 0x0 隐藏态）与 ResizeObserver 订阅辅助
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

export interface VisibilityWatchHandle {
  setElement(el: Element | null): void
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

  doc?.addEventListener?.('visibilitychange', onChange)
  win?.addEventListener?.('resize', onChange)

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
    dispose() {
      doc?.removeEventListener?.('visibilitychange', onChange)
      win?.removeEventListener?.('resize', onChange)
      if (resizeObserver) {
        try { resizeObserver.disconnect() } catch {}
        resizeObserver = null
      }
      observedEl = null
    },
  }
}
