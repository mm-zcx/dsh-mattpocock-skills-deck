/**
 * src/web/features/board/TicketDetail.tsx —— 单票详情视图（统一 DetailShell + SafeMarkdown + 状态/标签/动作闭环）
 */

import * as React from 'react'

import type { WebApiClient } from '../../api/client.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import { DetailShell } from '../../shared/DetailShell.js'
import { SafeMarkdown } from '../../shared/safe-markdown.js'
import type { DeliverPromptOptions } from '../../shell/feature-props.js'
import type { RenderPromptFn, TranslateFn } from '../../shell/i18n.js'
import type { PromptDeliveryOutcome, SidecarHostBridge } from '../../shell/sidecar-host.js'
import type { SyncController } from '../../state/sync-controller.js'
import { TicketComments, normalizeComments, type CommentEntry } from './TicketComments.js'
import {
  TRIAGE_STATE_LABELS,
  buildTicketPromptActions,
  isStaleOrAbortedBoardResult,
  scopeForItem,
  type BoardItem,
  type BoardLabelInfo,
} from './board-model.js'

export interface TicketDetailProps {
  readonly item: BoardItem
  readonly activeCwd: string
  readonly api: WebApiClient
  readonly sync: SyncController
  readonly host: SidecarHostBridge
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly renderPrompt: RenderPromptFn
  readonly commentDraft: string
  readonly colorByLabelLower: Readonly<Record<string, string>>
  readonly onUpdateCommentDraft: (value: string) => void
  readonly onCloseDetail: () => void
  readonly onDeliverPrompt: (text: string, opts?: DeliverPromptOptions) => Promise<PromptDeliveryOutcome>
  readonly flashToast: (msg: string) => void
}

