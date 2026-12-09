/**
 * src/web/features/board/BoardFilters.tsx —— 任务板顶区工具条、快捷筛选胶囊、状态、多选标签与关键字检索
 */

import * as React from 'react'

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type {
  QuickFilterKind,
  TicketFilterState,
  WorkspaceDraftState,
} from '../../state/store.js'
import type { BoardQuickCounts } from './board-model.js'

export interface BoardFiltersProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly backendId: string | null
  readonly rev: number
  readonly refreshing: boolean
  readonly draft: WorkspaceDraftState
  readonly counts: BoardQuickCounts
  readonly availableLabels: readonly string[]
  readonly colorByLabelLower: Readonly<Record<string, string>>
  readonly onUpdateDraft: (patch: Partial<WorkspaceDraftState>) => void
  readonly onRefresh: () => void
  readonly onOpenCreate: () => void
  readonly onOpenLabelColors: () => void
}

const COMPACT_LABELS_LIMIT = 8

export function BoardFilters({
  locale,
  tr,
  backendId,
  rev,
  refreshing,
  draft,
  counts,
  availableLabels,
  colorByLabelLower,
  onUpdateDraft,
  onRefresh,
  onOpenCreate,
  onOpenLabelColors,
}: BoardFiltersProps) {
  const [showAllLabels, setShowAllLabels] = React.useState(false)

  const toggleLabel = (labelName: string) => {
    const lower = labelName.toLowerCase()
    const exists = draft.filterLabels.some((x) => x.toLowerCase() === lower)
    const next = exists
      ? draft.filterLabels.filter((x) => x.toLowerCase() !== lower)
      : [...draft.filterLabels, labelName]
    onUpdateDraft({ filterLabels: next })
  }

  const hasActiveFilters =
    draft.quickFilter !== 'all'
    || draft.filterState !== 'open'
    || draft.filterLabels.length > 0
    || draft.searchQuery.trim().length > 0

  const clearAllFilters = () => {
    onUpdateDraft({
      quickFilter: 'all',
      filterState: 'open',
      filterLabels: [],
      searchQuery: '',
    })
  }

  const quickCapsules: ReadonlyArray<{
    readonly id: QuickFilterKind
    readonly label: string
    readonly count: number
    readonly cls: string
  }> = [
    { id: 'all', label: tr('list.all'), count: counts.all, cls: '' },
    { id: 'ready', label: tr('nav.takeable'), count: counts.ready, cls: 'is-ready' },
    { id: 'bug', label: tr('nav.bug'), count: counts.bug, cls: 'is-bug' },
    { id: 'triage', label: tr('nav.triage'), count: counts.triage, cls: 'is-triage' },
  ]

  const stateOptions: ReadonlyArray<{ readonly id: TicketFilterState; readonly label: string; readonly count: number }> = [
    { id: 'open', label: locale === 'zh' ? '开放' : 'Open', count: counts.open },
    { id: 'closed', label: tr('list.state.closed'), count: counts.closed },
    { id: 'all', label: tr('list.state.all'), count: counts.total },
  ]

  const visibleLabels = showAllLabels
    ? availableLabels
    : availableLabels.slice(0, COMPACT_LABELS_LIMIT)

  return (
    <div
      className="ms-pixel-card"
      data-testid="board-filters"
      style={{ gap: '8px', padding: '8px 10px' }}
    >
      <div className="ms-pixel-card-hd">
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <span className="ms-pixel-badge is-spec">
            {backendId || tr('panel.noRepo')}
          </span>
          <span className="ms-pixel-num" data-testid="board-rev">
            rev:{rev}
          </span>
        </div>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="ms-btn is-active"
            data-testid="board-open-create-btn"
            onClick={onOpenCreate}
          >
            + {locale === 'zh' ? '新建' : 'New'}
          </button>
          <button
            type="button"
            className="ms-btn"
            data-testid="board-open-label-colors-btn"
            onClick={onOpenLabelColors}
            title={tr('lc.entryTip')}
          >
            {tr('lc.title')}
          </button>
          <button
            type="button"
            className="ms-btn"
            data-testid="board-refresh-btn"
            disabled={refreshing}
            onClick={onRefresh}
            title={tr('nav.refreshTip')}
          >
            {refreshing ? tr('list.refreshing') : tr('nav.refresh')}
          </button>
        </div>
      </div>

      <div className="ms-capsule-row" data-testid="board-quick-filters">
        {quickCapsules.map((cap) => {
          const active = draft.quickFilter === cap.id
          return (
            <button
              key={cap.id}
              type="button"
              className={`ms-capsule-chip ${cap.cls}`}
              aria-pressed={active}
              data-testid={`quick-filter-${cap.id}`}
              style={active ? { borderColor: 'var(--ms-primary)', background: 'var(--ms-interactive-active)' } : undefined}
              onClick={() => onUpdateDraft({ quickFilter: cap.id })}
            >
              <span>{cap.label}</span>
              <strong>{cap.count}</strong>
            </button>
          )
        })}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px' }}>
        <div style={{ display: 'inline-flex', gap: '4px', flexWrap: 'wrap' }}>
          {stateOptions.map((opt) => {
            const active = draft.filterState === opt.id
            return (
              <button
                key={opt.id}
                type="button"
                className={`ms-btn ${active ? 'is-active' : ''}`}
                aria-pressed={active}
                data-testid={`state-filter-${opt.id}`}
                onClick={() => onUpdateDraft({ filterState: opt.id })}
              >
                {opt.label} ({opt.count})
              </button>
            )
          })}
        </div>

        <input
          type="text"
          className="ms-path-input"
          data-testid="board-search-input"
          aria-label={locale === 'zh' ? '搜索工单' : 'Search tickets'}
          value={draft.searchQuery}
          onChange={(e) => onUpdateDraft({ searchQuery: e.target.value })}
          placeholder={locale === 'zh' ? '按编号、标题或标签搜索…' : 'Search #key, title, or label…'}
        />

        {hasActiveFilters && (
          <button
            type="button"
            className="ms-btn"
            data-testid="board-clear-filters-btn"
            onClick={clearAllFilters}
          >
            {tr('list.filterClear')}
          </button>
        )}
      </div>

      {availableLabels.length > 0 && (
        <div
          style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px' }}
          data-testid="board-label-filters"
        >
          {visibleLabels.map((name) => {
            const selected = draft.filterLabels.some((x) => x.toLowerCase() === name.toLowerCase())
            const hex = colorByLabelLower[name.toLowerCase()]
            return (
              <button
                key={name}
                type="button"
                className={`ms-pixel-chip ${selected ? 'is-active' : ''}`}
                aria-pressed={selected}
                data-testid={`label-filter-${name}`}
                style={{
                  cursor: 'pointer',
                  borderColor: selected ? 'var(--ms-primary)' : (hex ? `#${hex}` : 'var(--ms-card-border)'),
                  background: selected ? 'var(--ms-interactive-active)' : 'var(--ms-bg)',
                  color: selected ? 'var(--ms-primary)' : 'var(--ms-fg)',
                  fontWeight: selected ? 700 : 400,
                }}
                onClick={() => toggleLabel(name)}
              >
                {hex && (
                  <span
                    style={{
                      width: '8px',
                      height: '8px',
                      borderRadius: '999px',
                      background: `#${hex}`,
                      display: 'inline-block',
                    }}
                  />
                )}
                <span>{name}</span>
              </button>
            )
          })}
          {availableLabels.length > COMPACT_LABELS_LIMIT && (
            <button
              type="button"
              className="ms-btn"
              onClick={() => setShowAllLabels((v) => !v)}
            >
              {showAllLabels
                ? tr('list.collapse')
                : `+${availableLabels.length - COMPACT_LABELS_LIMIT}`}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
