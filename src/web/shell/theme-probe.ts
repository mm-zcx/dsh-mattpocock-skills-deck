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
    const body = fnMatch[2]
    const nums = (body.match(/[-+]?\d*\.?\d+/g) || []).map(Number)
    const offset = fnName === 'color' && /srgb/i.test(body) ? 0 : 0
    if (nums.length >= 3 + offset) {
      const scale = fnName === 'color' ? 255 : 1
      const [r, g, b] = nums.slice(offset, offset + 3).map((v) => Math.max(0, Math.min(255, v * scale)))
      if ([r, g, b].every((n) => Number.isFinite(n))) {
        return { r, g, b }
      }
    }
  }

  return null
}

/** 按 ITU-R BT.709 计算相对亮度（0 = 纯黑，1 = 纯白）。 */
export function computeRelativeLuminance(rgb: RgbTuple): number {
  const r = rgb.r / 255
  const g = rgb.g / 255
  const b = rgb.b / 255
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function classifyThemeFromBackground(bgValue: string): ProbeThemeMode | null {
  const rgb = parseCssColorToRgb(bgValue)
  if (!rgb) return null
  return computeRelativeLuminance(rgb) < 0.5 ? 'dark' : 'light'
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

        // 在浏览器中若 `--background` 指向嵌套 var(...)，通过临时探针节点读取解析后的 color 值
        if (typeof doc.createElement === 'function') {
          const probe = doc.createElement('span')
          probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #ffffff)'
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
      if (root.dataset) {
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
    },
  }
}