function normalizeDetailLabels(
  raw: unknown,
  palette: Readonly<Record<string, string>>,
  fallback: readonly BoardLabelInfo[],
): readonly BoardLabelInfo[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown[] }).nodes)
        ? (raw as { nodes: unknown[] }).nodes
        : null)
  if (!list) return fallback
  const out: BoardLabelInfo[] = []
  for (const l of list) {
    if (typeof l === 'string' && l.trim()) {
      const name = l.trim()
      out.push({ name, color: palette[name.toLowerCase()] ?? '' })
    } else if (l && typeof l === 'object' && typeof (l as { name?: unknown }).name === 'string') {
      const rec = l as { name: string; color?: string }
      const name = rec.name.trim()
      if (name) {
        out.push({
          name,
          color: (rec.color && rec.color.replace(/^#/, '').toLowerCase()) || palette[name.toLowerCase()] || '',
        })
      }
    }
  }
  return out
}

export function TicketDetail({
  item,
  activeCwd,
  api,
  sync,
  host,
  locale,
  tr,
  renderPrompt,
  commentDraft,
  colorByLabelLower,
  onUpdateCommentDraft,
  onCloseDetail,
  onDeliverPrompt,
  flashToast,
}: TicketDetailProps) {
  const [loading, setLoading] = React.useState(true)
  const [errorMsg, setErrorMsg] = React.useState('')
  const [detailTicket, setDetailTicket] = React.useState<Record<string, unknown> | null>(null)
  const [comments, setComments] = React.useState<CommentEntry[]>([])
  const [patching, setPatching] = React.useState(false)
  const [newLabelInput, setNewLabelInput] = React.useState('')

  const scope = React.useMemo(() => scopeForItem(item.effortId, item.kind), [item.effortId, item.kind])

  const loadDetailAndComments = React.useCallback(async () => {
    setLoading(true)
    setErrorMsg('')
    const epoch = api.getSwitchEpoch()
    const [detailRes, commentsRes] = await Promise.all([
      api.call('/api/v1/tickets.detail', { cwd: activeCwd, key: item.key, ...scope, includeComments: true }, { epoch, workspaceScoped: true, domain: 'ticket-detail', abortPreviousInDomain: true }),
      api.call('/api/v1/tickets.comments', { cwd: activeCwd, key: item.key, ...scope, action: 'list' }, { epoch, workspaceScoped: true, domain: 'ticket-comments', abortPreviousInDomain: true }),
    ])
    if (epoch !== api.getSwitchEpoch()) return

    if (detailRes.ok) {
      const t = detailRes.data && typeof detailRes.data.ticket === 'object' ? detailRes.data.ticket : null
      setDetailTicket(t)
      const fromDetail = normalizeComments(t?.comments)
      const fromList = commentsRes.ok ? normalizeComments(commentsRes.data?.comments) : []
      setComments(fromList.length >= fromDetail.length ? fromList : fromDetail)
    } else if (!isStaleOrAbortedBoardResult(detailRes)) {
      setErrorMsg(detailRes.error.message)
      if (commentsRes.ok) setComments(normalizeComments(commentsRes.data?.comments))
    }
    setLoading(false)
  }, [activeCwd, api, item.key, scope])

  React.useEffect(() => {
    setDetailTicket(null)
    setComments([])
    void loadDetailAndComments()
  }, [loadDetailAndComments])

  const currentLabels = React.useMemo(
    () => (detailTicket ? normalizeDetailLabels(detailTicket.labels, colorByLabelLower, item.labels) : item.labels),
    [colorByLabelLower, detailTicket, item.labels],
  )
  const currentLabelLowers = React.useMemo(() => currentLabels.map((l) => l.name.toLowerCase()), [currentLabels])
  const currentState: 'open' | 'closed' = detailTicket && detailTicket.state
    ? (String(detailTicket.state).toLowerCase() === 'closed' ? 'closed' : 'open')
    : item.state
  const bodyText = detailTicket && typeof detailTicket.body === 'string' ? detailTicket.body : ''
  const titleText = detailTicket && typeof detailTicket.title === 'string' && detailTicket.title.trim() ? detailTicket.title.trim() : item.title
  const urlText = detailTicket && typeof detailTicket.url === 'string' && detailTicket.url.trim() ? detailTicket.url.trim() : item.url

  const actions = React.useMemo(
    () => buildTicketPromptActions({ ...item, title: titleText, url: urlText, labelNamesLower: currentLabelLowers }, locale, renderPrompt),
    [currentLabelLowers, item, locale, renderPrompt, titleText, urlText],
  )
  const primaryAction = actions[0]

  const applyPatch = async (patch: Record<string, unknown>, okToast: string) => {
    if (patching) return
    setPatching(true)
    setErrorMsg('')
    try {
      const res = await api.call('/api/v1/tickets.patch', { cwd: activeCwd, key: item.key, ...scope, patch }, { epoch: api.getSwitchEpoch(), workspaceScoped: true, domain: 'ticket-patch' })
      if (!res.ok) {
        if (!isStaleOrAbortedBoardResult(res)) {
          setErrorMsg(res.error.message)
          flashToast(res.error.message)
        }
        return
      }
      const patchTicket = res.data?.ticket
      if (patchTicket && typeof patchTicket === 'object') {
        setDetailTicket((prev) => ({ ...(prev ?? {}), ...patchTicket }))
      }
      await sync.applyWriteRev(activeCwd)
      flashToast(okToast)
    } finally {
      setPatching(false)
    }
  }

  const handleAddCustomLabel = () => {
    const clean = newLabelInput.trim()
    if (!clean) return
    setNewLabelInput('')
    void applyPatch({ addLabels: [clean] }, locale === 'zh' ? `已添加标签：${clean}` : `Added label: ${clean}`)
  }

  const handleOpenExternal = React.useCallback((url: string) => {
    host.openExternal(url)
  }, [host])

  const semanticTitle = `[#${item.key}] ${titleText}`
  const isRemoteUrl = /^https?:\/\//i.test(urlText)

  return (
    <DetailShell
      as="section"
      className="ms-ticket-detail"
      testId="ticket-detail"
      ticketKey={item.key}
      containerKind={item.kind}
      ariaLabel={semanticTitle}
      backTestId="detail-back-btn"
      backLabel={`← ${tr('list.back')}`}
      onBack={onCloseDetail}
      headerLeading={
        <>
          <span className={`ms-pixel-badge ${item.kind === 'map' ? 'is-map' : item.kind === 'spec' ? 'is-spec' : ''}`}>
            #{item.key}
          </span>
          {item.effortId && <span className="ms-pixel-chip">{item.effortId}</span>}
          <span className={`ms-pixel-badge ${currentState === 'open' ? 'is-ready' : ''}`}>
            {currentState === 'closed' ? tr('card.closedSeal') : tr('card.openState')}
          </span>
        </>
      }
      headerTrailing={
        <>
          <button
            type="button"
            className="ms-btn"
            data-testid="detail-toggle-state-btn"
            disabled={patching}
            onClick={() => void applyPatch(
              currentState === 'closed' ? { status: 'open' } : { close: true },
              currentState === 'closed'
                ? (locale === 'zh' ? `已重开 #${item.key}` : `Reopened #${item.key}`)
                : (locale === 'zh' ? `已关闭 #${item.key}` : `Closed #${item.key}`),
            )}
          >
            {currentState === 'closed' ? tr('detail.reopenBtn') : tr('detail.closeBtn')}
          </button>
          {urlText && (
            <button
              type="button"
              className="ms-btn is-ghost"
              data-testid="detail-open-source-btn"
              onClick={() => {
                if (isRemoteUrl) host.openExternal(urlText)
                else host.openFile(urlText)
              }}
            >
              {tr('detail.viewOnTracker')}
            </button>
          )}
        </>
      }
    >
      <h3 className="ms-detail-title" data-testid="detail-title">
        {titleText}
      </h3>

      {errorMsg && (
        <div className="ms-error-card ms-board-inline-alert" role="alert">
          {errorMsg}
        </div>
      )}

      {item.blockedBy.length > 0 && (
        <div className="ms-detail-blocked-row" data-testid="detail-blocked-by">
          <span className="ms-pixel-num">{tr('detail.blockedPrefix')}</span>
          {item.blockedBy.map((b) => (
            <span key={b.key} className={`ms-pixel-chip ${b.state === 'closed' ? '' : 'is-blocked'}`}>
              #{b.key}{b.title ? ` ${b.title}` : ''}{b.state ? ` (${b.state})` : ''}
            </span>
          ))}
        </div>
      )}

      <div className="ms-detail-body-card" data-testid="detail-body">
        {loading && !detailTicket ? (
          <span className="ms-muted-text">{tr('list.loading')}</span>
        ) : bodyText.trim() ? (
          <SafeMarkdown md={bodyText} onOpenExternalUrl={handleOpenExternal} />
        ) : (
          <span className="ms-muted-text">{tr('detail.noBody')}</span>
        )}
      </div>

      {primaryAction && (
        <div className="ms-detail-actions-bar" data-testid="detail-actions">
          <button
            type="button"
            className="ms-btn is-primary"
            data-testid="detail-action-auto"
            onClick={() => void onDeliverPrompt(primaryAction.prompt, { mode: 'auto', label: `[#${item.key}] ${primaryAction.label}`, title: semanticTitle, cwd: activeCwd })}
          >
            {primaryAction.label}
          </button>
          <button
            type="button"
            className="ms-btn"
            data-testid="detail-action-context"
            onClick={() => void onDeliverPrompt(primaryAction.prompt, { mode: 'context', label: `[#${item.key}] ${primaryAction.label}`, title: semanticTitle, cwd: activeCwd })}
          >
            {tr('card.context')}
          </button>
          <button
            type="button"
            className="ms-btn"
            data-testid="detail-action-new-session"
            onClick={() => void onDeliverPrompt(primaryAction.prompt, { mode: 'new-session', label: `[#${item.key}] ${primaryAction.label}`, title: semanticTitle, cwd: activeCwd })}
          >
            {tr('card.newSession')}
          </button>
          {actions.slice(1).map((act) => (
            <button
              key={act.id}
              type="button"
              className="ms-btn is-ghost"
              data-testid={`detail-action-extra-${act.id}`}
              onClick={() => void onDeliverPrompt(act.prompt, { mode: 'auto', label: `[#${item.key}] ${act.label}`, title: semanticTitle, cwd: activeCwd })}
            >
              {act.label}
            </button>
          ))}
        </div>
      )}

      <div className="ms-detail-labels-panel">
        {currentLabels.length > 0 && (
          <div className="ms-detail-label-chips">
            {currentLabels.map((lbl) => (
              <span key={lbl.name} className="ms-pixel-chip" data-testid={`detail-label-${lbl.name}`}>
                {lbl.color && (
                  <span
                    className="ms-label-dot"
                    aria-hidden="true"
                    style={{ background: `#${lbl.color}` }}
                  />
                )}
                <span>{lbl.name}</span>
                <button
                  type="button"
                  className="ms-chip-remove-btn"
                  aria-label={tr('list.filterRemoveAria', { name: lbl.name })}
                  data-testid={`detail-remove-label-${lbl.name}`}
                  disabled={patching}
                  onClick={() => void applyPatch(
                    { removeLabels: [lbl.name] },
                    locale === 'zh' ? `已移除标签：${lbl.name}` : `Removed label: ${lbl.name}`,
                  )}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="ms-detail-triage-switcher" data-testid="detail-triage-switcher">
          {TRIAGE_STATE_LABELS.map((triageLabel) => {
            const active = currentLabelLowers.includes(triageLabel)
            return (
              <button
                key={triageLabel}
                type="button"
                className={`ms-btn ${active ? 'is-active' : 'is-ghost'}`}
                data-testid={`detail-triage-${triageLabel}`}
                disabled={patching || active}
                onClick={() => void applyPatch(
                  { addLabels: [triageLabel] },
                  locale === 'zh' ? `状态标签已切换为 ${triageLabel}` : `Triage set to ${triageLabel}`,
                )}
              >
                {triageLabel}
              </button>
            )
          })}
        </div>

        <form
          className="ms-detail-add-label-form"
          onSubmit={(e) => {
            e.preventDefault()
            handleAddCustomLabel()
          }}
        >
          <input
            type="text"
            className="ms-path-input"
            data-testid="detail-add-label-input"
            value={newLabelInput}
            onChange={(e) => setNewLabelInput(e.target.value)}
            placeholder={tr('detail.addLabelPlaceholder')}
          />
          <button
            type="button"
            className="ms-btn"
            data-testid="detail-add-label-btn"
            disabled={patching || !newLabelInput.trim()}
            onClick={handleAddCustomLabel}
          >
            + {tr('detail.addLabelBtn')}
          </button>
        </form>
      </div>

      <TicketComments
        activeCwd={activeCwd}
        ticketKey={item.key}
        scope={scope}
        api={api}
        sync={sync}
        locale={locale}
        tr={tr}
        comments={comments}
        commentDraft={commentDraft}
        onUpdateCommentDraft={onUpdateCommentDraft}
        onCommentsUpdated={setComments}
        onError={setErrorMsg}
        onOpenExternalUrl={handleOpenExternal}
        flashToast={flashToast}
      />
    </DetailShell>
  )
}
