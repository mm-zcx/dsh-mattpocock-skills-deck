/**
 * src/web/features/board/BoardFilters.tsx —— 紧凑两行任务板筛选栏（搜索/状态/动作 + 单行横滑快捷与标签轨）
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
    { id: 'open', label: tr('board.stateOpen'), count: counts.open },
    { id: 'closed', label: tr('list.state.closed'), count: counts.closed },
    { id: 'all', label: tr('list.state.all'), count: counts.total },
  ]

  const visibleLabels = showAllLabels
    ? availableLabels
    : availableLabels.slice(0, COMPACT_LABELS_LIMIT)

  const refreshTooltip = `${tr('nav.refreshTip')} · ${backendId || tr('panel.noRepo')} · rev:${rev}`

  return (
    <div
      className="ms-pixel-card ms-board-filters"
      data-testid="board-filters"
      data-rev={String(rev)}
      data-backend-id={backendId ?? ''}
    >
      <span className="ms-sr-only" data-testid="board-rev">
        rev:{rev}
      </span>

      {/* 第 1 行：搜索 + 条件清空 + 状态分段 + 紧凑动作组 */}
      <div className="ms-board-filter-row1">
        <div className="ms-board-search-wrap">
          <input
            type="text"
            className="ms-path-input ms-board-search-input"
            data-testid="board-search-input"
            aria-label={tr('board.searchAria')}
            value={draft.searchQuery}
            onChange={(e) => onUpdateDraft({ searchQuery: e.target.value })}
            placeholder={tr('board.searchPlaceholder')}
          />
          {hasActiveFilters && (
            <button
              type="button"
              className="ms-btn is-ghost ms-board-clear-btn"
              data-testid="board-clear-filters-btn"
              onClick={clearAllFilters}
            >
              {tr('list.filterClear')}
            </button>
          )}
        </div>

        <div className="ms-board-row1-controls">
          <div className="ms-segmented-group" role="group" aria-label={tr('list.filterActive')}>
            {stateOptions.map((opt) => {
              const active = draft.filterState === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={`ms-seg-btn ${active ? 'is-active' : ''}`}
                  aria-pressed={active}
                  data-testid={`state-filter-${opt.id}`}
                  onClick={() => onUpdateDraft({ filterState: opt.id })}
                >
                  {opt.label} ({opt.count})
                </button>
              )
            })}
          </div>

          <div className="ms-board-filter-actions">
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid="board-open-create-btn"
              onClick={onOpenCreate}
            >
              + {tr('board.newTicket')}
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
              title={refreshTooltip}
            >
              {refreshing ? tr('list.refreshing') : tr('nav.refresh')}
            </button>
          </div>
        </div>
      </div>

      {/* 第 2 行：单行横滑轨合并快捷筛选胶囊与标签筛选 */}
      <div className="ms-board-chip-rail">
        <div className="ms-board-quick-group" data-testid="board-quick-filters">
          {quickCapsules.map((cap) => {
            const active = draft.quickFilter === cap.id
            return (
              <button
                key={cap.id}
                type="button"
                className={`ms-capsule-chip ${cap.cls}${active ? ' is-active' : ''}`}
                aria-pressed={active}
                data-testid={`quick-filter-${cap.id}`}
                onClick={() => onUpdateDraft({ quickFilter: cap.id })}
              >
                <span>{cap.label}</span>
                <strong>{cap.count}</strong>
              </button>
            )
          })}
        </div>

        {availableLabels.length > 0 && (
          <>
            <span className="ms-board-rail-sep" aria-hidden="true" />
            <div className="ms-board-label-group" data-testid="board-label-filters">
              {visibleLabels.map((name) => {
                const selected = draft.filterLabels.some((x) => x.toLowerCase() === name.toLowerCase())
                const hex = colorByLabelLower[name.toLowerCase()]
                return (
                  <button
                    key={name}
                    type="button"
                    className={`ms-pixel-chip ms-board-label-chip ${selected ? 'is-active' : ''}`}
                    aria-pressed={selected}
                    data-testid={`label-filter-${name}`}
                    onClick={() => toggleLabel(name)}
                  >
                    {hex && (
                      <span
                        className="ms-label-dot"
                        aria-hidden="true"
                        style={{ background: `#${hex}` }}
                      />
                    )}
                    <span>{name}</span>
                  </button>
                )
              })}
              {availableLabels.length > COMPACT_LABELS_LIMIT && (
                <button
                  type="button"
                  className="ms-btn is-ghost ms-board-more-labels-btn"
                  onClick={() => setShowAllLabels((v) => !v)}
                >
                  {showAllLabels
                    ? tr('list.collapse')
                    : `+${availableLabels.length - COMPACT_LABELS_LIMIT}`}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
