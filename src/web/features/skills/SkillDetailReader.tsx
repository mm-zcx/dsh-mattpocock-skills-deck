/**
 * src/web/features/skills/SkillDetailReader.tsx —— 全高内联双语技能详情阅读器与 3 层栈顶视图
 *
 * 约定与边界：
 *   1. 纯 CSS 弹性布局（`flex: 1 1 auto` / `min-height: 0` / 正文独立滚动），严禁 JS 几何量改循环；
 *   2. 只要后端返回中文译文（`layer.zh`）与英文原文（`layer.en`），均渲染 `[data-testid="skill-lang-toggle"]`；
 *   3. 顶部提供可点击面包屑导航（`SkillBreadcrumb`）与 `Escape` 逐层退出（忽略输入法组词态）；
 *   4. 返回上一层精确恢复滚动位置与原交叉引用焦点；TOC 跳转高亮采用双相位 CSS 关键帧，零 JS 定时器。
 */

import * as React from 'react'

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { SkillBreadcrumb, SkillTocOutline } from './SkillDetailNav.js'
import { extractMarkdownHeadings, renderSkillMarkdown } from './skills-markdown.js'
import {
  isImeComposingKeyEvent,
  KNOWN_SKILL_NAME_SET,
  resolveActiveCopyPath,
  SKILL_STACK_MAX,
  type SkillDetailLayer,
  type SkillOpenOrigin,
  type SkillPendingRestore,
  type SkillTriggerFeedback,
} from './skills-model.js'

export interface SkillDetailReaderProps {
  readonly layer: SkillDetailLayer
  readonly stack: ReadonlyArray<SkillDetailLayer>
  readonly stackDepth: number
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly triggerFeedback?: SkillTriggerFeedback | null
  readonly triggeringSkillName?: string | null
  readonly onClose: () => void
  readonly onJumpToLayer?: (layerId: number) => void
  readonly onCloseAll?: () => void
  readonly onRetry: () => void
  readonly onToggleLang: () => void
  readonly onCopyPath: () => void
  readonly onTrigger: (skillName: string) => void
  readonly onOpenSkill: (skillName: string, origin?: SkillOpenOrigin) => void
  readonly onOpenExternalUrl?: (url: string) => void
  readonly onRecordScroll?: (layerId: number, scrollTop: number) => void
  readonly onConsumeRestore?: (layerId: number) => SkillPendingRestore | null
  readonly onAnnounce?: (message: string) => void
}

function clearHeadingHighlight(container: HTMLElement | null): void {
  if (!container) return
  for (const el of container.querySelectorAll('[data-toc-target]')) {
    el.removeAttribute('data-toc-target')
    el.classList.remove('ms-skills-heading-lit-a', 'ms-skills-heading-lit-b')
  }
}

