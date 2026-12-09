/**
 * src/web/features/board/TicketComments.tsx —— 工单详情评论列表、草稿绑定与即时回显提交
 */

import * as React from 'react'

import type { WebApiClient } from '../../api/client.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { SyncController } from '../../state/sync-controller.js'
import { isStaleOrAbortedBoardResult } from './board-model.js'

export interface CommentEntry {
  readonly author: string
  readonly body: string
  readonly createdAt: string
}

export function normalizeComments(raw: unknown): CommentEntry[] {
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown[] }).nodes)
        ? (raw as { nodes: unknown[] }).nodes
        : [])
  const out: CommentEntry[] = []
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

export interface TicketCommentsProps {
  readonly activeCwd: string
  readonly ticketKey: string
  readonly scope: { effort?: string; feature?: string }
  readonly api: WebApiClient
  readonly sync: SyncController
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly comments: readonly CommentEntry[]
  readonly commentDraft: string
  readonly onUpdateCommentDraft: (value: string) => void
  readonly onCommentsUpdated: (next: CommentEntry[]) => void
  readonly onError: (message: string) => void
  readonly flashToast: (msg: string) => void
}

export function TicketComments({
  activeCwd,
  ticketKey,
  scope,
  api,
  sync,
  locale,
  tr,
  comments,
  commentDraft,
  onUpdateCommentDraft,
  onCommentsUpdated,
  onError,
  flashToast,
}: TicketCommentsProps) {
  const [submitting, setSubmitting] = React.useState(false)

  const handleSubmit = async () => {
    const clean = commentDraft.trim()
    if (!clean || submitting) return
    setSubmitting(true)
    onError('')
    try {
      const res = await api.call(
        '/api/v1/tickets.comments',
        { cwd: activeCwd, key: ticketKey, ...scope, action: 'add', body: clean },
        { epoch: api.getSwitchEpoch(), workspaceScoped: true, domain: 'ticket-comment-add' },
      )
      if (!res.ok) {
        if (!isStaleOrAbortedBoardResult(res)) {
          onError(res.error.message)
          flashToast(res.error.message)
        }
        return
      }
      const nextComments = normalizeComments(res.data?.comments)
      if (nextComments.some((c) => c.body.includes(clean))) {
        onCommentsUpdated(nextComments)
      } else {
        onCommentsUpdated([...comments, { author: 'local', body: clean, createdAt: new Date().toISOString() }])
      }
      onUpdateCommentDraft('')
      flashToast(tr('panel.submitted'))
      void sync.applyWriteRev(activeCwd)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
      <strong style={{ fontSize: '12px' }}>
        {locale === 'zh' ? `评论 (${comments.length})` : `Comments (${comments.length})`}
      </strong>

      <div data-testid="detail-comments-list" style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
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
              <div className="ms-pixel-num" style={{ marginBottom: '2px' }}>
                @{cmt.author}{cmt.createdAt ? ` · ${cmt.createdAt.slice(0, 16)}` : ''}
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
          void handleSubmit()
        }}
      >
        <textarea
          data-testid="detail-comment-input"
          rows={3}
          value={commentDraft}
          onChange={(e) => onUpdateCommentDraft(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault()
              void handleSubmit()
            }
          }}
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
            resize: 'vertical',
          }}
        />
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="ms-btn is-active"
            data-testid="detail-comment-submit"
            disabled={submitting || !commentDraft.trim()}
            onClick={() => void handleSubmit()}
          >
            {submitting ? tr('detail.cmtSending') : tr('detail.cmtSend')}
          </button>
        </div>
      </form>
    </div>
  )
}
