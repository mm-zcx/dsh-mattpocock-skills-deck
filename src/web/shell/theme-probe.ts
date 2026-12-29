/**
 * src/web/shell/theme-probe.ts —— CSS `--background` 亮度探针与浅/深色主题同步器
 *
 * 顺应 Antigravity 宿主约束（research/20261209 §4.2-4.3）：
 *   1. 宿主仅向 document.documentElement.style 注入 20 个 CSS 变量，不推送 light/dark 枚举；
 *   2. 本模块解析 `--background` 的 #rgb/#rrggbb 与 rgb(...)/rgba(...) 两种格式计算相对亮度，
 *      自动派生 `data-theme="light" | "dark"` 标记；
 *   3. 通过 MutationObserver(document.documentElement, { attributes: true, attributeFilter: ['style'] })
 *      实时响应宿主主题切换，不触碰 document.body 的内联样式。
 */

export type ProbeThemeMode = 'light' | 'dark'

export interface RgbTuple {
  readonly r: number
  readonly g: number
  readonly b: number
}

export interface ThemeProbeOptions {
  readonly documentObj?: Document | null
  readonly windowObj?: Window | null
  readonly MutationObserverCtor?: typeof MutationObserver | null
  readonly onThemeChange?: (theme: ProbeThemeMode) => void
}

export interface ThemeProbeHandle {
  getTheme(): ProbeThemeMode
  refresh(): ProbeThemeMode
  dispose(): void
}

/** 将 #rgb/#rrggbb 或 rgb()/rgba()/color(srgb ...) 解析为 [0, 255] RGB 三元组。 */
export function parseCssColorToRgb(raw: string): RgbTuple | null {
  const s = String(raw || '').trim()
  if (!s) return null

  if (s.startsWith('#')) {
    const hex = s.slice(1).trim()
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16)
      const g = parseInt(hex[1] + hex[1], 16)
      const b = parseInt(hex[2] + hex[2], 16)
      if ([r, g, b].every((n) => Number.isFinite(n))) return { r, g, b }
      return null
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16)
      const g = parseInt(hex.slice(2, 4), 16)
      const b = parseInt(hex.slice(4, 6), 16)
      if ([r, g, b].every((n) => Number.isFinite(n))) return { r, g, b }
      return null
    }
    return null
  }

  const fnMatch = s.match(/^(rgba?|color)\((.+)\)$/i)
  if (fnMatch) {
    const fnName = fnMatch[1].toLowerCase()
    const rawBody = fnMatch[2].trim()
    // color(<colorspace> r g b) 先跳过色彩空间名（如 display-p3），避免把 p3 里的数字误读为红色通道
    const body = fnName === 'color' ? rawBody.replace(/^[a-z0-9-]+\s+/i, '') : rawBody
    const numMatches = body.match(/[-+]?\d*\.?\d+%?/g) || []
    if (numMatches.length >= 3) {
      const [r, g, b] = numMatches.slice(0, 3).map((token) => {
        const isPercent = token.endsWith('%')
        const value = Number(isPercent ? token.slice(0, -1) : token)
        const scaled = isPercent ? (value / 100) * 255 : (fnName === 'color' ? value * 255 : value)
        return Math.max(0, Math.min(255, scaled))
      })
      if ([r, g, b].every((n) => Number.isFinite(n))) {
        return { r, g, b }
      }
    }
  }

  return null
}

