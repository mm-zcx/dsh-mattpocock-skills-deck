/**
 * src/web/features/board/BoardList.tsx —— 任务板卡片列表（区分探索地图紫、规格容器蓝与普通工单，动作收敛）
 */

import { CardMoreMenu } from '../../shared/CardMoreMenu.js'
import type { DeliverPromptOptions } from '../../shell/feature-props.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { RenderPromptFn, TranslateFn } from '../../shell/i18n.js'
import type { PromptDeliveryOutcome } from '../../shell/sidecar-host.js'
import {
  buildTicketPromptActions,
  type BoardItem,
} from './board-model.js'

export interface BoardListProps {
  readonly items: readonly BoardItem[]
  readonly hasSnapshot: boolean
  readonly loading: boolean
  readonly totalCount?: number
  readonly closedCount?: number
  readonly hasActiveFilters?: boolean
  readonly activeFilterCount?: number
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly renderPrompt: RenderPromptFn
  readonly activeCwd: string
  readonly onSelectTicket: (item: BoardItem) => void
  readonly onDeliverPrompt: (text: string, opts?: DeliverPromptOptions) => Promise<PromptDeliveryOutcome>
  readonly onOpenMapV2?: (item: BoardItem) => void
  readonly onOpenCreate: () => void
  readonly onClearFilters: () => void
  readonly onShowAllStates?: () => void
}

