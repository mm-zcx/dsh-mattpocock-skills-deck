/**
 * 「分支、标签与远端同步」子视图。
 * 所有创建、切换、删除与 Fetch/Pull/Push/Sync 均走预检签票再执行，长同步任务自动接入任务条。
 */

import { useState, type FormEvent } from 'react'

import { vcText } from './vc-helpers.js'
import type { LocaleCode, VcBranchesData, VcRemoteInfo } from './vc-types.js'

export interface VcBranchesRemoteViewProps {
  readonly locale: LocaleCode
  readonly branchesData: VcBranchesData
  readonly remotes: readonly VcRemoteInfo[]
  readonly remotesLoading: boolean
  readonly remotesError: string | null
  readonly busy: boolean
  readonly onRefresh: () => void
  readonly onBranchOp: (opts: {
    readonly op: 'create' | 'switch' | 'delete' | 'tag-create' | 'tag-delete'
    readonly name: string
    readonly from?: string
    readonly force?: boolean
  }) => void
  readonly onRemoteOp: (opts: {
    readonly action: 'add' | 'remove'
    readonly name: string
    readonly url?: string
  }) => void
  readonly onSyncOp: (opts: {
    readonly action:
      | 'fetch'
      | 'pull-ff-only'
      | 'pull-merge'
      | 'pull-rebase'
      | 'push'
      | 'push-upstream'
      | 'force-push'
    readonly remote?: string
    readonly branch?: string
  }) => void
}

