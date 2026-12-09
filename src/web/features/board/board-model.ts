/**
 * src/web/features/board/board-model.ts —— 任务板筛选、计数与状态解析纯函数汇总出口
 */

import type { TicketFilterState, WorkspaceDraftState } from '../../state/store.js'
import type { BoardItem, BoardItemKind } from './board-snapshot.js'

export {
  contrastTextForHex,
  projectBoardItems,
  type BoardBlockerRef,
  type BoardContainerRef,
  type BoardItem,
  type BoardItemKind,
  type BoardLabelInfo,
  type BoardProjection,
} from './board-snapshot.js'

export {
  TRIAGE_STATE_LABELS,
  buildTicketPromptActions,
  type PromptActionTarget,
  type TicketPromptAction,
} from './board-prompts.js'

export interface BoardQuickCounts {
  readonly total: number
  readonly open: number
  readonly closed: number
  readonly all: number
  readonly ready: number
  readonly bug: number
  readonly triage: number
}

/** 计算全量状态统计与当前状态视角下的快捷筛选胶囊计数。 */
export function computeQuickCounts(items: readonly BoardItem[], filterState: TicketFilterState): BoardQuickCounts {
  let open = 0
  let closed = 0
  let all = 0
  let ready = 0
  let bug = 0
  let triage = 0

  for (const item of items) {
    if (item.state === 'open') open += 1
    else closed += 1
    if (filterState !== 'all' && item.state !== filterState) continue
    all += 1
    if (item.isTakeable) ready += 1
    if (item.isBug) bug += 1
    if (item.isDiagnostic) triage += 1
  }

  return { total: items.length, open, closed, all, ready, bug, triage }
}

/** 根据草稿中的状态、快捷胶囊、多选标签与搜索关键字过滤任务板列表。 */
export function filterBoardItems(items: readonly BoardItem[], draft: WorkspaceDraftState): BoardItem[] {
  const q = draft.searchQuery.trim().toLowerCase()
  const requiredLabels = draft.filterLabels.map((l) => l.trim().toLowerCase()).filter(Boolean)

  return items.filter((item) => {
    if (draft.filterState !== 'all' && item.state !== draft.filterState) return false
    if (draft.quickFilter === 'ready' && !item.isTakeable) return false
    if (draft.quickFilter === 'bug' && !item.isBug) return false
    if (draft.quickFilter === 'triage' && !item.isDiagnostic) return false
    for (const lbl of requiredLabels) {
      if (!item.labelNamesLower.includes(lbl)) return false
    }
    if (q) {
      const haystack = `${item.key} #${item.key} ${item.title} ${item.effortId} ${item.labelNamesLower.join(' ')}`.toLowerCase()
      if (!haystack.includes(q)) return false
    }
    return true
  })
}

export function resolveSelectedItem(items: readonly BoardItem[], selectedTicketKey: string | null): BoardItem | null {
  if (!selectedTicketKey) return null
  return items.find((it) => it.id === selectedTicketKey)
    ?? items.find((it) => it.key === selectedTicketKey)
    ?? null
}

/** 计算本地 Markdown 工作单元参数（effort 与 feature 互斥）。 */
export function scopeForItem(effortId: string, kind?: BoardItemKind): { effort?: string; feature?: string } {
  const clean = effortId.trim()
  if (!clean) return {}
  return kind === 'spec' ? { feature: clean } : { effort: clean }
}

/** 判断失败结果是否由切仓代次过期或同域中止产生，用于静默忽略避免误弹错误条。 */
export function isStaleOrAbortedBoardResult(
  res: { readonly ok: boolean; readonly error?: { readonly detail?: Readonly<Record<string, unknown>> } } | null | undefined,
): boolean {
  if (!res || res.ok) return false
  const detail = res.error?.detail
  return Boolean(detail && (detail.stale === true || detail.aborted === true))
}
