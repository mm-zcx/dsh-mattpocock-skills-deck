/**
 * 「工作树与贮藏」子视图。
 * 展示多工作树目录（新增、锁定/解锁、清理、移除）与贮藏堆栈（保存、查看、应用、弹出、删除），所有写操作走预检签票。
 */

import { useState, type FormEvent } from 'react'

import { vcText } from './vc-helpers.js'
import type { LocaleCode, VcStashEntry, VcWorktreeRow } from './vc-types.js'

export interface VcWorktreesStashViewProps {
  readonly locale: LocaleCode
  readonly worktrees: readonly VcWorktreeRow[]
  readonly stashes: readonly VcStashEntry[]
  readonly stashPreview: { readonly selector: string; readonly text: string } | null
  readonly busy: boolean
  readonly onWorktreeOp: (opts: {
    readonly op: 'add' | 'remove' | 'prune' | 'lock' | 'unlock'
    readonly path?: string
    readonly branch?: string
    readonly reason?: string
  }) => void
  readonly onRefreshStashes: () => void
  readonly onInspectStash: (selector: string) => void
  readonly onStashOp: (opts: {
    readonly op: 'push' | 'push-untracked' | 'apply' | 'pop' | 'drop'
    readonly message?: string
    readonly selector?: string
  }) => void
}

