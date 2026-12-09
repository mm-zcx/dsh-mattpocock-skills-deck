/**
 * src/web/inline/shared-prefs.ts —— 主面板与对话内联快捷状态条共享偏好键常量与纯解析辅助函数
 *
 * 本模块运行在浏览器侧，严格保持零 Node、零后端、零旧客户端依赖，
 * 作为原生 Sidecar 主面板与对话内联快捷状态条之间的偏好键名与值解析唯一契约。
 * 底层持久化统一由 Sidecar 读写 `${PLUGIN_DATA}/ui-prefs.json` 完成。
 */

/** 点击任务动作按钮时的发送方式：直接发送到对话 / 附为待编辑上下文 */
export const PREF_KEY_SEND_MODE = 'matt-deck:antigravity-send-mode' as const

/** 是否在每轮对话回复末尾自动附带超薄快捷状态条（'on' | 'off'） */
export const PREF_KEY_AUTO_INLINE_BAR = 'matt-deck:auto-inline-bar' as const

/** 右侧 Sidecar 面板内胶囊状态条的停靠位置（'bottom' | 'top' | 'hidden'） */
export const PREF_KEY_PANE_BAR_POS = 'matt-deck:pane-bar-pos' as const

/** 界面显示语言（'zh' | 'en'） */
export const PREF_KEY_LOCALE = 'matt-deck:locale' as const

export type SendMode = 'send' | 'context'
export type PaneBarPos = 'bottom' | 'top' | 'hidden'
export type LocaleCode = 'zh' | 'en'

export interface SharedPrefsSnapshot {
  sendMode: SendMode
  autoInlineBar: boolean
  paneBarPos: PaneBarPos
  locale: LocaleCode
}

export function parseSendMode(raw: unknown, fallback: SendMode = 'send'): SendMode {
  if (raw === 'send' || raw === 'context') {
    return raw
  }
  return fallback
}

export function parseAutoInlineBar(raw: unknown, fallback = true): boolean {
  if (raw === 'off') return false
  if (raw === 'on') return true
  return fallback
}

export function serializeAutoInlineBar(enabled: boolean): 'on' | 'off' {
  return enabled ? 'on' : 'off'
}

export function parsePaneBarPos(raw: unknown, fallback: PaneBarPos = 'bottom'): PaneBarPos {
  if (raw === 'bottom' || raw === 'top' || raw === 'hidden') {
    return raw
  }
  return fallback
}

export function parseLocale(raw: unknown, fallback: LocaleCode = 'zh'): LocaleCode {
  if (raw === 'zh' || raw === 'en') {
    return raw
  }
  return fallback
}

export function parseSharedPrefs(
  entries: Record<string, unknown> | null | undefined,
): SharedPrefsSnapshot {
  const src = entries && typeof entries === 'object' ? entries : {}
  return {
    sendMode: parseSendMode(src[PREF_KEY_SEND_MODE], 'send'),
    autoInlineBar: parseAutoInlineBar(src[PREF_KEY_AUTO_INLINE_BAR], true),
    paneBarPos: parsePaneBarPos(src[PREF_KEY_PANE_BAR_POS], 'bottom'),
    locale: parseLocale(src[PREF_KEY_LOCALE], 'zh'),
  }
}
