/**
 * src/web/features/board/TicketComments.tsx —— 工单详情评论列表（安全 Markdown 渲染）、草稿绑定与即时回显提交
 */

import * as React from 'react'

import type { WebApiClient } from '../../api/client.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import { SafeMarkdown } from '../../shared/safe-markdown.js'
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
  readonly onOpenExternalUrl?: (url: string) => void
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
  onOpenExternalUrl,
  flashToast,
}: TicketCommentsProps) {
  const [submitting, setSubmitting] = React.useState(false)
  const rawCommentsTitle = tr('detail.commentsTitle', { n: comments.length })
  const commentsHeading = rawCommentsTitle === 'detail.commentsTitle'
    ? (locale === 'zh' ? `评论 (${comments.length})` : `Comments (${comments.length})`)
    : rawCommentsTitle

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
    <div className="ms-detail-comments-section">
      <strong className="ms-detail-section-title">
        {commentsHeading}
      </strong>

      <div className="ms-detail-comments-list" data-testid="detail-comments-list">
        {comments.length === 0 ? (
          <span className="ms-muted-text">{tr('detail.noComments')}</span>
        ) : (
          comments.map((cmt, idx) => (
            <div key={`${idx}-${cmt.createdAt}`} className="ms-comment-card">
              <div className="ms-pixel-num ms-comment-meta">
                @{cmt.author}{cmt.createdAt ? ` · ${cmt.createdAt.slice(0, 16)}` : ''}
              </div>
              <SafeMarkdown
                md={cmt.body}
                className="ms-comment-md"
                onOpenExternalUrl={onOpenExternalUrl}
              />
            </div>
          ))
        )}
      </div>

      <form
        className="ms-comment-form"
        onSubmit={(e) => {
          e.preventDefault()
          void handleSubmit()
        }}
      >
        <textarea
          className="ms-textarea"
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
        />
        <div className="ms-comment-form-actions">
          <button
            type="button"
            className="ms-btn is-primary"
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
