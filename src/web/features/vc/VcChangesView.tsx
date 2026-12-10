/**
 * 「改动与提交」子视图。
 * 展示已暂存 / 未暂存 / 未跟踪文件列表、按需加载文件差异预览，并提供预检签票式提交表单。
 */

import { useEffect, useState, type FormEvent } from 'react'

import { vcText } from './vc-helpers.js'
import type { LocaleCode, VcCommitFormInfo, VcDiffState, VcFileEntry } from './vc-types.js'

export interface VcChangesViewProps {
  readonly locale: LocaleCode
  readonly staged: readonly VcFileEntry[]
  readonly unstaged: readonly VcFileEntry[]
  readonly untracked: readonly VcFileEntry[]
  readonly diff: VcDiffState | null
  readonly commitForm: VcCommitFormInfo
  readonly busy: boolean
  readonly onSelectDiff: (file: VcFileEntry, section: 'staged' | 'unstaged' | 'untracked') => void
  readonly onStageFile: (path: string) => void
  readonly onStageAll: () => void
  readonly onUnstageFile: (path: string) => void
  readonly onUnstageAll: () => void
  readonly onSubmitCommit: (opts: {
    readonly message: string
    readonly amend: boolean
    readonly all: boolean
    readonly signoff: boolean
    readonly skipHooks: boolean
  }) => Promise<boolean>
}

interface FileGroupProps {
  readonly testId: string
  readonly title: string
  readonly section: 'staged' | 'unstaged' | 'untracked'
  readonly files: readonly VcFileEntry[]
  readonly activeDiff: VcDiffState | null
  readonly busy: boolean
  readonly actionLabel: string
  readonly headerActionLabel?: string
  readonly headerActionTestId?: string
  readonly onHeaderAction?: () => void
  readonly onFileAction: (path: string) => void
  readonly onSelectDiff: (file: VcFileEntry, section: 'staged' | 'unstaged' | 'untracked') => void
}

