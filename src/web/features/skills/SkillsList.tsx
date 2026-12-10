/**
 * src/web/features/skills/SkillsList.tsx —— 原生单列表技能目录视图（轻搜索 + 重要度分段过滤 + 未安装降权）
 *
 * 约定：
 *   - 顶部提供轻搜索框与重要度分段过滤（默认 `all` 展示全量 27 项）；
 *   - 未安装技能（`data-installed="false"`）呈现虚线降权样式与柔和未安装徽章；
 *   - 适配 300px–480px 窄侧栏：全部布局由 `skills.css` 驱动，零冗余内联样式碎片。
 */

import * as React from 'react'

import type { MattSkillImportance } from '../../../shared/matt-skills.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { SkillCatalogItem } from './skills-model.js'

export interface SkillsListProps {
  readonly items: ReadonlyArray<SkillCatalogItem>
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly loading: boolean
  readonly error: string | null
  readonly onReload: () => void
  readonly onOpenDetail: (skillName: string) => void
  readonly onTrigger: (skillName: string) => void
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
  onReload,
  onOpenDetail,
  onTrigger,
}: SkillsListProps) {
  const [searchQuery, setSearchQuery] = React.useState('')
  const [importanceFilter, setImportanceFilter] = React.useState<ImportanceFilter>('all')

  const filteredItems = React.useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return items.filter((item) => {
      if (importanceFilter !== 'all' && item.importance !== importanceFilter) return false
      if (!q) return true
      const desc = tr(`skilldesc.${item.name}`).toLowerCase()
      return item.name.toLowerCase().includes(q) || `/${item.name.toLowerCase()}`.includes(q) || desc.includes(q)
    })
  }, [importanceFilter, items, searchQuery, tr])

  const resetFilters = () => {
    setSearchQuery('')
    setImportanceFilter('all')
  }

  return (
    <div
      className="ms-skills-list-wrap"
      data-testid="skills-list-view"
    >
      <div className="ms-skills-list-header">
        <span className="ms-skills-list-title">
          {tr('sd.listTitle')}
        </span>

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

      {/* 轻搜索框 + 重要度分段过滤 */}
      <div className="ms-skills-toolbar">
        <input
          type="text"
          className="ms-path-input ms-skills-search-input"
          data-testid="skills-search-input"
          aria-label={tr('sd.searchAria')}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={tr('sd.searchPlaceholder')}
        />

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
                onClick={() => setImportanceFilter(opt.key)}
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
          <p className="ms-muted-text ms-skills-empty-text">{tr('sd.emptyFilter')}</p>
          <button
            type="button"
            className="ms-btn"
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
        >
          {filteredItems.map((item) => (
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
                    <span>/{item.name}</span>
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
                    {tr(`skilldesc.${item.name}`)}
                  </div>
                </div>
              </div>

              <div className="ms-skills-row-actions">
                <button
                  type="button"
                  className="ms-btn is-ghost"
                  data-testid={`skill-detail-btn-${item.name}`}
                  onClick={() => onOpenDetail(item.name)}
                >
                  {tr('sd.detailBtn')}
                </button>
                <button
                  type="button"
                  className="ms-btn is-primary"
                  data-testid={`skill-trigger-btn-${item.name}`}
                  onClick={() => onTrigger(item.name)}
                >
                  {tr('sd.injectChat')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
