/**
 * src/web/features/skills/SkillDetailReader.tsx —— 全高内联双语技能详情阅读器与 3 层栈顶视图
 *
 * 约定与边界：
 *   1. 纯 CSS 弹性布局（`flex: 1 1 auto` / `min-height: 0` / 正文独立滚动），严禁 JS 几何量改循环；
 *   2. 只要后端返回中文译文（`layer.zh`），无论当前界面语言为中文还是英文，均渲染 `[data-testid="skill-lang-toggle"]`；
 *   3. 英文态复制 `path`，中文态复制 `pathZh || path`；目录大纲与 Markdown 正文全部经纯 React 元素安全渲染；
 *   4. 点击正文内 `/<skill-name>` 按钮压入新一层详情，顶部提供栈深提示与逐层返回动作。
 */

import * as React from 'react'

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { extractMarkdownHeadings, renderSkillMarkdown } from './skills-markdown.js'
import {
  KNOWN_SKILL_NAME_SET,
  resolveActiveCopyPath,
  SKILL_STACK_MAX,
  type SkillDetailLayer,
} from './skills-model.js'

export interface SkillDetailReaderProps {
  readonly layer: SkillDetailLayer
  readonly stackDepth: number
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly onClose: () => void
  readonly onRetry: () => void
  readonly onToggleLang: () => void
  readonly onCopyPath: () => void
  readonly onTrigger: (skillName: string) => void
  readonly onOpenSkill: (skillName: string) => void
}

