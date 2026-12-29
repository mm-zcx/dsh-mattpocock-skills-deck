/**
 * src/web/features/skills/SkillDetailNav.tsx —— 技能详情阅读器面包屑导航与折叠目录大纲组件
 *
 * 约定：
 *   1. 面包屑清晰展示「技能 › /层1 › /层2 › /当前层」，前序节点均可点击直跳回对应层或返回列表；
 *   2. 目录大纲默认折叠使用原生 `<details>`（所有锚点项常驻 DOM，兼容键盘展开与现有端到端查询）；
 *   3. 当前激活目录项通过 `is-active`、`ms-skills-toc-active`、`data-active="true"` 与 `aria-current="location"` 明确指示。
 */

import * as React from 'react'

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { MarkdownHeading } from './skills-markdown.js'
import type { SkillDetailLayer } from './skills-model.js'

export interface SkillBreadcrumbProps {
  readonly layers: ReadonlyArray<SkillDetailLayer>
  readonly locale: LocaleCode
  readonly onCloseAll: () => void
  readonly onJumpToLayer: (layerId: number) => void
}

export function SkillBreadcrumb({
  layers,
  locale,
  onCloseAll,
  onJumpToLayer,
}: SkillBreadcrumbProps) {
  return (
    <nav
      className="ms-skills-breadcrumb"
      data-testid="skill-detail-breadcrumb"
      aria-label={locale === 'zh' ? '详情导航路径' : 'Detail breadcrumb'}
    >
      <button
        type="button"
        className="ms-skills-crumb-btn"
        data-testid="skill-breadcrumb-list"
        onClick={onCloseAll}
      >
        {locale === 'zh' ? '技能' : 'Skills'}
      </button>
      {layers.map((item, idx) => {
        const isCurrent = idx === layers.length - 1
        return (
          <React.Fragment key={item.layerId}>
            <span className="ms-skills-crumb-sep" aria-hidden="true">›</span>
            {isCurrent ? (
              <span
                className="ms-skills-crumb-current"
                data-testid="skill-breadcrumb-current"
                aria-current="page"
              >
                /{item.skillName}
              </span>
            ) : (
              <button
                type="button"
                className="ms-skills-crumb-btn"
                data-testid={`skill-breadcrumb-item-${idx}`}
                data-layer-id={String(item.layerId)}
                onClick={() => onJumpToLayer(item.layerId)}
              >
                /{item.skillName}
              </button>
            )}
          </React.Fragment>
        )
      })}
    </nav>
  )
}

export interface SkillTocOutlineProps {
  readonly headings: ReadonlyArray<MarkdownHeading>
  readonly activeHeadingIdx: number | null
  readonly tr: TranslateFn
  readonly onJumpToHeading: (headingIndex: number, headingText: string) => void
}

export function SkillTocOutline({
  headings,
  activeHeadingIdx,
  tr,
  onJumpToHeading,
}: SkillTocOutlineProps) {
  if (headings.length === 0) return null
  return (
    <details
      className="ms-skills-toc"
      data-testid="skill-detail-toc"
    >
      <summary
        className="ms-skills-toc-summary"
        data-testid="skill-detail-toc-summary"
      >
        {tr('sd.tocCount', { n: headings.length })}
      </summary>
      <nav className="ms-skills-toc-list" aria-label={tr('sd.toc')}>
        {headings.map((heading) => {
          const isActive = activeHeadingIdx === heading.index
          return (
            <button
              key={heading.id}
              type="button"
              className={`ms-skills-toc-item${isActive ? ' is-active ms-skills-toc-active' : ''}`}
              data-testid={`skill-toc-item-${heading.index}`}
              data-heading-level={String(heading.level)}
              data-active={isActive ? 'true' : 'false'}
              aria-current={isActive ? 'location' : undefined}
              onClick={() => onJumpToHeading(heading.index, heading.text)}
            >
              <span className="ms-pixel-num ms-skills-toc-num">
                {heading.index + 1}.
              </span>
              <span>{heading.text}</span>
            </button>
          )
        })}
      </nav>
    </details>
  )
}
