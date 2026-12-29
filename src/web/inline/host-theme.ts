/**
 * src/web/inline/host-theme.ts —— 对话内联 MCP App 共用宿主主题同步工具
 *
 * 为什么单独抽出：
 *   status-bar 与 suggest-bubble 都是独立打包的单文件内联视图，宿主环境既可能显式下发
 *   ctx.theme 与样式变量，也可能在初始挂载或降级预览时省略 ctx.theme。
 *   统一在这里结合系统 prefers-color-scheme 做亮/暗兜底，保证零裸色值的 CSS 始终命中
 *   tokens.css 对应的 :root[data-theme="light" | "dark"] 色阶，避免深色宿主出现浅底白块。
 */

import {
  applyDocumentTheme,
  applyHostStyleVariables,
  type App,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps'

type ThemeMode = 'light' | 'dark'

const DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)'

function resolveSystemTheme(): ThemeMode {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light'
  }
  try {
    return window.matchMedia(DARK_MEDIA_QUERY).matches ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

function applyResolvedTheme(theme: ThemeMode): void {
  try {
    applyDocumentTheme(theme)
  } catch {
    // 宿主沙箱可能拒绝部分文档主题写入，仍需通过 data-theme 让本地令牌兜底生效。
  }
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.theme = theme
  }
}

/**
 * 绑定宿主上下文与系统色彩偏好监听，并在组件卸载时返回清理函数。
 * 约定：宿主显式下发的 theme 优先级高于系统 prefers-color-scheme 探测值。
 */
export function createHostThemeSync(app: App): {
  syncHost: (ctx: McpUiHostContext | undefined) => void
  dispose: () => void
} {
  let hasHostTheme = false

  const syncHost = (ctx: McpUiHostContext | undefined) => {
    if (ctx?.theme === 'light' || ctx?.theme === 'dark') {
      hasHostTheme = true
      applyResolvedTheme(ctx.theme)
    } else if (!hasHostTheme) {
      applyResolvedTheme(resolveSystemTheme())
    }
    if (ctx?.styles?.variables) {
      try {
        applyHostStyleVariables(ctx.styles.variables)
      } catch {
        // 忽略不受支持的宿主变量注入，保留 tokens.css 内置高对比兜底值。
      }
    }
  }

  // 挂载阶段先同步一次系统主题，避免等待宿主握手完成前闪烁到错误的默认底色。
  applyResolvedTheme(resolveSystemTheme())

  let mediaQuery: MediaQueryList | null = null
  const handleMediaChange = (event: MediaQueryListEvent) => {
    if (hasHostTheme) return
    applyResolvedTheme(event.matches ? 'dark' : 'light')
  }

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    try {
      mediaQuery = window.matchMedia(DARK_MEDIA_QUERY)
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', handleMediaChange)
      }
    } catch {
      mediaQuery = null
    }
  }

  app.onhostcontextchanged = syncHost

  const dispose = () => {
    if (mediaQuery && typeof mediaQuery.removeEventListener === 'function') {
      try {
        mediaQuery.removeEventListener('change', handleMediaChange)
      } catch {
        // 清理阶段忽略沙箱销毁异常，防止影响卸载流程。
      }
    }
  }

  return { syncHost, dispose }
}