function VcFileGroup(props: FileGroupProps) {
  const {
    testId,
    title,
    section,
    files,
    activeDiff,
    busy,
    actionLabel,
    headerActionLabel,
    headerActionTestId,
    onHeaderAction,
    onFileAction,
    onSelectDiff,
  } = props

  return (
    <div
      className="ms-vc-file-group ms-pixel-card"
      data-testid={testId}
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
        <strong style={{ fontSize: '12px' }}>
          {title} ({files.length})
        </strong>
        {headerActionLabel && onHeaderAction && files.length > 0 ? (
          <button
            type="button"
            className="ms-btn"
            data-testid={headerActionTestId}
            disabled={busy}
            onClick={onHeaderAction}
          >
            {headerActionLabel}
          </button>
        ) : null}
      </div>

      {files.length === 0 ? (
        <div className="ms-muted-text" style={{ fontSize: '12px' }}>
          —
        </div>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
          {files.map((file) => {
            const selected = activeDiff?.path === file.path && activeDiff.section === section
            return (
              <li
                key={`${section}:${file.path}`}
                className="ms-vc-file-row"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '6px',
                  padding: '4px 6px',
                  borderRadius: '4px',
                  background: selected ? 'var(--ms-surface-2, rgba(59, 130, 246, 0.16))' : 'transparent',
                }}
              >
                <button
                  type="button"
                  className="ms-btn ms-vc-file-select-btn"
                  data-testid={`vc-diff-btn-${section}-${file.path}`}
                  onClick={() => onSelectDiff(file, section)}
                  style={{
                    flex: '1 1 auto',
                    textAlign: 'left',
                    overflowWrap: 'anywhere',
                    fontSize: '12px',
                  }}
                >
                  {file.status ? `[${file.status}] ` : ''}
                  {file.path}
                </button>
                <button
                  type="button"
                  className="ms-btn"
                  data-testid={
                    section === 'staged'
                      ? `vc-unstage-btn-${file.path}`
                      : `vc-stage-btn-${file.path}`
                  }
                  disabled={busy}
                  onClick={() => onFileAction(file.path)}
                >
                  {actionLabel}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export function VcChangesView(props: VcChangesViewProps) {
  const {
    locale,
    staged,
    unstaged,
    untracked,
    diff,
    commitForm,
    busy,
    onSelectDiff,
    onStageFile,
    onStageAll,
    onUnstageFile,
    onUnstageAll,
    onSubmitCommit,
  } = props

  const [message, setMessage] = useState<string>('')
  const [amend, setAmend] = useState<boolean>(false)
  const [all, setAll] = useState<boolean>(false)
  const [signoff, setSignoff] = useState<boolean>(false)
  const [skipHooks, setSkipHooks] = useState<boolean>(false)

  useEffect(() => {
    if (commitForm.template && !message) {
      setMessage(commitForm.template)
    }
  }, [commitForm.template, message])

  const handleToggleAmend = (checked: boolean) => {
    setAmend(checked)
    if (checked && !message.trim() && (commitForm.amendMessage || commitForm.amendSubject)) {
      setMessage(commitForm.amendMessage || commitForm.amendSubject)
    }
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const ok = await onSubmitCommit({ message, amend, all, signoff, skipHooks })
    if (ok) {
      setMessage('')
      setAmend(false)
      setAll(false)
    }
  }

  return (
    <div
      className="ms-vc-changes-view"
      data-testid="vc-view-changes"
      style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
    >
      <VcFileGroup
        testId="vc-staged-section"
        title={vcText(locale, '已暂存改动', 'Staged Changes')}
        section="staged"
        files={staged}
        activeDiff={diff}
        busy={busy}
        actionLabel={vcText(locale, '取消暂存', 'Unstage')}
        headerActionLabel={vcText(locale, '全部取消暂存', 'Unstage All')}
        headerActionTestId="vc-unstage-all-btn"
        onHeaderAction={onUnstageAll}
        onFileAction={onUnstageFile}
        onSelectDiff={onSelectDiff}
      />

      <VcFileGroup
        testId="vc-unstaged-section"
        title={vcText(locale, '未暂存改动', 'Unstaged Changes')}
        section="unstaged"
        files={unstaged}
        activeDiff={diff}
        busy={busy}
        actionLabel={vcText(locale, '暂存', 'Stage')}
        headerActionLabel={vcText(locale, '全部暂存', 'Stage All')}
        headerActionTestId="vc-stage-all-btn"
        onHeaderAction={onStageAll}
        onFileAction={onStageFile}
        onSelectDiff={onSelectDiff}
      />

      <VcFileGroup
        testId="vc-untracked-section"
        title={vcText(locale, '未跟踪文件', 'Untracked Files')}
        section="untracked"
        files={untracked}
        activeDiff={diff}
        busy={busy}
        actionLabel={vcText(locale, '暂存', 'Stage')}
        headerActionLabel={untracked.length > 0 && unstaged.length === 0 ? vcText(locale, '全部暂存', 'Stage All') : undefined}
        headerActionTestId={untracked.length > 0 && unstaged.length === 0 ? 'vc-stage-all-btn' : undefined}
        onHeaderAction={untracked.length > 0 && unstaged.length === 0 ? onStageAll : undefined}
        onFileAction={onStageFile}
        onSelectDiff={onSelectDiff}
      />

      {diff ? (
        <section
          className="ms-vc-diff-panel ms-pixel-card"
          data-testid="vc-diff-panel"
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
            <strong style={{ fontSize: '12px', overflowWrap: 'anywhere' }}>
              {vcText(locale, '差异预览：', 'Diff: ')}
              {diff.path}
            </strong>
            <span className="ms-pixel-badge">{diff.section}</span>
          </div>
          {diff.loading ? (
            <div className="ms-loading" style={{ fontSize: '12px' }}>
              {vcText(locale, '正在加载差异…', 'Loading diff...')}
            </div>
          ) : diff.error ? (
            <div className="ms-error-card" style={{ fontSize: '12px', padding: '6px' }}>
              {diff.error}
            </div>
          ) : diff.lines.length === 0 ? (
            <div className="ms-muted-text" data-testid="vc-diff-empty-reason" style={{ fontSize: '12px' }}>
              {diff.reason === 'untracked-no-diff'
                ? vcText(locale, '尚未跟踪的新文件，暂无与 HEAD 的基线差异 (untracked-no-diff)', 'Untracked file has no HEAD diff baseline (untracked-no-diff)')
                : diff.reason || vcText(locale, '暂无文本差异内容', 'No textual diff lines')}
            </div>
          ) : (
            <pre
              className="ms-vc-diff-code"
              data-testid="vc-diff-content"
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
              {diff.lines.map((line) => line.text).join('\n')}
            </pre>
          )}
          {diff.truncated ? (
            <div className="ms-muted-text" style={{ fontSize: '11px' }}>
              {vcText(locale, '差异过长，已截断展示前部分行。', 'Diff truncated for readability.')}
            </div>
          ) : null}
        </section>
      ) : null}

      <form
        className="ms-vc-commit-form ms-pixel-card"
        data-testid="vc-commit-form"
        onSubmit={handleSubmit}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          padding: '8px',
          border: '1px solid var(--ms-border, #334155)',
          borderRadius: '6px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <strong style={{ fontSize: '12px' }}>{vcText(locale, '提交改动', 'Commit Changes')}</strong>
          {commitForm.authorName || commitForm.authorEmail ? (
            <span className="ms-muted-text" style={{ fontSize: '11px' }} data-testid="vc-commit-author">
              {commitForm.authorName}
              {commitForm.authorEmail ? ` <${commitForm.authorEmail}>` : ''}
            </span>
          ) : null}
        </div>

        <textarea
          rows={3}
          className="ms-vc-textarea"
          data-testid="vc-commit-message-input"
          disabled={busy}
          value={message}
          placeholder={vcText(locale, '输入提交说明（首行建议简明扼要）…', 'Enter commit message...')}
          onChange={(e) => setMessage(e.target.value)}
          style={{ width: '100%', boxSizing: 'border-box', fontSize: '12px' }}
        />

        <div className="ms-chip-row" style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '12px' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <input
              type="checkbox"
              data-testid="vc-commit-amend-checkbox"
              disabled={busy || !commitForm.amendAvailable}
              checked={amend}
              onChange={(e) => handleToggleAmend(e.target.checked)}
            />
            <span>{vcText(locale, '修改上次提交 (Amend)', 'Amend')}</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <input
              type="checkbox"
              disabled={busy}
              checked={all}
              onChange={(e) => setAll(e.target.checked)}
            />
            <span>{vcText(locale, '包含已跟踪改动 (-a)', 'All tracked (-a)')}</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <input
              type="checkbox"
              disabled={busy}
              checked={signoff}
              onChange={(e) => setSignoff(e.target.checked)}
            />
            <span>Sign-off (-s)</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <input
              type="checkbox"
              disabled={busy}
              checked={skipHooks}
              onChange={(e) => setSkipHooks(e.target.checked)}
            />
            <span>Skip hooks</span>
          </label>
        </div>

        <div className="ms-action-row" style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button
            type="submit"
            className="ms-btn ms-vc-btn-primary"
            data-testid="vc-commit-submit-btn"
            disabled={busy}
          >
            {busy
              ? vcText(locale, '预检并提交…', 'Checking & committing...')
              : vcText(locale, '预检并提交', 'Commit')}
          </button>
        </div>
      </form>
    </div>
  )
}
