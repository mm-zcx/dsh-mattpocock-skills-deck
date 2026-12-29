/**
 * src/web/features/skills/SkillsList.tsx —— 原生单列表技能目录视图（轻搜索 + 重要度分段过滤 + 未安装降权）
 *
 * 约定：
 *   - 顶部提供带内联清空按钮与 `Escape` 清空（忽略输入法组词态）的轻搜索框，以及重要度分段过滤（默认 `all`）；
 *   - 空筛选结果给出包含当前关键词、分类与总数的重置引导文案，重置后焦点归还搜索框；
 *   - 从详情返回列表时同步恢复外层滚动位置与原打开按钮焦点；适配 280px–480px 窄侧栏。
 */

import * as React from 'react'

import type { MattSkillImportance } from '../../../shared/matt-skills.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import {
  buildEmptyFilterGuidance,
  findScrollableAncestor,
  isImeComposingKeyEvent,
  type SkillCatalogItem,
  type SkillOpenOrigin,
  type SkillPendingRestore,
  type SkillTriggerFeedback,
} from './skills-model.js'
import { moveSkillListFocus, renderHighlightedText } from './skills-search-highlight.js'

export interface SkillsListProps {
  readonly items: ReadonlyArray<SkillCatalogItem>
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly loading: boolean
  readonly error: string | null
  readonly triggerFeedback?: SkillTriggerFeedback | null
  readonly triggeringSkillName?: string | null
  readonly listRootRef?: React.RefObject<HTMLDivElement | null>
  readonly onReload: () => void
  readonly onOpenDetail: (skillName: string, origin?: SkillOpenOrigin) => void
  readonly onTrigger: (skillName: string) => void
  readonly onAnnounce?: (message: string) => void
  readonly onConsumeRestore?: () => SkillPendingRestore | null
}

type ImportanceFilter = 'all' | MattSkillImportance

const FILTER_OPTIONS: ReadonlyArray<{
  readonly key: ImportanceFilter
  readonly labelKey: string
  readonly tipKey?: string
}> = [
  { key: 'all', labelKey: 'sd.imp.all' },
  { key: 'core', labelKey: 'sd.imp.core', tipKey: 'sd.imp.coreTip' },
  { key: 'common', labelKey: 'sd.imp.common', tipKey: 'sd.imp.commonTip' },
  { key: 'rare', labelKey: 'sd.imp.rare', tipKey: 'sd.imp.rareTip' },
]

