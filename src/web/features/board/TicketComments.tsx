/**
 * src/web/features/board/TicketComments.tsx —— 工单详情评论列表、草稿保留与快捷键提交流
 *
 * 重点保障：
 *   1. 支持 Ctrl+Enter / Cmd+Enter 快捷提交，并跳过中文输入法组词态回车；
 *   2. 同步 submittingRef + 状态双保险防重复发送，提交中锁定输入框避免并发改动；
 *   3. 提交失败时绝不清空用户输入，在输入区贴身展示错误并保留焦点便于直接重试；
 *   4. 存在未发送草稿时给出清晰状态标记和一键清空草稿动作。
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
  const [commentError, setCommentError] = React.useState('')
  const submittingRef = React.useRef(false)
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null)

  React.useEffect(() => {
    setCommentError('')
  }, [activeCwd, ticketKey])

  const rawCommentsTitle = tr('detail.commentsTitle', { n: comments.length })
  const commentsHeading = rawCommentsTitle === 'detail.commentsTitle'
    ? (locale === 'zh' ? `评论 (${comments.length})` : `Comments (${comments.length})`)
    : rawCommentsTitle

  const hasDraft = commentDraft.trim().length > 0

  const handleSubmit = async () => {
    const clean = commentDraft.trim()
    if (!clean || submittingRef.current || submitting) return
    submittingRef.current = true
    setSubmitting(true)
    setCommentError('')
    onError('')
    try {
      const res = await api.call(
        '/api/v1/tickets.comments',
        { cwd: activeCwd, key: ticketKey, ...scope, action: 'add', body: clean },
        { epoch: api.getSwitchEpoch(), workspaceScoped: true, domain: 'ticket-comment-add' },
      )
      if (!res.ok) {
        if (!isStaleOrAbortedBoardResult(res)) {
          // 页内评论错误提示已带 role="alert" 并关联 aria-describedby，避免重复 Toast 造成读屏双播。
          setCommentError(res.error.message)
          const el = textareaRef.current
          if (el && typeof el.focus === 'function') el.focus()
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
      setCommentError('')
      flashToast(tr('panel.submitted'))
      void sync.applyWriteRev(activeCwd)
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <div className="ms-detail-comments-section">
      <div className="ms-comment-section-head">
        <strong className="ms-detail-section-title">
          {commentsHeading}
        </strong>
        {hasDraft && (
          <span className="ms-pixel-chip is-triage ms-comment-draft-badge" data-testid="detail-comment-draft-badge">
            {locale === 'zh' ? '草稿已保留' : 'Draft kept'}
          </span>
        )}
      </div>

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
          ref={textareaRef}
          className={`ms-textarea${commentError ? ' is-invalid' : ''}`}
          data-testid="detail-comment-input"
          aria-label={locale === 'zh' ? '评论内容' : 'Comment'}
          aria-invalid={Boolean(commentError)}
          aria-describedby={commentError ? 'ms-detail-comment-error' : undefined}
          rows={3}
          readOnly={submitting}
          value={commentDraft}
          onChange={(e) => {
            onUpdateCommentDraft(e.target.value)
            if (commentError) setCommentError('')
          }}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent?.isComposing) {
              e.preventDefault()
              void handleSubmit()
            }
          }}
          placeholder={tr('detail.cmtPlaceholder')}
        />
        {commentError && (
          <div
            id="ms-detail-comment-error"
            className="ms-board-feedback-banner is-error"
            role="alert"
            data-testid="detail-comment-error"
          >
            {locale === 'zh'
              ? `发送失败，草稿已保留：${commentError}`
              : `Send failed (draft preserved): ${commentError}`}
          </div>
        )}
        <div className="ms-comment-form-footer">
          <span className="ms-comment-shortcut-hint">
            {locale === 'zh' ? 'Ctrl+Enter / ⌘+Enter 快捷发送' : 'Ctrl/Cmd+Enter to send'}
          </span>
          <div className="ms-comment-form-actions">
            {hasDraft && !submitting && (
              <button
                type="button"
                className="ms-btn is-ghost"
                data-testid="detail-comment-clear-draft"
                onClick={() => {
                  onUpdateCommentDraft('')
                  setCommentError('')
                  const el = textareaRef.current
                  if (el && typeof el.focus === 'function') el.focus()
                }}
              >
                {locale === 'zh' ? '清空草稿' : 'Clear draft'}
              </button>
            )}
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid="detail-comment-submit"
              aria-busy={submitting}
              disabled={submitting || !hasDraft}
              onClick={() => void handleSubmit()}
            >
              {submitting ? tr('detail.cmtSending') : tr('detail.cmtSend')}
            </button>
          </div>
        </div>
      </form>
    </div>
  )
}