export function BoardList({
  items,
  hasSnapshot,
  loading,
  totalCount,
  closedCount = 0,
  hasActiveFilters = false,
  activeFilterCount = 0,
  locale,
  tr,
  renderPrompt,
  activeCwd,
  onSelectTicket,
  onDeliverPrompt,
  onOpenMapV2,
  onOpenCreate,
  onClearFilters,
  onShowAllStates,
}: BoardListProps) {
  if (!hasSnapshot && loading) {
    return (
      <div className="ms-loading" data-testid="board-loading">
        {tr('list.loading')}
      </div>
    )
  }

  if (items.length === 0) {
    const resolvedTotal = typeof totalCount === 'number' ? totalCount : 0
    const emptyKind: 'workspace-empty' | 'filtered-empty' | 'all-closed-empty' | 'snapshot-missing' =
      !hasSnapshot
        ? 'snapshot-missing'
        : resolvedTotal === 0
          ? 'workspace-empty'
          : hasActiveFilters
            ? 'filtered-empty'
            : 'all-closed-empty'

    const title = emptyKind === 'filtered-empty'
      ? (locale === 'zh' ? '没有符合条件的工单' : 'No matching tickets')
      : emptyKind === 'all-closed-empty'
        ? (locale === 'zh' ? '当前没有开放中的工单' : 'No open tickets')
        : emptyKind === 'workspace-empty'
          ? (locale === 'zh' ? '工作区还没有工单或地图' : 'No tickets or maps yet')
          : tr('list.none')

    const description = emptyKind === 'filtered-empty'
      ? (locale === 'zh'
          ? `共 ${resolvedTotal} 条记录，当前生效 ${Math.max(1, activeFilterCount)} 项筛选条件后没有匹配项。可一键重置筛选或直接新建工单。`
          : `0 of ${resolvedTotal} items match the active filters (${Math.max(1, activeFilterCount)} applied). Reset filters or create a ticket.`)
      : emptyKind === 'all-closed-empty'
        ? (locale === 'zh'
            ? `工作区共有 ${closedCount > 0 ? closedCount : resolvedTotal} 条已关闭记录，可切换查看全部或新建工单。`
            : `${closedCount > 0 ? closedCount : resolvedTotal} closed items exist in this workspace. Switch to view all or create a new ticket.`)
        : emptyKind === 'workspace-empty'
          ? (locale === 'zh'
              ? '当前仓库还是空的，可立即新建普通工单、缺陷、规格或探索地图。'
              : 'This workspace is empty. Create your first issue, bug, spec, or map.')
          : (locale === 'zh'
              ? '暂未加载到工单快照，请稍后刷新或新建第一张工单。'
              : 'Snapshot not loaded yet. Refresh later or create your first ticket.')

    return (
      <div
        className="ms-empty-state"
        data-testid="board-empty"
        data-empty-kind={emptyKind}
      >
        <strong>{title}</strong>
        <p className="ms-muted-text">{description}</p>
        <div className="ms-action-row">
          {emptyKind === 'filtered-empty' && (
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid="board-empty-reset-btn"
              onClick={onClearFilters}
            >
              {tr('list.filterClear')}
            </button>
          )}
          {emptyKind === 'all-closed-empty' && onShowAllStates && (
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid="board-empty-show-all-btn"
              onClick={onShowAllStates}
            >
              {locale === 'zh' ? `查看全部 (${resolvedTotal})` : `View all (${resolvedTotal})`}
            </button>
          )}
          <button
            type="button"
            className={`ms-btn${emptyKind === 'filtered-empty' || (emptyKind === 'all-closed-empty' && onShowAllStates) ? '' : ' is-primary'}`}
            data-testid="board-empty-create-btn"
            onClick={onOpenCreate}
          >
            + {locale === 'zh' ? '新建工单' : 'New Ticket'}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="ms-board-ticket-list" data-testid="board-ticket-list">
      {items.map((item) => {
        const actions = buildTicketPromptActions(item, locale, renderPrompt)
        const primary = actions[0]
        const borderColor = item.kind === 'map'
          ? 'var(--ms-map-purple)'
          : item.kind === 'spec'
            ? 'var(--ms-spec-blue)'
            : 'var(--ms-card-border)'
        const kindBadgeCls = item.kind === 'map'
          ? 'ms-pixel-badge is-map'
          : item.kind === 'spec'
            ? 'ms-pixel-badge is-spec'
            : 'ms-pixel-badge'
        const kindLabel = item.kind === 'map'
          ? tr('card.map')
          : item.kind === 'spec'
            ? tr('list.specChip')
            : `#${item.key}`

        const semanticTitle = `[#${item.key}] ${item.title}`
        const isContainer = item.kind === 'map' || item.kind === 'spec'
        const containerKey = item.id || (item.effortId ? `${item.effortId}:${item.key}` : item.key)

        const moreItems = primary
          ? [
              {
                id: 'context',
                label: tr('card.context'),
                testId: `ticket-action-context-${item.key}`,
                onClick: () => {
                  void onDeliverPrompt(primary.prompt, {
                    mode: 'context',
                    label: `[#${item.key}] ${primary.label}`,
                    title: semanticTitle,
                    cwd: activeCwd,
                  })
                },
              },
              {
                id: 'new-session',
                label: tr('card.newSession'),
                testId: `ticket-action-new-session-${item.key}`,
                onClick: () => {
                  void onDeliverPrompt(primary.prompt, {
                    mode: 'new-session',
                    label: `[#${item.key}] ${primary.label}`,
                    title: semanticTitle,
                    cwd: activeCwd,
                  })
                },
              },
            ]
          : []

        return (
          <article
            key={item.id}
            className={`ms-pixel-card ms-board-card${item.state === 'closed' ? ' is-closed' : ''}`}
            data-testid={`ticket-card-${item.key}`}
            data-ticket-id={item.id}
            data-ticket-key={item.key}
            data-item-kind={item.kind}
            data-container-kind={isContainer ? item.kind : undefined}
            data-item-state={item.state}
            style={{ borderColor }}
            onClick={() => onSelectTicket(item)}
          >
            <div className="ms-pixel-card-hd">
              <div className="ms-board-card-meta">
                <span className={kindBadgeCls}>{kindLabel}</span>
                {isContainer && (
                  <span className="ms-pixel-num">#{item.key}</span>
                )}
                {item.effortId && (
                  <span className="ms-pixel-chip">{item.effortId}</span>
                )}
                <span className={`ms-pixel-badge ${item.state === 'open' ? 'is-ready' : 'is-muted-state'}`}>
                  {item.state === 'closed' ? tr('card.closedSeal') : tr('card.openState')}
                </span>
              </div>

              <div className="ms-board-card-stats">
                {isContainer && item.childTotal > 0 && (
                  <span className="ms-pixel-num">
                    {item.childClosed}/{item.childTotal}
                  </span>
                )}
                {item.isBlocked && (
                  <span className="ms-pixel-chip is-blocked">
                    {tr('card.blockedBy', { n: item.blockedBy.length })}
                  </span>
                )}
                {item.progressPercent !== null && (
                  <span className="ms-pixel-num">{item.progressPercent}%</span>
                )}
                {item.commentCount > 0 && (
                  <span className="ms-pixel-num">💬 {item.commentCount}</span>
                )}
              </div>
            </div>

            <button
              type="button"
              className="ms-board-card-title-btn"
              data-testid={`ticket-open-${item.key}`}
              onClick={(e) => {
                e.stopPropagation()
                onSelectTicket(item)
              }}
            >
              <h3 className="ms-pixel-card-title">{item.title}</h3>
            </button>

            {item.labels.length > 0 && (
              <div className="ms-board-card-labels">
                {item.labels.map((lbl) => (
                  <span key={lbl.name} className="ms-pixel-chip">
                    {lbl.color && (
                      <span
                        className="ms-label-dot"
                        aria-hidden="true"
                        style={{ background: `#${lbl.color}` }}
                      />
                    )}
                    <span>{lbl.name}</span>
                  </span>
                ))}
              </div>
            )}

            {item.assignees.length > 0 && (
              <div className="ms-pixel-num">
                {tr('card.claimedBy', { n: item.assignees.join(', ') })}
              </div>
            )}

            {(primary || (isContainer && onOpenMapV2)) && (
              <div
                className="ms-board-card-actions"
                onClick={(e) => e.stopPropagation()}
              >
                {primary && (
                  <button
                    type="button"
                    className="ms-btn is-primary"
                    data-testid={`ticket-action-auto-${item.key}`}
                    data-prompt-template={primary.templateId}
                    onClick={() => void onDeliverPrompt(primary.prompt, {
                      mode: 'auto',
                      label: `[#${item.key}] ${primary.label}`,
                      title: semanticTitle,
                      cwd: activeCwd,
                    })}
                  >
                    {primary.label}
                  </button>
                )}
                {isContainer && onOpenMapV2 && (
                  <button
                    type="button"
                    className={`ms-btn ${item.kind === 'map' ? 'is-map-v2' : 'is-spec-v2'}`}
                    data-testid="open-map-v2-btn"
                    data-container-key={containerKey}
                    title={locale === 'zh' ? '在探索地图 V2 卡片墙打开' : 'Open in Map V2 Card Wall'}
                    onClick={() => onOpenMapV2(item)}
                  >
                    {tr('card.cardWall')}
                  </button>
                )}
                {moreItems.length > 0 && (
                  <CardMoreMenu
                    items={moreItems}
                    testId={`ticket-action-more-${item.key}`}
                    ariaLabel={tr('card.moreActions')}
                  />
                )}
              </div>
            )}
          </article>
        )
      })}
    </div>
  )
}