export function SkillsList({
  items,
  locale,
  tr,
  loading,
  error,
  triggerFeedback,
  triggeringSkillName,
  listRootRef,
  onReload,
  onOpenDetail,
  onTrigger,
  onAnnounce,
  onConsumeRestore,
}: SkillsListProps) {
  const [searchQuery, setSearchQuery] = React.useState('')
  const [importanceFilter, setImportanceFilter] = React.useState<ImportanceFilter>('all')
  const searchInputRef = React.useRef<HTMLInputElement | null>(null)
  const localRootRef = React.useRef<HTMLDivElement | null>(null)
  const rootRef = listRootRef ?? localRootRef
  const filterInteractedRef = React.useRef(false)

  const filteredItems = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return items.filter((item) => {
      if (importanceFilter !== 'all' && item.importance !== importanceFilter) return false
      if (!q) return true
      const desc = tr(`skilldesc.${item.name}`).toLowerCase()
      return item.name.toLowerCase().includes(q) || `/${item.name.toLowerCase()}`.includes(q) || desc.includes(q)
    })
  }, [importanceFilter, items, searchQuery, tr])

  const trimmedQuery = searchQuery.trim()
  const hasActiveFilter = trimmedQuery.length > 0 || importanceFilter !== 'all'
  const activeImpOpt = FILTER_OPTIONS.find((opt) => opt.key === importanceFilter)
  const activeImpLabel = activeImpOpt ? tr(activeImpOpt.labelKey) : tr('sd.imp.all')

  React.useEffect(() => {
    const pending = onConsumeRestore?.()
    if (!pending) return
    const rootEl = rootRef.current
    const scroller = pending.fallbackElement ?? findScrollableAncestor(rootEl)
    if (scroller) {
      scroller.scrollTop = pending.scrollTop
    }
    if (pending.focusSelector && rootEl) {
      const scope = rootEl.parentElement ?? rootEl
      const target = scope.querySelector(pending.focusSelector) as HTMLElement | null
      if (target && typeof target.focus === 'function') {
        target.focus()
      }
    }
  }, [onConsumeRestore, rootRef])

  React.useEffect(() => {
    if (!filterInteractedRef.current || !onAnnounce) return
    onAnnounce(
      locale === 'zh'
        ? `当前匹配 ${filteredItems.length} 项，共 ${items.length} 项技能`
        : `Showing ${filteredItems.length} of ${items.length} skills`,
    )
  }, [filteredItems.length, items.length, locale, onAnnounce])

  const clearSearchAndFocus = (): void => {
    filterInteractedRef.current = true
    setSearchQuery('')
    searchInputRef.current?.focus()
  }

  const resetFilters = (): void => {
    filterInteractedRef.current = true
    setSearchQuery('')
    setImportanceFilter('all')
    searchInputRef.current?.focus()
  }

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key !== 'Escape') return
    if (isImeComposingKeyEvent(e)) return
    if (searchQuery.length === 0) return
    e.preventDefault()
    e.stopPropagation()
    clearSearchAndFocus()
  }

  const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (isImeComposingKeyEvent(e)) return
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
    const active = e.currentTarget.ownerDocument?.activeElement ?? null
    const moved = moveSkillListFocus(e.currentTarget, active, e.key)
    if (moved) {
      e.preventDefault()
    }
  }

  const emptyGuidance = buildEmptyFilterGuidance({
    query: searchQuery,
    importance: importanceFilter,
    importanceLabel: activeImpLabel,
    totalCount: items.length,
    locale,
  })

  return (
    <div
      ref={rootRef}
      className="ms-skills-list-wrap"
      data-testid="skills-list-view"
    >
      <div className="ms-skills-list-header">
        <div className="ms-skills-list-title-group">
          <span className="ms-skills-list-title">
            {tr('sd.listTitle')}
          </span>
          <span
            className="ms-skills-result-count ms-pixel-num"
            data-testid="skills-result-count"
          >
            {hasActiveFilter ? `${filteredItems.length} / ${items.length}` : String(items.length)}
          </span>
          {trimmedQuery.length > 0 && (
            <span
              className="ms-skills-match-count ms-muted-text"
              data-testid="skills-match-count"
              role="status"
              aria-live="polite"
            >
              {tr('skills.matchCount', { count: filteredItems.length })}
            </span>
          )}
        </div>

        <div
          className="ms-skills-legend"
          aria-label={locale === 'zh' ? '重要程度图例' : 'Importance legend'}
        >
          <span className="ms-skills-legend-item" title={tr('sd.imp.coreTip')}>
            <span className="ms-skills-dot" data-importance="core" aria-hidden="true" />
            <span>{tr('sd.imp.core')}</span>
          </span>
          <span className="ms-skills-legend-item" title={tr('sd.imp.commonTip')}>
            <span className="ms-skills-dot" data-importance="common" aria-hidden="true" />
            <span>{tr('sd.imp.common')}</span>
          </span>
          <span className="ms-skills-legend-item" title={tr('sd.imp.rareTip')}>
            <span className="ms-skills-dot" data-importance="rare" aria-hidden="true" />
            <span>{tr('sd.imp.rare')}</span>
          </span>
          <span className="ms-skills-legend-item" title={tr('sd.imp.starTip')}>
            <span className="ms-skills-star" aria-hidden="true">★</span>
            <span>{tr('sd.imp.star')}</span>
          </span>
        </div>
      </div>

      <div className="ms-skills-toolbar">
        <div className="ms-skills-search-box">
          <input
            ref={searchInputRef}
            type="text"
            className={`ms-path-input ms-skills-search-input${searchQuery.length > 0 ? ' has-clear' : ''}`}
            data-testid="skills-search-input"
            aria-label={tr('sd.searchAria')}
            value={searchQuery}
            onChange={(e) => {
              filterInteractedRef.current = true
              setSearchQuery(e.target.value)
            }}
            onKeyDown={handleSearchKeyDown}
            placeholder={tr('sd.searchPlaceholder')}
          />
          {searchQuery.length > 0 && (
            <button
              type="button"
              className="ms-skills-search-clear"
              data-testid="skills-search-clear"
              aria-label={locale === 'zh' ? '清空搜索词' : 'Clear search'}
              title={locale === 'zh' ? '清空搜索词（Esc）' : 'Clear search (Esc)'}
              onClick={clearSearchAndFocus}
            >
              ✕
            </button>
          )}
        </div>

        <div
          className="ms-segmented-group ms-skills-imp-filter"
          role="group"
          aria-label={locale === 'zh' ? '按重要程度筛选技能' : 'Filter skills by importance'}
        >
          {FILTER_OPTIONS.map((opt) => {
            const active = importanceFilter === opt.key
            return (
              <button
                key={opt.key}
                type="button"
                className={`ms-seg-btn ${active ? 'is-active' : ''}`}
                data-testid={`skills-imp-filter-${opt.key}`}
                aria-pressed={active}
                title={opt.tipKey ? tr(opt.tipKey) : undefined}
                onClick={() => {
                  filterInteractedRef.current = true
                  setImportanceFilter(opt.key)
                }}
              >
                {tr(opt.labelKey)}
              </button>
            )
          })}
        </div>
      </div>

      {error && (
        <div className="ms-error-card ms-skills-list-error" role="alert">
          <span className="ms-muted-text ms-skills-error-text">{error}</span>
          <button
            type="button"
            className="ms-btn"
            data-testid="skills-list-retry"
            disabled={loading}
            onClick={onReload}
          >
            {tr('sd.retry')}
          </button>
        </div>
      )}

      {filteredItems.length === 0 ? (
        <div className="ms-empty-state ms-skills-empty-filter" data-testid="skills-empty-filter">
          <p className="ms-muted-text ms-skills-empty-title">{tr('sd.emptyFilter')}</p>
          <p className="ms-muted-text ms-skills-empty-text" data-testid="skills-empty-guidance">
            {emptyGuidance}
          </p>
          <button
            type="button"
            className="ms-btn is-primary"
            data-testid="skills-reset-filter-btn"
            onClick={resetFilters}
          >
            {tr('sd.resetFilter')}
          </button>
        </div>
      ) : (
        <div
          className="ms-skills-rows"
          role="list"
          data-testid="skills-list-rows"
          onKeyDown={handleListKeyDown}
        >
          {filteredItems.map((item) => {
            const isSendingThis = triggeringSkillName === item.name
            const sentState = !isSendingThis && triggerFeedback && triggerFeedback.skillName === item.name
              ? triggerFeedback.status
              : null
            const triggerLabel = isSendingThis
              ? (locale === 'zh' ? '发送中…' : 'Sending…')
              : sentState === 'done'
                ? (locale === 'zh' ? '已发送' : 'Sent')
                : sentState === 'error'
                  ? (locale === 'zh' ? '发送失败' : 'Failed')
                  : tr('sd.injectChat')

            return (
              <div
                key={item.name}
                role="listitem"
                className={`ms-skills-row${item.recommended ? ' is-recommended' : ''}`}
                data-testid={`skill-row-${item.name}`}
                data-skill-name={item.name}
                data-importance={item.importance}
                data-installed={item.installed ? 'true' : 'false'}
              >
                <div className="ms-skills-row-main">
                  <span
                    className="ms-skills-dot ms-skills-row-dot"
                    data-importance={item.importance}
                    aria-hidden="true"
                  />
                  <div className="ms-skills-row-text">
                    <div className="ms-skills-row-name">
                      <span>{renderHighlightedText(`/${item.name}`, searchQuery)}</span>
                      {item.recommended && (
                        <span className="ms-skills-star" aria-hidden="true">★</span>
                      )}
                      {!item.installed && (
                        <span
                          className="ms-pixel-badge ms-skills-uninstalled-badge"
                          data-testid={`skill-uninstalled-badge-${item.name}`}
                        >
                          {tr('sd.uninstalled')}
                        </span>
                      )}
                    </div>
                    <div className="ms-skills-row-desc ms-muted-text">
                      {renderHighlightedText(tr(`skilldesc.${item.name}`), searchQuery)}
                    </div>
                  </div>
                </div>

                <div className="ms-skills-row-actions">
                  <button
                    type="button"
                    className="ms-btn is-ghost"
                    data-testid={`skill-detail-btn-${item.name}`}
                    aria-label={locale === 'zh' ? `查看技能 /${item.name} 详情` : `View /${item.name} details`}
                    onClick={(e) => onOpenDetail(item.name, { from: 'list', element: e.currentTarget })}
                  >
                    {tr('sd.detailBtn')}
                  </button>
                  <button
                    type="button"
                    className={`ms-btn is-primary${sentState === 'done' ? ' is-sent' : sentState === 'error' ? ' is-send-error' : ''}`}
                    data-testid={`skill-trigger-btn-${item.name}`}
                    aria-label={locale === 'zh' ? `发送技能 /${item.name}` : `Send /${item.name}`}
                    data-sent={sentState ?? undefined}
                    disabled={Boolean(triggeringSkillName)}
                    aria-busy={isSendingThis ? 'true' : undefined}
                    onClick={() => onTrigger(item.name)}
                  >
                    {triggerLabel}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
