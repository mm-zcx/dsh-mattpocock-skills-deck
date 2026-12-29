/**
 * src/web/features/board/BoardFilters.tsx —— 紧凑两行任务板筛选栏（搜索/状态/动作 + 单行横滑快捷与标签轨）
 */

import * as React from 'react'

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { isImeComposingKeyEvent } from '../../shell/shell-parts.js'
import type {
  QuickFilterKind,
  TicketFilterState,
  WorkspaceDraftState,
} from '../../state/store.js'
import { countActiveBoardFilters } from './board-drafts.js'
import type { BoardQuickCounts } from './board-model.js'

export interface BoardFiltersProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly backendId: string | null
  readonly rev: number
  readonly refreshing: boolean
  readonly draft: WorkspaceDraftState
  readonly counts: BoardQuickCounts
  readonly shownCount?: number
  readonly totalCount?: number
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
  shownCount,
  totalCount,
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

  const activeFilterCount = countActiveBoardFilters(draft)
  const hasActiveFilters = activeFilterCount > 0
  const hasSearchQuery = draft.searchQuery.length > 0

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

  // 已选中的标签始终排在前列，避免收起标签轨后用户看不见正在生效的筛选条件。
  const orderedLabels = React.useMemo(() => {
    if (draft.filterLabels.length === 0) return availableLabels
    const selectedLowers = new Set(draft.filterLabels.map((l) => l.toLowerCase()))
    const selected = availableLabels.filter((l) => selectedLowers.has(l.toLowerCase()))
    const unselected = availableLabels.filter((l) => !selectedLowers.has(l.toLowerCase()))
    return [...selected, ...unselected]
  }, [availableLabels, draft.filterLabels])

  const visibleLabels = showAllLabels
    ? orderedLabels
    : orderedLabels.slice(0, Math.max(COMPACT_LABELS_LIMIT, draft.filterLabels.length))

  const hiddenLabelCount = Math.max(0, orderedLabels.length - visibleLabels.length)
  const refreshTooltip = `${tr('nav.refreshTip')} · ${backendId || tr('panel.noRepo')} · rev:${rev}`

  const activeChips: Array<{ readonly id: string; readonly label: string; readonly onRemove: () => void }> = []
  if (draft.filterState !== 'open') {
    const label = draft.filterState === 'closed' ? tr('list.state.closed') : tr('list.state.all')
    activeChips.push({
      id: 'state',
      label: `${locale === 'zh' ? '状态' : 'State'}: ${label}`,
      onRemove: () => onUpdateDraft({ filterState: 'open' }),
    })
  }
  if (draft.quickFilter !== 'all') {
    const cap = quickCapsules.find((c) => c.id === draft.quickFilter)
    activeChips.push({
      id: 'quick',
      label: cap ? cap.label : draft.quickFilter,
      onRemove: () => onUpdateDraft({ quickFilter: 'all' }),
    })
  }
  for (const lbl of draft.filterLabels) {
    activeChips.push({
      id: `label-${lbl.toLowerCase()}`,
      label: lbl,
      onRemove: () => toggleLabel(lbl),
    })
  }
  if (draft.searchQuery.trim().length > 0) {
    activeChips.push({
      id: 'search',
      label: `${locale === 'zh' ? '搜索' : 'Search'}: "${draft.searchQuery.trim()}"`,
      onRemove: () => onUpdateDraft({ searchQuery: '' }),
    })
  }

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
          <div className="ms-board-search-field">
            <input
              type="text"
              className="ms-path-input ms-board-search-input"
              data-testid="board-search-input"
              aria-label={tr('board.searchAria')}
              value={draft.searchQuery}
              onChange={(e) => onUpdateDraft({ searchQuery: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !isImeComposingKeyEvent(e) && draft.searchQuery) {
                  e.preventDefault()
                  onUpdateDraft({ searchQuery: '' })
                }
              }}
              placeholder={tr('board.searchPlaceholder')}
            />
            {hasSearchQuery && (
              <button
                type="button"
                className="ms-board-search-x"
                data-testid="board-search-clear-btn"
                aria-label={locale === 'zh' ? '清空搜索关键字' : 'Clear search'}
                title={locale === 'zh' ? '清空搜索（Esc）' : 'Clear search (Esc)'}
                onClick={() => onUpdateDraft({ searchQuery: '' })}
              >
                ×
              </button>
            )}
          </div>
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
              aria-busy={refreshing || undefined}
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
        <div
          className="ms-board-quick-group"
          role="group"
          aria-label={locale === 'zh' ? '快捷筛选' : 'Quick filters'}
          data-testid="board-quick-filters"
        >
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
            <div
              className="ms-board-label-group"
              role="group"
              aria-label={locale === 'zh' ? '标签筛选' : 'Label filters'}
              data-testid="board-label-filters"
            >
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
              {(hiddenLabelCount > 0 || (showAllLabels && orderedLabels.length > COMPACT_LABELS_LIMIT)) && (
                <button
                  type="button"
                  className="ms-btn is-ghost ms-board-more-labels-btn"
                  onClick={() => setShowAllLabels((v) => !v)}
                >
                  {showAllLabels
                    ? tr('list.collapse')
                    : `+${hiddenLabelCount}`}
                </button>
              )}
            </div>
          </>
        )}
      </div>

      <div className="ms-board-summary-bar" data-testid="board-summary-bar">
        <div className="ms-board-summary-left">
          {typeof shownCount === 'number' && typeof totalCount === 'number' && (
            <span className="ms-board-filter-summary" data-testid="board-filter-summary">
              {tr('board.activeFilterSummary', { shown: shownCount, total: totalCount })}
            </span>
          )}
          {hasActiveFilters && (
            <button
              type="button"
              className="ms-btn is-ghost ms-board-clear-btn"
              data-testid="board-clear-filters-btn"
              onClick={clearAllFilters}
            >
              {tr('list.filterClear')} ({activeFilterCount})
            </button>
          )}
        </div>
        <span className="ms-board-shortcut-hint" data-testid="board-shortcut-hint" title={tr('board.shortcutHint')}>
          <kbd className="ms-kbd-hint">/</kbd> {locale === 'zh' ? '搜索' : 'Search'}
          <span aria-hidden="true"> · </span>
          <kbd className="ms-kbd-hint">n</kbd> {tr('board.newTicket')}
          <span aria-hidden="true"> · </span>
          <kbd className="ms-kbd-hint">Esc</kbd> {locale === 'zh' ? '清空/返回' : 'Clear/Back'}
        </span>
      </div>

      {activeChips.length > 0 && (
        <div
          className="ms-board-active-filters"
          data-testid="board-active-filters"
          aria-label={tr('list.filterActive')}
        >
          <span className="ms-board-active-prefix">
            {tr('list.filterActive')}
          </span>
          {activeChips.map((chip) => (
            <span key={chip.id} className="ms-pixel-chip ms-board-active-chip">
              <span>{chip.label}</span>
              <button
                type="button"
                className="ms-chip-remove-btn"
                aria-label={tr('list.filterRemoveAria', { name: chip.label })}
                onClick={chip.onRemove}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