/** 将单个 8-bit sRGB 分量按 IEC 61966-2-1 标准做 gamma 解码为线性光强。 */
function linearizeSrgbChannel(channel255: number): number {
  const c = Math.max(0, Math.min(1, channel255 / 255))
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

/** 按 WCAG 2.1 / ITU-R BT.709 计算线性 sRGB 相对亮度（0 = 纯黑，1 = 纯白）。 */
export function computeRelativeLuminance(rgb: RgbTuple): number {
  const r = linearizeSrgbChannel(rgb.r)
  const g = linearizeSrgbChannel(rgb.g)
  const b = linearizeSrgbChannel(rgb.b)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function classifyThemeFromBackground(bgValue: string): ProbeThemeMode | null {
  const rgb = parseCssColorToRgb(bgValue)
  if (!rgb) return null
  // WCAG 2.1 中点亮度（黑字与白字对比度相等的分界点 sqrt(1.05 * 0.05) - 0.05 ≈ 0.1791）
  return computeRelativeLuminance(rgb) < 0.1791 ? 'dark' : 'light'
}

/** 从文档根元素 `--background` 变量探测当前浅/深色主题。 */
export function detectThemeFromDocument(
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : null,
  win: Window | null | undefined = typeof window !== 'undefined' ? window : null,
): ProbeThemeMode {
  try {
    const root = doc?.documentElement
    if (root) {
      const inlineVal = root.style?.getPropertyValue?.('--background')?.trim() ?? ''
      const fromInline = classifyThemeFromBackground(inlineVal)
      if (fromInline) return fromInline

      const getComputed = win?.getComputedStyle ?? (typeof getComputedStyle === 'function' ? getComputedStyle : null)
      if (getComputed) {
        const computedRootBg = getComputed(root).getPropertyValue?.('--background')?.trim() ?? ''
        const fromComputedVar = classifyThemeFromBackground(computedRootBg)
        if (fromComputedVar) return fromComputedVar

        // 在浏览器中仅当 `--background` 确实存在（例如指向嵌套 var(...)）时，才通过临时探针解析计算后的 color 值，
        // 避免无宿主变量注入时误用固定兜底色而屏蔽下方的 prefers-color-scheme 媒体查询。
        if ((inlineVal || computedRootBg) && typeof doc.createElement === 'function') {
          const probe = doc.createElement('span')
          probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background)'
          root.appendChild(probe)
          try {
            const resolvedColor = getComputed(probe).color ?? ''
            const fromProbe = classifyThemeFromBackground(resolvedColor)
            if (fromProbe) return fromProbe
          } finally {
            probe.remove()
          }
        }
      }
    }
  } catch {
    // 非标准 DOM 环境下继续回落媒体查询
  }

  try {
    if (win?.matchMedia && win.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark'
    }
  } catch {
    // 忽略媒体查询异常
  }

  return 'light'
}

/** 启动亮度探针：立即同步 `data-theme` 并监听 `document.documentElement[style]` 变化。 */
export function startThemeProbe(options: ThemeProbeOptions = {}): ThemeProbeHandle {
  const doc = options.documentObj !== undefined
    ? options.documentObj
    : (typeof document !== 'undefined' ? document : null)
  const win = options.windowObj !== undefined
    ? options.windowObj
    : (typeof window !== 'undefined' ? window : null)
  const ObserverCtor = options.MutationObserverCtor !== undefined
    ? options.MutationObserverCtor
    : (win && typeof (win as Window & { MutationObserver?: typeof MutationObserver }).MutationObserver === 'function'
        ? (win as Window & { MutationObserver: typeof MutationObserver }).MutationObserver
        : (typeof MutationObserver === 'function' ? MutationObserver : null))

  let currentTheme: ProbeThemeMode = 'light'

  const applyAndNotify = (forceNotify: boolean): ProbeThemeMode => {
    const next = detectThemeFromDocument(doc, win)
    const root = doc?.documentElement
    if (root) {
      if (root.getAttribute('data-theme') !== next) {
        root.setAttribute('data-theme', next)
      }
      if (root.dataset && root.dataset.theme !== next) {
        root.dataset.theme = next
      }
    }
    const changed = next !== currentTheme
    currentTheme = next
    if (changed || forceNotify) {
      try {
        options.onThemeChange?.(next)
      } catch {
        // 忽略订阅方渲染异常
      }
    }
    return next
  }

  applyAndNotify(true)

  let observer: MutationObserver | null = null
  if (doc?.documentElement && ObserverCtor) {
    try {
      observer = new ObserverCtor(() => {
        applyAndNotify(false)
      })
      observer.observe(doc.documentElement, {
        attributes: true,
        attributeFilter: ['style'],
      })
    } catch {
      observer = null
    }
  }

  // 无 `--background` 注入时响应系统浅/深色切换，并在 dispose 时完整清理
  let mediaQueryList: MediaQueryList | null = null
  const onMediaChange = (): void => {
    applyAndNotify(false)
  }
  if (win && typeof win.matchMedia === 'function') {
    try {
      const mql = win.matchMedia('(prefers-color-scheme: dark)')
      if (mql) {
        if (typeof mql.addEventListener === 'function') {
          mql.addEventListener('change', onMediaChange)
          mediaQueryList = mql
        } else if (typeof mql.addListener === 'function') {
          mql.addListener(onMediaChange)
          mediaQueryList = mql
        }
      }
    } catch {
      mediaQueryList = null
    }
  }

  return {
    getTheme() {
      return currentTheme
    },
    refresh() {
      return applyAndNotify(false)
    },
    dispose() {
      if (observer) {
        try {
          observer.disconnect()
        } catch {
          // 忽略销毁异常
        }
        observer = null
      }
      if (mediaQueryList) {
        try {
          if (typeof mediaQueryList.removeEventListener === 'function') {
            mediaQueryList.removeEventListener('change', onMediaChange)
          } else if (typeof mediaQueryList.removeListener === 'function') {
            mediaQueryList.removeListener(onMediaChange)
          }
        } catch {
          // 忽略销毁异常
        }
        mediaQueryList = null
      }
    },
  }
}
