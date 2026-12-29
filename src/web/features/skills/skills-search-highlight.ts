/**
 * src/web/features/skills/skills-search-highlight.ts —— 技能搜索安全高亮与列表键盘导航纯工具
 *
 * 约定与边界：
 *   1. 严格使用 `React.createElement` 切片渲染 `<mark className="ms-search-mark">`，
 *      严禁 `dangerouslySetInnerHTML`，杜绝任意 HTML 注入；
 *   2. 搜索词在构建正则前必须完整转义元字符，避免用户输入 `.*+?[]()` 抛异常或误匹配；
 *   3. 零裸色值、零 Node 内置模块，仅使用可剥离 TypeScript。
 */

import * as React from 'react'

export interface SearchHighlightPart {
  readonly text: string
  readonly matched: boolean
}

const REGEXP_META_RE = /[.*+?^${}()|[\]\\]/g

/**
 * 转义正则表达式全部元字符，确保用户输入按字面量安全匹配。
 */
export function escapeRegExp(raw: string): string {
  return raw.replace(REGEXP_META_RE, '\\$&')
}

/**
 * 将文本按搜索词（不区分大小写、字面量匹配）切分为普通片段与命中片段。
 * 当文本或去除首尾空白后的搜索词为空时，原样返回单段未命中结果。
 */
export function splitSearchHighlights(
  text: string,
  query: string,
): ReadonlyArray<SearchHighlightPart> {
  if (!text) return []
  const trimmed = query.trim()
  if (!trimmed) return [{ text, matched: false }]

  const pattern = new RegExp(`(${escapeRegExp(trimmed)})`, 'gi')
  const rawParts = text.split(pattern)
  const parts: SearchHighlightPart[] = []
  for (let i = 0; i < rawParts.length; i += 1) {
    const chunk = rawParts[i]
    if (!chunk) continue
    // 使用带单个捕获组的 split 时，奇数索引严格对应正则命中的片段
    parts.push({ text: chunk, matched: i % 2 === 1 })
  }
  return parts.length > 0 ? parts : [{ text, matched: false }]
}

/**
 * 将搜索命中的文本片段安全渲染为纯 React 节点，命中部分包裹 `<mark className="ms-search-mark">`。
 */
export function renderHighlightedText(text: string, query: string): React.ReactNode {
  const parts = splitSearchHighlights(text, query)
  if (parts.length === 0) return text
  if (parts.length === 1 && !parts[0].matched) return text

  return parts.map((part, idx) =>
    part.matched
      ? React.createElement('mark', { key: `m-${idx}`, className: 'ms-search-mark' }, part.text)
      : part.text,
  )
}

/**
 * 根据方向键 / Home / End 计算技能列表的下一个焦点索引（到达首尾时钳制不循环越界）。
 * 非导航键或空列表返回 `null`。
 */
export function resolveSkillListFocusIndex(
  currentIndex: number,
  total: number,
  key: string,
): number | null {
  if (total <= 0) return null
  if (key === 'Home') return 0
  if (key === 'End') return total - 1
  if (key === 'ArrowDown') {
    return currentIndex < 0 ? 0 : Math.min(total - 1, currentIndex + 1)
  }
  if (key === 'ArrowUp') {
    return currentIndex < 0 ? total - 1 : Math.max(0, currentIndex - 1)
  }
  return null
}

/**
 * 在技能列表容器内响应方向键 / Home / End，将焦点移至相邻技能项主按钮。
 * 忽略已定位不到的非主按钮以外元素时，优先按所在行推导当前索引。
 */
export function moveSkillListFocus(
  container: HTMLElement,
  activeElement: Element | null,
  key: string,
): HTMLElement | null {
  const buttons = Array.from(
    container.querySelectorAll('[data-testid^="skill-detail-btn-"]'),
  ) as HTMLElement[]
  if (buttons.length === 0) return null

  let currentIndex = activeElement ? buttons.indexOf(activeElement as HTMLElement) : -1
  if (currentIndex < 0 && activeElement) {
    const rows = Array.from(
      container.querySelectorAll('[data-testid^="skill-row-"]'),
    ) as HTMLElement[]
    currentIndex = rows.findIndex((row) => row.contains(activeElement))
  }

  const nextIndex = resolveSkillListFocusIndex(currentIndex, buttons.length, key)
  if (nextIndex === null) return null

  const target = buttons[nextIndex]
  if (target && typeof target.focus === 'function') {
    target.focus()
    return target
  }
  return null
}