export function SkillDetailReader({
  layer,
  stackDepth,
  locale,
  tr,
  onClose,
  onRetry,
  onToggleLang,
  onCopyPath,
  onTrigger,
  onOpenSkill,
}: SkillDetailReaderProps) {
  const bodyRef = React.useRef<HTMLDivElement | null>(null)

  const activeLang: 'en' | 'zh' =
    layer.bodyLang === 'zh' && layer.zh
      ? 'zh'
      : layer.en
        ? 'en'
        : 'zh'

  const activeMarkdown = activeLang === 'zh' ? (layer.zh ?? '') : (layer.en ?? '')
  const canToggleLang = Boolean(layer.phase === 'ready' && layer.zh && layer.en)
  const copyPath = resolveActiveCopyPath(layer)

  const headings = React.useMemo(
    () => (layer.phase === 'ready' ? extractMarkdownHeadings(activeMarkdown) : []),
    [activeMarkdown, layer.phase],
  )

  const renderedMarkdown = React.useMemo(
    () =>
      layer.phase === 'ready'
        ? renderSkillMarkdown({
            md: activeMarkdown,
            lang: activeLang,
            skillNames: KNOWN_SKILL_NAME_SET,
            onOpenSkill,
          })
        : null,
    [activeLang, activeMarkdown, layer.phase, onOpenSkill],
  )

  React.useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0
    }
  }, [layer.layerId, activeLang])

  const handleScrollToTop = (): void => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0
    }
  }

  const handleJumpToHeading = (headingIndex: number): void => {
    const container = bodyRef.current
    if (!container) return
    const target = container.querySelector(`[data-heading-idx="${headingIndex}"]`) as
      | (Element & { offsetTop?: number; scrollIntoView?: (arg?: unknown) => void })
      | null
    if (!target) return
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'start' })
    } else if (typeof target.offsetTop === 'number') {
      container.scrollTop = Math.max(0, target.offsetTop - 8)
    }
  }

  const backLabel = stackDepth > 1
    ? (locale === 'zh' ? '← 返回上一层' : '← Back')
    : tr('sd.close')

  return (
    <section
      className="ms-skills-reader ms-pixel-card"
      data-testid="skill-detail-reader"
      data-skill-name={layer.skillName}
      data-phase={layer.phase}
      aria-label={`/${layer.skillName}`}
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: '1 1 auto',
        minHeight: 0,
        overflow: 'hidden',
        padding: 0,
        gap: 0,
      }}
    >
      <header
        className="ms-skills-reader-top"
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '6px',
          padding: '8px 10px',
          borderBottom: '1px solid var(--ms-border)',
          background: 'var(--ms-secondary)',
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          className="ms-btn"
          data-testid="skill-detail-back"
          onClick={onClose}
        >
          {backLabel}
        </button>

        <strong
          className="ms-skills-reader-title"
          data-testid="skill-detail-title"
          style={{
            fontFamily: 'var(--ms-font-mono)',
            fontSize: '12.5px',
            minWidth: 0,
            wordBreak: 'break-word',
          }}
        >
          /{layer.skillName}
        </strong>

        <span
          className="ms-pixel-badge ms-skills-stack-badge"
          data-testid="skill-stack-depth"
          data-stack-depth={String(stackDepth)}
          data-stack-max={String(SKILL_STACK_MAX)}
        >
          {tr('sd.stack', { n: String(stackDepth), m: String(SKILL_STACK_MAX) })}
        </span>

        <span style={{ flex: '1 1 auto' }} />

        {canToggleLang && (
          <button
            type="button"
            className={`ms-btn ${activeLang === 'zh' ? 'is-active' : ''}`}
            data-testid="skill-lang-toggle"
            data-body-lang={activeLang}
            aria-pressed={activeLang === 'zh'}
            onClick={onToggleLang}
          >
            {activeLang === 'en' ? tr('sd.toZh') : tr('sd.toEn')}
          </button>
        )}
      </header>

      <div
        ref={bodyRef}
        className="ms-skills-reader-body"
        data-testid="skill-detail-body"
        style={{
          flex: '1 1 auto',
          minHeight: 0,
          overflowY: 'auto',
          padding: '10px 12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        {layer.phase === 'loading' && (
          <div className="ms-loading" data-testid="skill-detail-loading">
            {tr('sd.fetch')}
          </div>
        )}

        {layer.phase === 'error' && (
          <div className="ms-error-card" role="alert" data-testid="skill-detail-error">
            <p className="ms-muted-text" style={{ marginTop: 0 }}>
              {layer.errorMessage || tr('sd.fail')}
            </p>
            <div className="ms-action-row">
              <button
                type="button"
                className="ms-btn is-active"
                data-testid="skill-detail-retry"
                onClick={onRetry}
              >
                {tr('sd.retry')}
              </button>
              <button
                type="button"
                className="ms-btn"
                data-testid="skill-detail-error-close"
                onClick={onClose}
              >
                {tr('sd.dismiss')}
              </button>
            </div>
          </div>
        )}

        {layer.phase === 'ready' && (
          <>
            {headings.length > 0 && (
              <nav
                className="ms-skills-toc"
                data-testid="skill-detail-toc"
                aria-label={tr('sd.toc')}
                style={{
                  padding: '8px 10px',
                  borderRadius: '6px',
                  border: '1px solid var(--ms-border)',
                  background: 'var(--ms-bg)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                }}
              >
                <div style={{ fontSize: '11.5px', fontWeight: 700, marginBottom: '2px' }}>
                  {tr('sd.toc')}
                </div>
                {headings.map((heading) => (
                  <button
                    key={heading.id}
                    type="button"
                    className="ms-skills-toc-item"
                    data-testid={`skill-toc-item-${heading.index}`}
                    data-heading-level={String(heading.level)}
                    onClick={() => handleJumpToHeading(heading.index)}
                    style={{
                      textAlign: 'left',
                      background: 'transparent',
                      border: 'none',
                      padding: heading.level === 3 ? '2px 4px 2px 14px' : '2px 4px',
                      color: 'var(--ms-fg)',
                      fontSize: '12px',
                      cursor: 'pointer',
                    }}
                  >
                    <span className="ms-pixel-num" style={{ marginRight: '6px' }}>
                      {heading.index + 1}.
                    </span>
                    <span>{heading.text}</span>
                  </button>
                ))}
              </nav>
            )}

            {renderedMarkdown}
          </>
        )}
      </div>

      <footer
        className="ms-skills-reader-bot"
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '6px',
          padding: '8px 10px',
          borderTop: '1px solid var(--ms-border)',
          background: 'var(--ms-secondary)',
          flexShrink: 0,
        }}
      >
        <button
          type="button"
          className="ms-btn"
          data-testid="skill-copy-path"
          disabled={!copyPath}
          title={copyPath ?? undefined}
          onClick={() => void onCopyPath()}
        >
          {layer.copied ? tr('sd.copied') : tr('sd.copyPath')}
        </button>

        <button
          type="button"
          className="ms-btn"
          data-testid="skill-scroll-top"
          onClick={handleScrollToTop}
        >
          {tr('sd.top')}
        </button>

        <span style={{ flex: '1 1 auto' }} />

        <button
          type="button"
          className="ms-btn is-active"
          data-testid="skill-detail-trigger"
          onClick={() => onTrigger(layer.skillName)}
        >
          {tr('sd.injectChat')}
        </button>
      </footer>
    </section>
  )
}
