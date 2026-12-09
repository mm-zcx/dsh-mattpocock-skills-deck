/**
 * src/web/features/map-v2/MapTicketDetailDrawer.tsx —— 内联子票 / 容器档案详情抽屉
 *
 * 按需调用 `POST /api/v1/tickets.detail` 加载完整正文与评论，支持发表评论、
 * 触发推荐提示词送达与打开来源，全部请求携带 `workspaceScoped: true` 与切仓代次防护。
 */

import * as React from 'react'

import { isStaleOrAbortedResult, type WebApiClient } from '../../api/client.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { DeliverPromptOptions } from '../../shell/feature-props.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { PromptDeliveryOutcome, SidecarHostBridge } from '../../shell/sidecar-host.js'
import type { SyncController } from '../../state/sync-controller.js'

interface DrawerComment {
  readonly author: string
  readonly body: string
  readonly createdAt: string
}

export interface MapTicketDetailDrawerProps {
  readonly activeCwd: string
  readonly ticketKey: string
  readonly fallbackTitle: string
  readonly fallbackUrl: string
  readonly scope: { readonly effort?: string; readonly feature?: string }
  readonly api: WebApiClient
  readonly sync: SyncController
  readonly host: SidecarHostBridge
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly promptText: string
  readonly actionLabel: string
  readonly actionDisabled: boolean
  readonly onClose: () => void
  readonly onDeliverPrompt: (text: string, opts?: DeliverPromptOptions) => Promise<PromptDeliveryOutcome>
  readonly flashToast: (msg: string) => void
}

function normalizeDrawerComments(raw: unknown): DrawerComment[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown[] }).nodes)
        ? (raw as { nodes: unknown[] }).nodes
        : [])
  const out: DrawerComment[] = []
  for (const row of list) {
    if (!row || typeof row !== 'object') continue
    const rec = row as Record<string, unknown>
    const authorObj = rec.author && typeof rec.author === 'object' ? (rec.author as Record<string, unknown>) : null
    const author = authorObj
      ? String(authorObj.login ?? authorObj.name ?? '')
      : (typeof rec.author === 'string' ? rec.author : '')
    out.push({
      author: author || 'user',
      body: typeof rec.body === 'string' ? rec.body : '',
      createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : '',
    })
  }
  return out
}

function normalizeDrawerLabels(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown[] }).nodes)
        ? (raw as { nodes: unknown[] }).nodes
        : [])
  const out: string[] = []
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) out.push(item.trim())
    else if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
      const n = (item as { name: string }).name.trim()
      if (n) out.push(n)
    }
  }
  return out
}