export function VcBranchesRemoteView(props: VcBranchesRemoteViewProps) {
  const {
    locale,
    branchesData,
    remotes,
    remotesLoading,
    remotesError,
    busy,
    onRefresh,
    onBranchOp,
    onRemoteOp,
    onSyncOp,
  } = props

  const [newBranchName, setNewBranchName] = useState<string>('')
  const [newBranchFrom, setNewBranchFrom] = useState<string>('')
  const [newTagName, setNewTagName] = useState<string>('')
  const [newRemoteName, setNewRemoteName] = useState<string>('')
  const [newRemoteUrl, setNewRemoteUrl] = useState<string>('')
  const [selectedRemote, setSelectedRemote] = useState<string>('origin')

  const handleCreateBranch = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!newBranchName.trim()) return
    onBranchOp({
      op: 'create',
      name: newBranchName.trim(),
      from: newBranchFrom.trim() || undefined,
    })
    setNewBranchName('')
    setNewBranchFrom('')
  }

  const handleCreateTag = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!newTagName.trim()) return
    onBranchOp({ op: 'tag-create', name: newTagName.trim() })
    setNewTagName('')
  }

  const handleAddRemote = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!newRemoteName.trim() || !newRemoteUrl.trim()) return
    onRemoteOp({ action: 'add', name: newRemoteName.trim(), url: newRemoteUrl.trim() })
    setNewRemoteName('')
    setNewRemoteUrl('')
  }

  const activeRemote = remotes.some((r) => r.name === selectedRemote)
    ? selectedRemote
    : remotes[0]?.name || 'origin'

  return (
    <div
      className="ms-vc-branches-view"
      data-testid="vc-view-branches"
      style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
    >
      {/* 远端同步快捷区 */}
      <section
        className="ms-pixel-card"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          padding: '8px',
          border: '1px solid var(--ms-border, #334155)',
          borderRadius: '6px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
          <strong style={{ fontSize: '12px' }}>{vcText(locale, '远端同步', 'Remote Sync')}</strong>
          <button type="button" className="ms-btn" disabled={busy || branchesData.loading} onClick={onRefresh}>
            {vcText(locale, '重载列表', 'Reload')}
          </button>
        </div>
        <div className="ms-action-row" style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="ms-btn"
            data-testid="vc-sync-fetch-btn"
            disabled={busy}
            onClick={() => onSyncOp({ action: 'fetch', remote: activeRemote })}
          >
            Fetch
          </button>
          <button
            type="button"
            className="ms-btn"
            data-testid="vc-sync-pull-ff-btn"
            disabled={busy}
            onClick={() => onSyncOp({ action: 'pull-ff-only', remote: activeRemote })}
          >
            Pull (FF)
          </button>
          <button
            type="button"
            className="ms-btn"
            disabled={busy}
            onClick={() => onSyncOp({ action: 'pull-rebase', remote: activeRemote })}
          >
            Pull (Rebase)
          </button>
          <button
            type="button"
            className="ms-btn"
            data-testid="vc-sync-push-btn"
            disabled={busy}
            onClick={() => onSyncOp({ action: 'push', remote: activeRemote })}
          >
            Push
          </button>
          <button
            type="button"
            className="ms-btn"
            disabled={busy}
            onClick={() => onSyncOp({ action: 'push-upstream', remote: activeRemote })}
          >
            Push -u
          </button>
          <button
            type="button"
            className="ms-btn"
            disabled={busy}
            onClick={() => onSyncOp({ action: 'force-push', remote: activeRemote })}
          >
            Force Push
          </button>
        </div>
      </section>

      {/* 新建分支 */}
      <form
        onSubmit={handleCreateBranch}
        className="ms-pixel-card"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          padding: '8px',
          border: '1px solid var(--ms-border, #334155)',
          borderRadius: '6px',
        }}
      >
        <strong style={{ fontSize: '12px' }}>{vcText(locale, '创建新分支', 'Create Branch')}</strong>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <input
            type="text"
            className="ms-vc-input"
            data-testid="vc-branch-create-input"
            value={newBranchName}
            disabled={busy}
            placeholder={vcText(locale, '新分支名，如 feat/vc', 'New branch name')}
            onChange={(e) => setNewBranchName(e.target.value)}
            style={{ flex: '1 1 130px', fontSize: '12px' }}
          />
          <input
            type="text"
            className="ms-vc-input"
            value={newBranchFrom}
            disabled={busy}
            placeholder={vcText(locale, '起点（默认 HEAD）', 'Start point (HEAD)')}
            onChange={(e) => setNewBranchFrom(e.target.value)}
            style={{ flex: '1 1 110px', fontSize: '12px' }}
          />
          <button type="submit" className="ms-btn" data-testid="vc-branch-create-btn" disabled={busy}>
            {vcText(locale, '创建分支', 'Create')}
          </button>
        </div>
      </form>

      {/* 分支列表 */}
      <section
        className="ms-pixel-card"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          padding: '8px',
          border: '1px solid var(--ms-border, #334155)',
          borderRadius: '6px',
        }}
      >
        <strong style={{ fontSize: '12px' }}>
          {vcText(locale, '本地分支', 'Local Branches')} ({branchesData.branches.length})
        </strong>
        {branchesData.error ? (
          <div className="ms-error-card" style={{ fontSize: '12px', padding: '6px' }}>
            {branchesData.error}
          </div>
        ) : branchesData.loading && branchesData.branches.length === 0 ? (
          <div className="ms-loading" style={{ fontSize: '12px' }}>
            {vcText(locale, '读取分支中…', 'Loading branches...')}
          </div>
        ) : (
          <ul
            data-testid="vc-branch-list"
            style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}
          >
            {branchesData.branches.map((branch) => (
              <li
                key={branch.name}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '6px',
                  flexWrap: 'wrap',
                  padding: '4px 6px',
                  borderRadius: '4px',
                  background: branch.current ? 'var(--ms-surface-2, rgba(59, 130, 246, 0.14))' : 'transparent',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', minWidth: 0 }}>
                  <span style={{ fontSize: '12px', fontWeight: branch.current ? 700 : 400 }}>{branch.name}</span>
                  {branch.current ? (
                    <span className="ms-pixel-badge">{vcText(locale, '当前', 'current')}</span>
                  ) : null}
                  {branch.ahead > 0 ? <span className="ms-pixel-badge">↑{branch.ahead}</span> : null}
                  {branch.behind > 0 ? <span className="ms-pixel-badge">↓{branch.behind}</span> : null}
                </div>
                {!branch.current ? (
                  <div style={{ display: 'flex', gap: '4px' }}>
                    <button
                      type="button"
                      className="ms-btn"
                      data-testid={`vc-branch-switch-${branch.name}`}
                      disabled={busy}
                      onClick={() => onBranchOp({ op: 'switch', name: branch.name })}
                    >
                      {vcText(locale, '切换', 'Switch')}
                    </button>
                    <button
                      type="button"
                      className="ms-btn"
                      data-testid={`vc-branch-delete-${branch.name}`}
                      disabled={busy}
                      onClick={() => onBranchOp({ op: 'delete', name: branch.name })}
                    >
                      {vcText(locale, '删除', 'Delete')}
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 标签管理 */}
      <section
        className="ms-pixel-card"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          padding: '8px',
          border: '1px solid var(--ms-border, #334155)',
          borderRadius: '6px',
        }}
      >
        <strong style={{ fontSize: '12px' }}>
          {vcText(locale, '标签', 'Tags')} ({branchesData.tags.length})
        </strong>
        <form onSubmit={handleCreateTag} style={{ display: 'flex', gap: '6px' }}>
          <input
            type="text"
            className="ms-vc-input"
            value={newTagName}
            disabled={busy}
            placeholder={vcText(locale, '新标签名，如 v0.1.0', 'New tag name')}
            onChange={(e) => setNewTagName(e.target.value)}
            style={{ flex: '1 1 auto', fontSize: '12px' }}
          />
          <button type="submit" className="ms-btn" disabled={busy}>
            {vcText(locale, '新建标签', 'Tag HEAD')}
          </button>
        </form>
        {branchesData.tags.length > 0 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {branchesData.tags.slice(0, 20).map((tag) => (
              <span key={tag.name} className="ms-pixel-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                {tag.name}
                <button
                  type="button"
                  className="ms-btn"
                  disabled={busy}
                  onClick={() => onBranchOp({ op: 'tag-delete', name: tag.name })}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}
      </section>

      {/* 远端管理 */}
      <section
        className="ms-pixel-card"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          padding: '8px',
          border: '1px solid var(--ms-border, #334155)',
          borderRadius: '6px',
        }}
      >
        <strong style={{ fontSize: '12px' }}>
          {vcText(locale, '远端仓库', 'Remotes')} ({remotes.length})
        </strong>
        {remotesError ? (
          <div className="ms-error-card" style={{ fontSize: '12px', padding: '6px' }}>
            {remotesError}
          </div>
        ) : remotesLoading && remotes.length === 0 ? (
          <div className="ms-loading" style={{ fontSize: '12px' }}>
            {vcText(locale, '读取远端中…', 'Loading remotes...')}
          </div>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {remotes.map((remote) => (
              <li
                key={remote.name}
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}
              >
                <div style={{ minWidth: 0, fontSize: '12px', overflowWrap: 'anywhere' }}>
                  <button
                    type="button"
                    className="ms-btn"
                    onClick={() => setSelectedRemote(remote.name)}
                    style={{ marginRight: '6px' }}
                  >
                    {remote.name}
                  </button>
                  <span className="ms-muted-text">{remote.fetchUrl}</span>
                </div>
                <button
                  type="button"
                  className="ms-btn"
                  disabled={busy}
                  onClick={() => onRemoteOp({ action: 'remove', name: remote.name })}
                >
                  {vcText(locale, '移除', 'Remove')}
                </button>
              </li>
            ))}
          </ul>
        )}

        <form onSubmit={handleAddRemote} style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <input
            type="text"
            className="ms-vc-input"
            value={newRemoteName}
            disabled={busy}
            placeholder="origin"
            onChange={(e) => setNewRemoteName(e.target.value)}
            style={{ flex: '0 1 90px', fontSize: '12px' }}
          />
          <input
            type="text"
            className="ms-vc-input"
            value={newRemoteUrl}
            disabled={busy}
            placeholder="https://github.com/org/repo.git"
            onChange={(e) => setNewRemoteUrl(e.target.value)}
            style={{ flex: '1 1 160px', fontSize: '12px' }}
          />
          <button type="submit" className="ms-btn" disabled={busy}>
            {vcText(locale, '添加远端', 'Add Remote')}
          </button>
        </form>
      </section>
    </div>
  )
}
