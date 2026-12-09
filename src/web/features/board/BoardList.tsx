/**
 * src/web/features/board/BoardList.tsx —— 任务板卡片列表（区分探索地图紫、规格容器蓝与普通工单）
 */

import type { DeliverPromptOptions } from '../../shell/feature-props.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { RenderPromptFn, TranslateFn } from '../../shell/i18n.js'
import type { PromptDeliveryOutcome } from '../../shell/sidecar-host.js'
import {
  buildTicketPromptActions,
  contrastTextForHex,
  type BoardItem,
} from './board-model.js'

export interface BoardListProps {
  readonly items: readonly BoardItem[]
  readonly hasSnapshot: boolean
  readonly loading: boolean
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly renderPrompt: RenderPromptFn
  readonly activeCwd: string
  readonly onSelectTicket: (item: BoardItem) => void
  readonly onDeliverPrompt: (text: string, opts?: DeliverPromptOptions) => Promise<PromptDeliveryOutcome>
  readonly onOpenMapV2?: (item: BoardItem) => void
  readonly onOpenCreate: () => void
  readonly onClearFilters: () => void
}

export function BoardList({
  items,
  hasSnapshot,
  loading,
  locale,
  tr,
  renderPrompt,
  activeCwd,
  onSelectTicket,
  onDeliverPrompt,
  onOpenMapV2,
  onOpenCreate,
  onClearFilters,
}: BoardListProps) {
  if (!hasSnapshot && loading) {
    return (
      <div className="ms-loading" data-testid="board-loading">
        {tr('list.loading')}
      </div>
    )
  }

  if (items.length === 0) {
    return (
      <div className="ms-empty-state" data-testid="board-empty">
        <strong>{tr('list.none')}</strong>
        <p className="ms-muted-text">
          {hasSnapshot
            ? (locale === 'zh' ? '当前筛选条件下没有匹配的工单或地图。' : 'No tickets or maps match the current filters.')
            : (locale === 'zh' ? '工作区暂未创建工单，可立即新建普通票、缺陷、规格或探索地图。' : 'No tickets in this workspace yet. Create an issue, bug, spec, or map.')}
        </p>
        <div className="ms-action-row">
          <button type="button" className="ms-btn is-active" onClick={onOpenCreate}>
            + {locale === 'zh' ? '新建工单' : 'New Ticket'}
          </button>
          {hasSnapshot && (
            <button type="button" className="ms-btn" onClick={onClearFilters}>
              {tr('list.filterClear')}
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }} data-testid="board-ticket-list">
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

        return (
          <article
            key={item.id}
            className="ms-pixel-card"
            data-testid={`ticket-card-${item.key}`}
            data-ticket-id={item.id}
            data-ticket-key={item.key}
            data-item-kind={item.kind}
            data-item-state={item.state}
            style={{ borderColor, cursor: 'pointer' }}
            onClick={() => onSelectTicket(item)}
          >
            <div className="ms-pixel-card-hd">
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                <span className={kindBadgeCls}>{kindLabel}</span>
                {(item.kind === 'map' || item.kind === 'spec') && (
                  <span className="ms-pixel-num">#{item.key}</span>
                )}
                {item.effortId && (
                  <span className="ms-pixel-chip">{item.effortId}</span>
                )}
                <span
                  className={`ms-pixel-badge ${item.state === 'open' ? 'is-ready' : ''}`}
                  style={item.state === 'closed' ? { opacity: 0.72 } : undefined}
                >
                  {item.state === 'closed' ? tr('card.closedSeal') : tr('card.openState')}
                </span>
              </div>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                {(item.kind === 'map' || item.kind === 'spec') && item.childTotal > 0 && (
                  <span className="ms-pixel-num">
                    {item.childClosed}/{item.childTotal}
                  </span>
                )}
                {item.isBlocked && (
                  <span className="ms-pixel-chip is-triage">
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
              data-testid={`ticket-open-${item.key}`}
              onClick={(e) => {
                e.stopPropagation()
                onSelectTicket(item)
              }}
              style={{
                border: 'none',
                background: 'transparent',
                color: 'var(--ms-card-fg)',
                textAlign: 'left',
                padding: 0,
                fontFamily: 'var(--ms-font-sans)',
                cursor: 'pointer',
              }}
            >
              <h3 className="ms-pixel-card-title" style={{ margin: 0 }}>
                {item.title}
              </h3>
            </button>

            {item.labels.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                {item.labels.map((lbl) => (
                  <span
                    key={lbl.name}
                    className="ms-pixel-chip"
                    style={lbl.color ? {
                      background: `#${lbl.color}`,
                      borderColor: `#${lbl.color}`,
                      color: contrastTextForHex(lbl.color),
                    } : undefined}
                  >
                    {lbl.name}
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
                className="ms-action-row"
                style={{ marginTop: '2px', gap: '4px' }}
                onClick={(e) => e.stopPropagation()}
              >
                {primary && (
                  <>
                    <button
                      type="button"
                      className="ms-btn is-active"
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
                    <button
                      type="button"
                      className="ms-btn"
                      data-testid={`ticket-action-context-${item.key}`}
                      onClick={() => void onDeliverPrompt(primary.prompt, {
                        mode: 'context',
                        label: `[#${item.key}] ${primary.label}`,
                        title: semanticTitle,
                        cwd: activeCwd,
                      })}
                    >
                      {locale === 'zh' ? '附上下文' : 'Context'}
                    </button>
                    <button
                      type="button"
                      className="ms-btn"
                      data-testid={`ticket-action-new-session-${item.key}`}
                      onClick={() => void onDeliverPrompt(primary.prompt, {
                        mode: 'new-session',
                        label: `[#${item.key}] ${primary.label}`,
                        title: semanticTitle,
                        cwd: activeCwd,
                      })}
                    >
                      {tr('card.newSession')}
                    </button>
                  </>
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
                    {locale === 'zh' ? '卡片墙' : 'Card Wall'}
                  </button>
                )}
              </div>
            )}
          </article>
        )
      })}
    </div>
  )
}
