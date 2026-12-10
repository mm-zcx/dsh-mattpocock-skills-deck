/**
 * src/web/features/skills/skills-markdown.ts —— 双语技能文档安全 Markdown 适配层
 *
 * 复用 `src/web/shared/safe-markdown.ts` 通用安全解析与渲染内核，
 * 在其上注入 `/<skill-name>`、反引号技能名与双引号已知技能名的交叉引用按钮解析，
 * 保持 `extractMarkdownHeadings` / `renderSkillMarkdown` 既有导出签名与 `phase3-t4` 零回归。
 */

import * as React from 'react'

import {
  extractMarkdownHeadings as extractSharedMarkdownHeadings,
  renderSafeMarkdown,
  type MarkdownHeading,
  type SafeMarkdownInlineHooks,
} from '../../shared/safe-markdown.js'

export type { MarkdownHeading }

export interface RenderSkillMarkdownOptions {
  readonly md: string
  readonly lang: 'en' | 'zh'
  readonly skillNames: ReadonlySet<string>
  readonly onOpenSkill?: (skillName: string) => void
  readonly onOpenExternalUrl?: (url: string) => void
}

/**
 * 纯函数提取技能 Markdown 正文中的 H2 / H3 目录大纲（跳过 ``` 围栏代码块）。
 */
export function extractMarkdownHeadings(md: string | null | undefined): MarkdownHeading[] {
  return extractSharedMarkdownHeadings(md, 'ms-skill-h')
}

/**
 * 将技能文档 Markdown 安全渲染为纯 React 元素树（禁止 `dangerouslySetInnerHTML`）。
 */
export function renderSkillMarkdown({
  md,
  lang,
  skillNames,
  onOpenSkill,
  onOpenExternalUrl,
}: RenderSkillMarkdownOptions): React.ReactElement {
  const h = React.createElement

  const resolveKnownSkill = (rawToken: string): string | null => {
    if (typeof onOpenSkill !== 'function') return null
    const trimmed = String(rawToken || '').trim()
    const name = trimmed.startsWith('/') ? trimmed.slice(1) : trimmed
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) return null
    return skillNames.has(name) ? name : null
  }

  const renderSkillRefButton = (
    skillName: string,
    label: string,
    asCode: boolean,
    nextKey: () => string,
  ): React.ReactElement =>
    h(
      'button',
      {
        key: nextKey(),
        type: 'button',
        className: 'ms-skills-ref-btn',
        'data-skill-ref': skillName,
        'aria-label': `/${skillName}`,
        onClick: () => onOpenSkill?.(skillName),
      },
      asCode ? h('code', null, label) : label,
    )

  const inlineHooks: SafeMarkdownInlineHooks = {
    resolveCodeAtom(code, inLink, nextKey) {
      if (inLink) return null
      const ref = resolveKnownSkill(code)
      return ref ? renderSkillRefButton(ref, code, true, nextKey) : null
    },
    transformAfterLinks(rest, mark, nextKey) {
      // 双引号写入的已知技能名（如 "grilling"）
      let next = rest.replace(/(?<!\\)"([^"\n]{1,64})"/g, (all, inner: string) => {
        const ref = resolveKnownSkill(inner)
        if (!ref) return all
        return `"${mark(renderSkillRefButton(ref, inner, false, nextKey))}"`
      })

      // 普通正文中的 /<skill-name> 交叉引用（最长词边界贪婪匹配，不拆前缀）
      next = next.replace(/\/([A-Za-z0-9][A-Za-z0-9_-]*)/g, (all, _name: string, offset: number, whole: string) => {
        const before = offset > 0 ? whole.charAt(offset - 1) : ''
        const end = offset + all.length
        const after = end < whole.length ? whole.charAt(end) : ''
        if (
          (before && /[A-Za-z0-9_./]/.test(before))
          || (after && /[A-Za-z0-9_/-]/.test(after))
          || (after === '.' && /[A-Za-z]/.test(whole.charAt(end + 1) || ''))
        ) {
          return all
        }
        const ref = resolveKnownSkill(all)
        return ref ? mark(renderSkillRefButton(ref, all, false, nextKey)) : all
      })
      return next
    },
  }

  return renderSafeMarkdown({
    md,
    className: 'ms-skills-md',
    testId: 'skill-detail-markdown',
    dataLang: lang,
    headingIdPrefix: 'ms-skill-h',
    onOpenExternalUrl,
    inlineHooks,
  })
}