export function SkillDetailReader({
  layer,
  stack,
  stackDepth,
  locale,
  tr,
  triggerFeedback,
  triggeringSkillName,
  onClose,
  onJumpToLayer,
  onCloseAll,
  onRetry,
  onToggleLang,
  onCopyPath,
  onTrigger,
  onOpenSkill,
  onOpenExternalUrl,
  onRecordScroll,
  onConsumeRestore,
  onAnnounce,
}: SkillDetailReaderProps) {
  const bodyRef = React.useRef<HTMLDivElement | null>(null)
  const backBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const prevLayerIdRef = React.useRef<number | null>(null)
  const prevLangRef = React.useRef<'en' | 'zh' | null>(null)
  const pendingRestoreRef = React.useRef<SkillPendingRestore | null>(null)
  const litPhaseRef = React.useRef<'a' | 'b'>('b')
  const [activeHeadingIdx, setActiveHeadingIdx] = React.useState<number | null>(null)

  const activeLang: 'en' | 'zh' =
    layer.bodyLang === 'zh' && layer.zh ? 'zh' : layer.en ? 'en' : 'zh'
  const activeMarkdown = activeLang === 'zh' ? (layer.zh ?? '') : (layer.en ?? '')
  const canToggleLang = Boolean(layer.phase === 'ready' && layer.zh && layer.en)
  const copyPath = resolveActiveCopyPath(layer)

  const handleOpenSkillFromDoc = React.useCallback(
    (skillName: string): void => {
      onOpenSkill(skillName, {
        from: 'ref',
        scrollTop: bodyRef.current?.scrollTop ?? 0,
        sourceSkillName: layer.skillName,
      })
    },
    [layer.skillName, onOpenSkill],
  )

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
            onOpenSkill: handleOpenSkillFromDoc,
            onOpenExternalUrl,
          })
        : null,
    [activeLang, activeMarkdown, handleOpenSkillFromDoc, layer.phase, onOpenExternalUrl],
  )

  // 全局监听 Escape 逐层退出（严格忽略输入法组词态、组合键、外壳浮层与已被子控件消费的按键）
  React.useEffect(() => {
    const doc = bodyRef.current?.ownerDocument ?? (typeof document !== 'undefined' ? document : null)
    if (!doc) return
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeComposingKeyEvent(event)) return
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      const dialogs = doc.querySelectorAll('[role="dialog"], [role="alertdialog"]')
      if (Array.from(dialogs).some((el) => !el.hasAttribute('hidden'))) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    doc.addEventListener('keydown', handleKeyDown)
    return () => doc.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  // 区分「新压栈」「退栈返回恢复」「同层切换语种」，确保滚动位置与焦点精确还原
  React.useEffect(() => {
    const container = bodyRef.current
    const layerChanged = prevLayerIdRef.current !== layer.layerId
    const langChanged = !layerChanged && prevLangRef.current !== null && prevLangRef.current !== activeLang
    prevLayerIdRef.current = layer.layerId
    prevLangRef.current = activeLang

    if (layerChanged) {
      setActiveHeadingIdx(null)
      clearHeadingHighlight(container)
      const restore = onConsumeRestore?.(layer.layerId) ?? null
      pendingRestoreRef.current = restore
      if (!restore) {
        if (container) container.scrollTop = 0
        backBtnRef.current?.focus?.()
        return
      }
    } else if (langChanged) {
      pendingRestoreRef.current = null
      setActiveHeadingIdx(null)
      clearHeadingHighlight(container)
      if (container) container.scrollTop = 0
      return
    }

    const pending = pendingRestoreRef.current
    if (!pending || pending.layerId !== layer.layerId || layer.phase === 'loading') return
    pendingRestoreRef.current = null
    if (container) container.scrollTop = pending.scrollTop
    const focusTarget = pending.focusSelector && container
      ? (container.querySelector(pending.focusSelector) as HTMLElement | null)
      : null
    if (focusTarget && typeof focusTarget.focus === 'function') focusTarget.focus()
    else backBtnRef.current?.focus?.()
  }, [activeLang, layer.layerId, layer.phase, onConsumeRestore])

  const handleBodyScroll = (e: React.UIEvent<HTMLDivElement>): void => {
    const container = e.currentTarget
    onRecordScroll?.(layer.layerId, container.scrollTop)
    if (headings.length === 0 || !(container.scrollHeight > container.clientHeight)) return
    let currentIdx: number | null = null
    for (const h of headings) {
      const el = container.querySelector(`[data-heading-idx="${h.index}"]`) as (Element & { offsetTop?: number }) | null
      if (el && typeof el.offsetTop === 'number' && el.offsetTop <= container.scrollTop + 24) currentIdx = h.index
    }
    if (currentIdx !== null) setActiveHeadingIdx((prev) => (prev === currentIdx ? prev : currentIdx))
  }

  const handleScrollToTop = (): void => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0
      onRecordScroll?.(layer.layerId, 0)
    }
    setActiveHeadingIdx(null)
    clearHeadingHighlight(bodyRef.current)
  }

  const handleJumpToHeading = (headingIndex: number, headingText: string): void => {
    const container = bodyRef.current
    const target = container?.querySelector(`[data-heading-idx="${headingIndex}"]`) as
      | (HTMLElement & { offsetTop?: number; scrollIntoView?: (arg?: unknown) => void })
      | null
    if (!container || !target) return

    setActiveHeadingIdx(headingIndex)
    const nextPhase: 'a' | 'b' = litPhaseRef.current === 'a' ? 'b' : 'a'
    litPhaseRef.current = nextPhase
    clearHeadingHighlight(container)
    target.setAttribute('data-toc-target', nextPhase)
    target.classList.add(nextPhase === 'a' ? 'ms-skills-heading-lit-a' : 'ms-skills-heading-lit-b')

    if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'start' })
    else if (typeof target.offsetTop === 'number') container.scrollTop = Math.max(0, target.offsetTop - 8)
    onRecordScroll?.(layer.layerId, container.scrollTop)

    target.setAttribute('tabindex', '-1')
    if (typeof target.focus === 'function') {
      try { target.focus({ preventScroll: true }) } catch { target.focus() }
    }
    onAnnounce?.(locale === 'zh' ? `已跳转到章节：${headingText}` : `Jumped to section: ${headingText}`)
  }

  const backLabel = stackDepth > 1 ? (locale === 'zh' ? '← 返回上一层' : '← Back') : tr('sd.close')
  const isSendingThis = triggeringSkillName === layer.skillName
  const sentState = !isSendingThis && triggerFeedback && triggerFeedback.skillName === layer.skillName ? triggerFeedback.status : null
  const triggerLabel = isSendingThis
    ? (locale === 'zh' ? '发送中…' : 'Sending…')
    : sentState === 'done'
      ? (locale === 'zh' ? '已发送' : 'Sent')
      : sentState === 'error'
        ? (locale === 'zh' ? '发送失败' : 'Failed')
        : tr('sd.injectChat')

  return (
    <section
      className="ms-skills-reader ms-pixel-card"
      data-testid="skill-detail-reader"
      data-skill-name={layer.skillName}
      data-phase={layer.phase}
      aria-label={`/${layer.skillName}`}
    >
      <header className="ms-skills-reader-top">
        <button ref={backBtnRef} type="button" className="ms-btn is-ghost" data-testid="skill-detail-back" onClick={onClose}>
          {backLabel}
        </button>
        <strong className="ms-skills-reader-title" data-testid="skill-detail-title">/{layer.skillName}</strong>
        <span
          className="ms-pixel-badge ms-skills-stack-badge"
          data-testid="skill-stack-depth"
          data-stack-depth={String(stackDepth)}
          data-stack-max={String(SKILL_STACK_MAX)}
        >
          {tr('sd.stack', { n: String(stackDepth), m: String(SKILL_STACK_MAX) })}
        </span>
        <span className="ms-skills-spacer" />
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
        <SkillBreadcrumb
          layers={stack.length > 0 ? stack : [layer]}
          locale={locale}
          onCloseAll={() => (onCloseAll ? onCloseAll() : onClose())}
          onJumpToLayer={(id) => (onJumpToLayer ? onJumpToLayer(id) : onClose())}
        />
      </header>

      <div ref={bodyRef} className="ms-skills-reader-body" data-testid="skill-detail-body" onScroll={handleBodyScroll}>
        {layer.phase === 'loading' && (
          <div className="ms-loading" data-testid="skill-detail-loading">{tr('sd.fetch')}</div>
        )}
        {layer.phase === 'error' && (
          <div className="ms-error-card" role="alert" data-testid="skill-detail-error">
            <p className="ms-muted-text ms-skills-error-desc">{layer.errorMessage || tr('sd.fail')}</p>
            <div className="ms-action-row">
              <button type="button" className="ms-btn is-primary" data-testid="skill-detail-retry" onClick={onRetry}>
                {tr('sd.retry')}
              </button>
              <button type="button" className="ms-btn" data-testid="skill-detail-error-close" onClick={onClose}>
                {tr('sd.dismiss')}
              </button>
            </div>
          </div>
        )}
        {layer.phase === 'ready' && (
          <>
            <SkillTocOutline
              headings={headings}
              activeHeadingIdx={activeHeadingIdx}
              tr={tr}
              onJumpToHeading={handleJumpToHeading}
            />
            {renderedMarkdown}
          </>
        )}
      </div>

      <footer className="ms-skills-reader-bot">
        <button
          type="button"
          className={`ms-btn${layer.copied ? ' is-active' : ''}`}
          data-testid="skill-copy-path"
          data-copied={layer.copied ? 'true' : 'false'}
          disabled={!copyPath}
          title={copyPath ?? undefined}
          onClick={() => void onCopyPath()}
        >
          {layer.copied ? tr('sd.copied') : tr('sd.copyPath')}
        </button>
        <button type="button" className="ms-btn is-ghost" data-testid="skill-scroll-top" onClick={handleScrollToTop}>
          {tr('sd.top')}
        </button>
        <span className="ms-skills-spacer" />
        <button
          type="button"
          className={`ms-btn is-primary${sentState === 'done' ? ' is-sent' : sentState === 'error' ? ' is-send-error' : ''}`}
          data-testid="skill-detail-trigger"
          data-sent={sentState ?? undefined}
          disabled={Boolean(triggeringSkillName)}
          aria-busy={isSendingThis ? 'true' : undefined}
          onClick={() => onTrigger(layer.skillName)}
        >
          {triggerLabel}
        </button>
      </footer>
    </section>
  )
}
