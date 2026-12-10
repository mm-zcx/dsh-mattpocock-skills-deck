/**
 * 「历史与撤销」子视图。
 * 提供提交历史流（关键词筛选 + 分页加载）、提交备注（git notes）预检读写，以及安全撤销/重置预检入口。
 */

import { useState, type FormEvent } from 'react'

import { formatCommitTime, vcText } from './vc-helpers.js'
import type { LocaleCode, VcCommitEntry } from './vc-types.js'

export interface VcCommitHistoryViewProps {
  readonly locale: LocaleCode
  readonly commits: readonly VcCommitEntry[]
  readonly hasMore: boolean
  readonly loading: boolean
  readonly searchQuery: string
  readonly error: string | null
  readonly busy: boolean
  readonly selectedNote: { readonly rev: string; readonly text: string } | null
  readonly onSearch: (query: string) => void
  readonly onLoadMore: () => void
  readonly onLoadNote: (rev: string) => void
  readonly onSaveNote: (rev: string, text: string) => Promise<boolean>
  readonly onPrecheckUndo: (opts: {
    readonly op: 'reset-soft' | 'reset-mixed' | 'reset-hard' | 'revert' | 'cherry-pick'
    readonly target: string
  }) => void
}

export function VcCommitHistoryView(props: VcCommitHistoryViewProps) {
  const {
    locale,
    commits,
    hasMore,
    loading,
    searchQuery,
    error,
    busy,
    selectedNote,
    onSearch,
    onLoadMore,
    onLoadNote,
    onSaveNote,
    onPrecheckUndo,
  } = props

  const [draftQuery, setDraftQuery] = useState<string>(searchQuery)
  const [editingRev, setEditingRev] = useState<string | null>(null)
  const [noteDraft, setNoteDraft] = useState<string>('')

  const handleSearchSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    onSearch(draftQuery)
  }

  const handleOpenNote = async (rev: string) => {
    setEditingRev(rev)
    setNoteDraft(selectedNote?.rev === rev ? selectedNote.text : '')
    await onLoadNote(rev)
  }

  const currentLoadedText =
    editingRev && selectedNote?.rev === editingRev ? selectedNote.text : noteDraft

  const handleSaveNote = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!editingRev) return
    const ok = await onSaveNote(editingRev, noteDraft || currentLoadedText)
    if (ok) {
      setEditingRev(null)
    }
  }

  return (
    <div
      className="ms-vc-history-view"
      data-testid="vc-view-history"
      style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
    >
      <form
        onSubmit={handleSearchSubmit}
        className="ms-vc-history-search"
        style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}
      >
        <input
          type="text"
          className="ms-vc-input"
          data-testid="vc-history-search-input"
          value={draftQuery}
          placeholder={vcText(locale, '按提交说明关键词筛选…', 'Filter commits by keyword...')}
          onChange={(e) => setDraftQuery(e.target.value)}
          style={{ flex: '1 1 160px', fontSize: '12px' }}
        />
        <button type="submit" className="ms-btn" data-testid="vc-history-search-btn" disabled={loading}>
          {vcText(locale, '搜索', 'Search')}
        </button>
        {searchQuery ? (
          <button
            type="button"
            className="ms-btn"
            onClick={() => {
              setDraftQuery('')
              onSearch('')
            }}
          >
            {vcText(locale, '清除', 'Clear')}
          </button>
        ) : null}
      </form>

      {error ? (
        <div className="ms-error-card" style={{ fontSize: '12px', padding: '6px' }}>
          {error}
        </div>
      ) : null}

      {commits.length === 0 ? (
        <div className="ms-empty-state" style={{ fontSize: '12px', padding: '10px' }}>
          {loading
            ? vcText(locale, '正在加载提交历史…', 'Loading commit history...')
            : vcText(locale, '暂无匹配的提交记录', 'No commits found')}
        </div>
      ) : (
        <ul
          className="ms-vc-history-list"
          data-testid="vc-history-list"
          style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}
        >
          {commits.map((commit) => (
            <li
              key={commit.oid}
              className="ms-pixel-card ms-vc-commit-card"
              data-testid={`vc-commit-item-${commit.shortOid}`}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
                padding: '8px',
                border: '1px solid var(--ms-border, #334155)',
                borderRadius: '6px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '6px' }}>
                <strong style={{ fontSize: '12px', overflowWrap: 'anywhere' }}>{commit.subject}</strong>
                <code style={{ fontSize: '11px', opacity: 0.85, flexShrink: 0 }}>{commit.shortOid}</code>
              </div>

              <div className="ms-muted-text" style={{ fontSize: '11px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {commit.authorName ? <span>{commit.authorName}</span> : null}
                {commit.timestampMs ? <span>{formatCommitTime(commit.timestampMs, locale)}</span> : null}
                {commit.refs?.map((refName) => (
                  <span key={refName} className="ms-pixel-badge">
                    {refName}
                  </span>
                ))}
              </div>

              <div className="ms-action-row" style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', marginTop: '2px' }}>
                <button
                  type="button"
                  className="ms-btn"
                  data-testid={`vc-note-btn-${commit.shortOid}`}
                  disabled={busy}
                  onClick={() => void handleOpenNote(commit.oid)}
                >
                  {vcText(locale, '备注', 'Note')}
                </button>
                <button
                  type="button"
                  className="ms-btn"
                  data-testid={`vc-revert-btn-${commit.shortOid}`}
                  disabled={busy}
                  onClick={() => onPrecheckUndo({ op: 'revert', target: commit.oid })}
                >
                  Revert
                </button>
                <button
                  type="button"
                  className="ms-btn"
                  disabled={busy}
                  onClick={() => onPrecheckUndo({ op: 'cherry-pick', target: commit.oid })}
                >
                  Cherry-pick
                </button>
                <button
                  type="button"
                  className="ms-btn"
                  data-testid={`vc-reset-soft-btn-${commit.shortOid}`}
                  disabled={busy}
                  onClick={() => onPrecheckUndo({ op: 'reset-soft', target: commit.oid })}
                >
                  Reset Soft
                </button>
                <button
                  type="button"
                  className="ms-btn"
                  disabled={busy}
                  onClick={() => onPrecheckUndo({ op: 'reset-mixed', target: commit.oid })}
                >
                  Reset Mixed
                </button>
                <button
                  type="button"
                  className="ms-btn"
                  disabled={busy}
                  onClick={() => onPrecheckUndo({ op: 'reset-hard', target: commit.oid })}
                >
                  Reset Hard
                </button>
              </div>

              {editingRev === commit.oid ? (
                <form
                  onSubmit={handleSaveNote}
                  data-testid="vc-note-editor"
                  style={{ display: 'flex', flexDirection: 'column', gap: '4px', marginTop: '4px' }}
                >
                  <textarea
                    rows={2}
                    value={noteDraft || (selectedNote?.rev === commit.oid ? selectedNote.text : '')}
                    placeholder={vcText(locale, '输入该提交的 Git Note 备注…', 'Enter git note for this commit...')}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    style={{ width: '100%', boxSizing: 'border-box', fontSize: '12px' }}
                  />
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button type="submit" className="ms-btn" disabled={busy}>
                      {vcText(locale, '保存备注', 'Save note')}
                    </button>
                    <button type="button" className="ms-btn" onClick={() => setEditingRev(null)}>
                      {vcText(locale, '取消', 'Cancel')}
                    </button>
                  </div>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {hasMore ? (
        <button type="button" className="ms-btn" data-testid="vc-history-load-more" disabled={loading} onClick={onLoadMore}>
          {loading ? vcText(locale, '加载中…', 'Loading...') : vcText(locale, '加载更多提交', 'Load more commits')}
        </button>
      ) : null}
    </div>
  )
}