export function VcWorktreesStashView(props: VcWorktreesStashViewProps) {
  const {
    locale,
    worktrees,
    stashes,
    stashPreview,
    busy,
    onWorktreeOp,
    onRefreshStashes,
    onInspectStash,
    onStashOp,
  } = props

  const [newWtPath, setNewWtPath] = useState<string>('')
  const [newWtBranch, setNewWtBranch] = useState<string>('')
  const [stashMessage, setStashMessage] = useState<string>('')

  const handleAddWorktree = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!newWtPath.trim()) return
    onWorktreeOp({
      op: 'add',
      path: newWtPath.trim(),
      branch: newWtBranch.trim() || undefined,
    })
    setNewWtPath('')
    setNewWtBranch('')
  }

  const handlePushStash = (includeUntracked: boolean) => {
    onStashOp({
      op: includeUntracked ? 'push-untracked' : 'push',
      message: stashMessage.trim() || undefined,
    })
    setStashMessage('')
  }

  return (
    <div
      className="ms-vc-worktrees-view"
      data-testid="vc-view-worktrees"
      style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
    >
      {/* 工作树区 */}
      <section
        className="ms-pixel-card"
        data-testid="vc-worktrees-section"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          padding: '8px',
          border: '1px solid var(--ms-border, #334155)',
          borderRadius: '6px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
          <strong style={{ fontSize: '12px' }}>
            {vcText(locale, '工作树 (Worktrees)', 'Worktrees')} ({worktrees.length})
          </strong>
          <button
            type="button"
            className="ms-btn"
            disabled={busy}
            onClick={() => onWorktreeOp({ op: 'prune' })}
          >
            {vcText(locale, '清理失效记录 (Prune)', 'Prune')}
          </button>
        </div>

        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {worktrees.map((wt) => (
            <li
              key={wt.path}
              data-testid={`vc-worktree-row-${wt.branch || wt.path}`}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
                padding: '6px',
                borderRadius: '4px',
                background: 'var(--ms-surface-2, rgba(30, 41, 59, 0.35))',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                <strong style={{ fontSize: '12px' }}>{wt.branch || '(detached)'}</strong>
                <div style={{ display: 'flex', gap: '4px' }}>
                  {wt.main ? <span className="ms-pixel-badge">{vcText(locale, '主工作树', 'main')}</span> : null}
                  {wt.locked ? <span className="ms-pixel-badge">{vcText(locale, '已锁定', 'locked')}</span> : null}
                  {wt.prunable ? <span className="ms-pixel-badge">{vcText(locale, '可清理', 'prunable')}</span> : null}
                </div>
              </div>
              <div className="ms-muted-text" style={{ fontSize: '11px', overflowWrap: 'anywhere' }}>
                {wt.path}
              </div>
              {!wt.main ? (
                <div className="ms-action-row" style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="ms-btn"
                    disabled={busy}
                    onClick={() => onWorktreeOp({ op: wt.locked ? 'unlock' : 'lock', path: wt.path })}
                  >
                    {wt.locked ? vcText(locale, '解锁', 'Unlock') : vcText(locale, '锁定', 'Lock')}
                  </button>
                  <button
                    type="button"
                    className="ms-btn"
                    disabled={busy}
                    onClick={() => onWorktreeOp({ op: 'remove', path: wt.path })}
                  >
                    {vcText(locale, '移除', 'Remove')}
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>

        <form onSubmit={handleAddWorktree} style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <input
            type="text"
            className="ms-vc-input"
            value={newWtPath}
            disabled={busy}
            placeholder={vcText(locale, '新工作树路径（绝对或相对）', 'New worktree path')}
            onChange={(e) => setNewWtPath(e.target.value)}
            style={{ flex: '1 1 150px', fontSize: '12px' }}
          />
          <input
            type="text"
            className="ms-vc-input"
            value={newWtBranch}
            disabled={busy}
            placeholder={vcText(locale, '分支名（可选）', 'Branch (optional)')}
            onChange={(e) => setNewWtBranch(e.target.value)}
            style={{ flex: '1 1 110px', fontSize: '12px' }}
          />
          <button type="submit" className="ms-btn" disabled={busy}>
            {vcText(locale, '新增工作树', 'Add Worktree')}
          </button>
        </form>
      </section>

      {/* 贮藏区 */}
      <section
        className="ms-pixel-card"
        data-testid="vc-stashes-section"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          padding: '8px',
          border: '1px solid var(--ms-border, #334155)',
          borderRadius: '6px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
          <strong style={{ fontSize: '12px' }}>
            {vcText(locale, '贮藏 (Stash)', 'Stashes')} ({stashes.length})
          </strong>
          <button type="button" className="ms-btn" disabled={busy} onClick={onRefreshStashes}>
            {vcText(locale, '刷新贮藏', 'Refresh')}
          </button>
        </div>

        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <input
            type="text"
            className="ms-vc-input"
            value={stashMessage}
            disabled={busy}
            placeholder={vcText(locale, '贮藏说明（可选）', 'Stash message (optional)')}
            onChange={(e) => setStashMessage(e.target.value)}
            style={{ flex: '1 1 160px', fontSize: '12px' }}
          />
          <button type="button" className="ms-btn" disabled={busy} onClick={() => handlePushStash(false)}>
            {vcText(locale, '保存贮藏', 'Stash Push')}
          </button>
          <button type="button" className="ms-btn" disabled={busy} onClick={() => handlePushStash(true)}>
            {vcText(locale, '含未跟踪 (-u)', 'Push (-u)')}
          </button>
        </div>

        {stashes.length === 0 ? (
          <div className="ms-muted-text" style={{ fontSize: '12px' }}>
            {vcText(locale, '当前暂无贮藏记录', 'No stash entries')}
          </div>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '6px' }}>
            {stashes.map((entry) => (
              <li
                key={entry.selector}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px',
                  padding: '6px',
                  borderRadius: '4px',
                  background: 'var(--ms-surface-2, rgba(30, 41, 59, 0.35))',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                  <strong style={{ fontSize: '12px', overflowWrap: 'anywhere' }}>{entry.message}</strong>
                  <code style={{ fontSize: '11px' }}>{entry.selector}</code>
                </div>
                <div className="ms-action-row" style={{ display: 'flex', gap: '4px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="ms-btn"
                    disabled={busy}
                    onClick={() => onInspectStash(entry.selector)}
                  >
                    {vcText(locale, '查看', 'Show')}
                  </button>
                  <button
                    type="button"
                    className="ms-btn"
                    disabled={busy}
                    onClick={() => onStashOp({ op: 'apply', selector: entry.selector })}
                  >
                    {vcText(locale, '应用', 'Apply')}
                  </button>
                  <button
                    type="button"
                    className="ms-btn"
                    disabled={busy}
                    onClick={() => onStashOp({ op: 'pop', selector: entry.selector })}
                  >
                    {vcText(locale, '弹出', 'Pop')}
                  </button>
                  <button
                    type="button"
                    className="ms-btn"
                    disabled={busy}
                    onClick={() => onStashOp({ op: 'drop', selector: entry.selector })}
                  >
                    {vcText(locale, '删除', 'Drop')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {stashPreview ? (
          <pre
            style={{
              margin: 0,
              padding: '6px',
              fontSize: '11px',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              borderRadius: '4px',
              background: 'var(--ms-surface-1, rgba(15, 23, 42, 0.5))',
            }}
          >
            {stashPreview.text}
          </pre>
        ) : null}
      </section>
    </div>
  )
}
