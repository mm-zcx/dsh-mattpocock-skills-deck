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
import { isEditableElement, isImeComposingKeyEvent } from '../../shell/shell-parts.js'
import type { PromptDeliveryOutcome, SidecarHostBridge } from '../../shell/sidecar-host.js'
import type { SyncController } from '../../state/sync-controller.js'
import { useUnsavedBeforeUnload } from './board-drafts.js'
import {
  buildTicketPromptActions,
  isStaleOrAbortedBoardResult,
  scopeForItem,
  type BoardItem,
} from './board-model.js'
import { TicketComments, normalizeComments, type CommentEntry } from './TicketComments.js'
import { TicketDetailLabels, normalizeDetailLabels } from './TicketDetailLabels.js'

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
  const patchingRef = React.useRef(false)

  useUnsavedBeforeUnload(Boolean(commentDraft.trim()))

  const scope = React.useMemo(() => scopeForItem(item.effortId, item.kind), [item.effortId, item.kind])

  const handleBack = React.useCallback(() => {
    if (commentDraft.trim()) {
      flashToast(
        locale === 'zh'
          ? `已保留 #${item.key} 的未发送评论草稿，下次打开可继续编辑`
          : `Saved unsent comment draft for #${item.key}`,
      )
    }
    onCloseDetail()
  }, [commentDraft, flashToast, item.key, locale, onCloseDetail])

  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isImeComposingKeyEvent(e)) return
      if (isEditableElement(e.target)) return
      e.preventDefault()
      handleBack()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleBack])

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

  const applyPatch = React.useCallback(async (patch: Record<string, unknown>, okToast: string) => {
    if (patchingRef.current || patching) return
    patchingRef.current = true
    setPatching(true)
    setErrorMsg('')
    try {
      const res = await api.call('/api/v1/tickets.patch', { cwd: activeCwd, key: item.key, ...scope, patch }, { epoch: api.getSwitchEpoch(), workspaceScoped: true, domain: 'ticket-patch' })
      if (!res.ok) {
        if (!isStaleOrAbortedBoardResult(res)) {
          // 页内已有 role="alert" 错误横幅，不再重复触发同文案 Toast 以免读屏双播。
          setErrorMsg(res.error.message)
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
      patchingRef.current = false
      setPatching(false)
    }
  }, [activeCwd, api, flashToast, item.key, patching, scope, sync])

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
      onBack={handleBack}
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
            aria-busy={patching}
            disabled={patching}
            onClick={() => void applyPatch(
              currentState === 'closed' ? { status: 'open' } : { close: true },
              currentState === 'closed'
                ? (locale === 'zh' ? `已重开 #${item.key}` : `Reopened #${item.key}`)
                : (locale === 'zh' ? `已关闭 #${item.key}` : `Closed #${item.key}`),
            )}
          >
            {patching
              ? (locale === 'zh' ? '处理中…' : 'Saving…')
              : (currentState === 'closed' ? tr('detail.reopenBtn') : tr('detail.closeBtn'))}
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
        <div className="ms-board-feedback-banner is-error" role="alert" data-testid="detail-error-banner">
          {errorMsg}
        </div>
      )}

      {item.blockedBy.length > 0 && (
        <div className="ms-detail-blocked-row" data-testid="detail-blocked-by">
          <span className="ms-pixel-num">{tr('detail.blockedPrefix')}</span>
          {item.blockedBy.map((b) => (
            <span key={b.key} className={`ms-pixel-chip ${b.state === 'closed' ? '' : 'is-blocked'}`}>
              #{b.key}{b.title ? ` ${b.title}` : ''}{b.state ? ` (${b.state === 'closed' ? tr('card.closedSeal') : tr('card.openState')})` : ''}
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

      <TicketDetailLabels
        labels={currentLabels}
        labelLowers={currentLabelLowers}
        patching={patching}
        locale={locale}
        tr={tr}
        onApplyPatch={(patch, okToast) => void applyPatch(patch, okToast)}
      />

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