export function MapTicketDetailDrawer({
  activeCwd,
  ticketKey,
  fallbackTitle,
  fallbackUrl,
  scope,
  api,
  sync,
  host,
  locale,
  tr,
  promptText,
  actionLabel,
  actionDisabled,
  onClose,
  onDeliverPrompt,
  flashToast,
}: MapTicketDetailDrawerProps) {
  const [loading, setLoading] = React.useState(true)
  const [errorMsg, setErrorMsg] = React.useState('')
  const [ticket, setTicket] = React.useState<Record<string, unknown> | null>(null)
  const [comments, setComments] = React.useState<DrawerComment[]>([])
  const [commentDraft, setCommentDraft] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  const mountedRef = React.useRef(true)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadDetail = React.useCallback(async () => {
    setLoading(true)
    setErrorMsg('')
    const epoch = api.getSwitchEpoch()
    const res = await api.call(
      '/api/v1/tickets.detail',
      { cwd: activeCwd, key: ticketKey, ...scope, includeComments: true },
      { epoch, workspaceScoped: true, domain: 'map-v2-ticket-detail', abortPreviousInDomain: true },
    )
    if (!mountedRef.current || epoch !== api.getSwitchEpoch() || isStaleOrAbortedResult(res)) return
    if (res.ok) {
      const rec = res.data && typeof res.data.ticket === 'object' ? res.data.ticket : null
      setTicket(rec)
      setComments(normalizeDrawerComments(rec?.comments))
    } else {
      setErrorMsg(res.error.message)
    }
    setLoading(false)
  }, [activeCwd, api, scope, ticketKey])

  React.useEffect(() => {
    setTicket(null)
    setComments([])
    setCommentDraft('')
    void loadDetail()
  }, [loadDetail])

  const titleText = ticket && typeof ticket.title === 'string' && ticket.title.trim()
    ? ticket.title.trim()
    : fallbackTitle
  const bodyText = ticket && typeof ticket.body === 'string' ? ticket.body : ''
  const urlText = ticket && typeof ticket.url === 'string' && ticket.url.trim() ? ticket.url.trim() : fallbackUrl
  const labels = React.useMemo(() => normalizeDrawerLabels(ticket?.labels), [ticket])
  const stateRaw = ticket && typeof ticket.state === 'string' ? ticket.state.trim().toUpperCase() : ''
  const isClosed = stateRaw === 'CLOSED' || stateRaw === 'MERGED'
  const isRemoteUrl = /^https?:\/\//i.test(urlText)
  const semanticTitle = `[#${ticketKey}] ${titleText}`

  const handleSubmitComment = async () => {
    const clean = commentDraft.trim()
    if (!clean || submitting) return
    setSubmitting(true)
    setErrorMsg('')
    const epoch = api.getSwitchEpoch()
    try {
      const res = await api.call(
        '/api/v1/tickets.comments',
        { cwd: activeCwd, key: ticketKey, ...scope, action: 'add', body: clean },
        { epoch, workspaceScoped: true, domain: 'map-v2-ticket-comment' },
      )
      if (!mountedRef.current || epoch !== api.getSwitchEpoch() || isStaleOrAbortedResult(res)) return
      if (!res.ok) {
        setErrorMsg(res.error.message)
        flashToast(res.error.message)
        return
      }
      const next = normalizeDrawerComments(res.data?.comments)
      if (next.some((c) => c.body.includes(clean))) {
        setComments(next)
      } else {
        setComments((prev) => [...prev, { author: 'local', body: clean, createdAt: new Date().toISOString() }])
      }
      setCommentDraft('')
      flashToast(tr('panel.submitted'))
      void sync.applyWriteRev(activeCwd)
    } finally {
      if (mountedRef.current) setSubmitting(false)
    }
  }

  return (
    <aside
      className="ms-pixel-card ms-map-detail-drawer"
      data-testid="map-v2-detail-drawer"
      data-ticket-key={ticketKey}
      aria-label={semanticTitle}
      style={{ gap: '8px', borderColor: 'var(--ms-primary)' }}
    >
      <div className="ms-pixel-card-hd">
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="ms-btn"
            data-testid="map-v2-detail-close-btn"
            onClick={onClose}
          >
            ← {tr('list.back')}
          </button>
          <span className="ms-pixel-badge">{`#${ticketKey}`}</span>
          {stateRaw && (
            <span className={`ms-pixel-badge ${isClosed ? '' : 'is-ready'}`}>
              {isClosed ? tr('card.closedSeal') : tr('card.openState')}
            </span>
          )}
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="ms-btn is-active"
            data-testid="map-v2-detail-action-auto"
            disabled={actionDisabled || !promptText}
            onClick={() => void onDeliverPrompt(promptText, {
              mode: 'auto',
              label: `[#${ticketKey}] ${actionLabel}`,
              title: semanticTitle,
              cwd: activeCwd,
            })}
          >
            {actionLabel}
          </button>
          <button
            type="button"
            className="ms-btn"
            data-testid="map-v2-detail-action-new"
            disabled={actionDisabled || !promptText}
            onClick={() => void onDeliverPrompt(promptText, {
              mode: 'new-session',
              label: `[#${ticketKey}] ${actionLabel}`,
              title: semanticTitle,
              cwd: activeCwd,
            })}
          >
            {tr('card.newSession')}
          </button>
          {urlText && (
            <button
              type="button"
              className="ms-btn"
              data-testid="map-v2-detail-open-source"
              onClick={() => {
                if (isRemoteUrl) host.openExternal(urlText)
                else host.openFile(urlText)
              }}
            >
              {tr('detail.viewOnTracker')}
            </button>
          )}
        </div>
      </div>

      <h3 className="ms-pixel-card-title" data-testid="map-v2-detail-title" style={{ fontSize: '14px', margin: 0 }}>
        {titleText}
      </h3>

      {labels.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
          {labels.map((lbl) => (
            <span key={lbl} className="ms-pixel-chip">{lbl}</span>
          ))}
        </div>
      )}

      {errorMsg && (
        <div className="ms-error-card" data-testid="map-v2-detail-error" role="alert" style={{ padding: '6px 8px' }}>
          {errorMsg}
        </div>
      )}

      <div
        data-testid="map-v2-detail-body"
        style={{
          padding: '8px 10px',
          borderRadius: '6px',
          border: '1px solid var(--ms-border)',
          background: 'var(--ms-bg)',
        }}
      >
        {loading && !ticket ? (
          <span className="ms-muted-text">{tr('list.loading')}</span>
        ) : bodyText.trim() ? (
          <pre
            style={{
              margin: 0,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontFamily: 'var(--ms-font-sans)',
              fontSize: '12px',
              lineHeight: 1.5,
            }}
          >
            {bodyText}
          </pre>
        ) : (
          <span className="ms-muted-text">{tr('detail.noBody')}</span>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
        <strong style={{ fontSize: '12px' }}>
          {locale === 'zh' ? `评论 (${comments.length})` : `Comments (${comments.length})`}
        </strong>

        <div data-testid="map-v2-detail-comments" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {comments.length === 0 ? (
            <span className="ms-muted-text">{tr('detail.noComments')}</span>
          ) : (
            comments.map((cmt, idx) => (
              <div
                key={`${idx}-${cmt.createdAt}`}
                style={{
                  padding: '6px 8px',
                  borderRadius: '6px',
                  border: '1px solid var(--ms-border)',
                  background: 'var(--ms-bg)',
                }}
              >
                <div className="ms-pixel-num">
                  {`@${cmt.author}${cmt.createdAt ? ` · ${cmt.createdAt.slice(0, 16)}` : ''}`}
                </div>
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: '12px' }}>
                  {cmt.body}
                </div>
              </div>
            ))
          )}
        </div>

        <form
          style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}
          onSubmit={(e) => {
            e.preventDefault()
            void handleSubmitComment()
          }}
        >
          <textarea
            data-testid="map-v2-detail-comment-input"
            rows={2}
            value={commentDraft}
            onChange={(e) => setCommentDraft(e.target.value)}
            placeholder={tr('detail.cmtPlaceholder')}
            style={{
              width: '100%',
              padding: '6px 8px',
              borderRadius: '6px',
              border: '1px solid var(--ms-card-border)',
              background: 'var(--ms-bg)',
              color: 'var(--ms-fg)',
              fontFamily: 'var(--ms-font-sans)',
              fontSize: '12px',
            }}
          />
          <div>
            <button
              type="submit"
              className="ms-btn is-active"
              data-testid="map-v2-detail-comment-submit"
              disabled={submitting || !commentDraft.trim()}
            >
              {submitting ? tr('detail.cmtSending') : tr('detail.cmtSend')}
            </button>
          </div>
        </form>
      </div>
    </aside>
  )
}
