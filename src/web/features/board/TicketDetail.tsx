/**
 * src/web/features/board/TicketDetail.tsx —— 单票详情视图、状态切换、标签调整与动作送达
 */

import * as React from 'react'

import type { WebApiClient } from '../../api/client.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { DeliverPromptOptions } from '../../shell/feature-props.js'
import type { RenderPromptFn, TranslateFn } from '../../shell/i18n.js'
import type { PromptDeliveryOutcome, SidecarHostBridge } from '../../shell/sidecar-host.js'
import type { SyncController } from '../../state/sync-controller.js'
import { TicketComments, normalizeComments, type CommentEntry } from './TicketComments.js'
import {
  TRIAGE_STATE_LABELS,
  buildTicketPromptActions,
  contrastTextForHex,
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

function normalizeDetailLabels(raw: unknown, palette: Readonly<Record<string, string>>, fallback: readonly BoardLabelInfo[]): readonly BoardLabelInfo[] {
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
      if (name) out.push({ name, color: (rec.color && rec.color.replace(/^#/, '').toLowerCase()) || palette[name.toLowerCase()] || '' })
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

  const semanticTitle = `[#${item.key}] ${titleText}`
  const isRemoteUrl = /^https?:\/\//i.test(urlText)

  return (
    <section
      className="ms-pixel-card"
      data-testid="ticket-detail"
      data-ticket-key={item.key}
      style={{
        gap: '10px',
        borderColor: item.kind === 'map' ? 'var(--ms-map-purple)' : item.kind === 'spec' ? 'var(--ms-spec-blue)' : 'var(--ms-card-border)',
      }}
    >
      <div className="ms-pixel-card-hd">
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <button type="button" className="ms-btn" data-testid="detail-back-btn" onClick={onCloseDetail}>
            ← {tr('list.back')}
          </button>
          <span className={`ms-pixel-badge ${item.kind === 'map' ? 'is-map' : item.kind === 'spec' ? 'is-spec' : ''}`}>#{item.key}</span>
          {item.effortId && <span className="ms-pixel-chip">{item.effortId}</span>}
          <span className={`ms-pixel-badge ${currentState === 'open' ? 'is-ready' : ''}`}>
            {currentState === 'closed' ? tr('card.closedSeal') : tr('card.openState')}
          </span>
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
          <button
            type="button" className="ms-btn" data-testid="detail-toggle-state-btn" disabled={patching}
            onClick={() => void applyPatch(currentState === 'closed' ? { status: 'open' } : { close: true }, currentState === 'closed' ? (locale === 'zh' ? `已重开 #${item.key}` : `Reopened #${item.key}`) : (locale === 'zh' ? `已关闭 #${item.key}` : `Closed #${item.key}`))}
          >
            {currentState === 'closed' ? (locale === 'zh' ? '重开' : 'Reopen') : (locale === 'zh' ? '关闭' : 'Close')}
          </button>
          {urlText && (
            <button type="button" className="ms-btn" data-testid="detail-open-source-btn" onClick={() => { if (isRemoteUrl) host.openExternal(urlText); else host.openFile(urlText) }}>
              {tr('detail.viewOnTracker')}
            </button>
          )}
        </div>
      </div>

      <h3 className="ms-pixel-card-title" data-testid="detail-title" style={{ fontSize: '14px' }}>{titleText}</h3>

      {errorMsg && <div className="ms-error-card" role="alert" style={{ padding: '8px 10px' }}>{errorMsg}</div>}

      {item.blockedBy.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }} data-testid="detail-blocked-by">
          <span className="ms-pixel-num">{tr('detail.blockedPrefix')}</span>
          {item.blockedBy.map((b) => (
            <span key={b.key} className={`ms-pixel-chip ${b.state === 'closed' ? '' : 'is-triage'}`}>
              #{b.key}{b.title ? ` ${b.title}` : ''}{b.state ? ` (${b.state})` : ''}
            </span>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' }}>
          {currentLabels.map((lbl) => (
            <span key={lbl.name} className="ms-pixel-chip" data-testid={`detail-label-${lbl.name}`} style={lbl.color ? { background: `#${lbl.color}`, borderColor: `#${lbl.color}`, color: contrastTextForHex(lbl.color) } : undefined}>
              <span>{lbl.name}</span>
              <button
                type="button" aria-label={tr('list.filterRemoveAria', { name: lbl.name })} data-testid={`detail-remove-label-${lbl.name}`} disabled={patching}
                onClick={() => void applyPatch({ removeLabels: [lbl.name] }, locale === 'zh' ? `已移除标签：${lbl.name}` : `Removed label: ${lbl.name}`)}
                style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', padding: '0 2px', fontWeight: 700 }}
              >×</button>
            </span>
          ))}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }} data-testid="detail-triage-switcher">
          {TRIAGE_STATE_LABELS.map((triageLabel) => {
            const active = currentLabelLowers.includes(triageLabel)
            return (
              <button
                key={triageLabel} type="button" className={`ms-btn ${active ? 'is-active' : ''}`} data-testid={`detail-triage-${triageLabel}`} disabled={patching || active}
                onClick={() => void applyPatch({ addLabels: [triageLabel] }, locale === 'zh' ? `状态标签已切换为 ${triageLabel}` : `Triage set to ${triageLabel}`)}
              >{triageLabel}</button>
            )
          })}
        </div>

        <form style={{ display: 'flex', gap: '4px', alignItems: 'center' }} onSubmit={(e) => { e.preventDefault(); handleAddCustomLabel() }}>
          <input type="text" className="ms-path-input" data-testid="detail-add-label-input" value={newLabelInput} onChange={(e) => setNewLabelInput(e.target.value)} placeholder={locale === 'zh' ? '添加标签…' : 'Add label…'} />
          <button type="button" className="ms-btn" data-testid="detail-add-label-btn" disabled={patching || !newLabelInput.trim()} onClick={handleAddCustomLabel}>
            + {locale === 'zh' ? '标签' : 'Label'}
          </button>
        </form>
      </div>

      {primaryAction && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }} data-testid="detail-actions">
          <button type="button" className="ms-btn is-active" data-testid="detail-action-auto" onClick={() => void onDeliverPrompt(primaryAction.prompt, { mode: 'auto', label: `[#${item.key}] ${primaryAction.label}`, title: semanticTitle, cwd: activeCwd })}>
            {primaryAction.label}
          </button>
          <button type="button" className="ms-btn" data-testid="detail-action-context" onClick={() => void onDeliverPrompt(primaryAction.prompt, { mode: 'context', label: `[#${item.key}] ${primaryAction.label}`, title: semanticTitle, cwd: activeCwd })}>
            {locale === 'zh' ? '附上下文' : 'Context'}
          </button>
          <button type="button" className="ms-btn" data-testid="detail-action-new-session" onClick={() => void onDeliverPrompt(primaryAction.prompt, { mode: 'new-session', label: `[#${item.key}] ${primaryAction.label}`, title: semanticTitle, cwd: activeCwd })}>
            {tr('card.newSession')}
          </button>
          {actions.slice(1).map((act) => (
            <button key={act.id} type="button" className="ms-btn" data-testid={`detail-action-extra-${act.id}`} onClick={() => void onDeliverPrompt(act.prompt, { mode: 'auto', label: `[#${item.key}] ${act.label}`, title: semanticTitle, cwd: activeCwd })}>
              {act.label}
            </button>
          ))}
        </div>
      )}

      <div data-testid="detail-body" style={{ padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--ms-border)', background: 'var(--ms-bg)' }}>
        {loading && !detailTicket ? (
          <span className="ms-muted-text">{tr('list.loading')}</span>
        ) : bodyText.trim() ? (
          <pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontFamily: 'var(--ms-font-sans)', fontSize: '12px', lineHeight: 1.5 }}>
            {bodyText}
          </pre>
        ) : (
          <span className="ms-muted-text">{tr('detail.noBody')}</span>
        )}
      </div>

      <TicketComments
        activeCwd={activeCwd} ticketKey={item.key} scope={scope} api={api} sync={sync} locale={locale} tr={tr}
        comments={comments} commentDraft={commentDraft} onUpdateCommentDraft={onUpdateCommentDraft}
        onCommentsUpdated={setComments} onError={setErrorMsg} flashToast={flashToast}
      />
    </section>
  )
}
