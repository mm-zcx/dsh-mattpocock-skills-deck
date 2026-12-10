/**
 * 底部后台长任务进度条。
 * 展示克隆、Fetch/Pull/Push、Fsck 等长任务的实时轮询状态、日志行与一键取消控制。
 */

import { isTaskTerminal, vcText } from './vc-helpers.js'
import type { LocaleCode, VcTaskRecord } from './vc-types.js'

export interface VcTaskBarProps {
  readonly locale: LocaleCode
  readonly task: VcTaskRecord | null
  readonly pollingPaused: boolean
  readonly pollCount: number
  readonly onCancelTask: () => void
  readonly onDismissTask: () => void
}

export function VcTaskBar(props: VcTaskBarProps) {
  const { locale, task, pollingPaused, pollCount, onCancelTask, onDismissTask } = props
  if (!task) return null

  const terminal = isTaskTerminal(task.status)
  const tailLines = task.lines.slice(-4)

  return (
    <aside
      className="ms-vc-task-bar ms-pixel-card"
      data-testid="vc-task-bar"
      aria-label={vcText(locale, '后台任务进度', 'Background task progress')}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '8px 10px',
        border: '1px solid var(--ms-border, #334155)',
        borderRadius: '6px',
        background: 'var(--ms-surface-2, rgba(15, 23, 42, 0.72))',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '6px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <strong style={{ fontSize: '12px' }} data-testid="vc-task-title">
            {task.title || task.op}
          </strong>
          <span className="ms-pixel-badge" data-testid="vc-task-status">
            {task.status}
          </span>
          {!terminal && pollingPaused ? (
            <span className="ms-pixel-badge" data-testid="vc-task-paused-badge">
              {vcText(locale, '隐藏已暂停轮询', 'Paused (hidden)')}
            </span>
          ) : null}
          <span className="ms-muted-text" style={{ fontSize: '11px' }} data-testid="vc-task-poll-count">
            #{pollCount}
          </span>
        </div>

        <div className="ms-action-row" style={{ display: 'flex', gap: '6px' }}>
          {!terminal ? (
            <button
              type="button"
              className="ms-btn ms-vc-task-cancel-btn"
              data-testid="vc-task-cancel-btn"
              onClick={onCancelTask}
            >
              {vcText(locale, '取消任务', 'Cancel task')}
            </button>
          ) : (
            <button
              type="button"
              className="ms-btn"
              data-testid="vc-task-dismiss-btn"
              onClick={onDismissTask}
            >
              {vcText(locale, '收起', 'Dismiss')}
            </button>
          )}
        </div>
      </div>

      {typeof task.progressPercent === 'number' ? (
        <div
          className="ms-vc-progress-track"
          role="progressbar"
          aria-valuenow={task.progressPercent}
          aria-valuemin={0}
          aria-valuemax={100}
          style={{
            width: '100%',
            overflow: 'hidden',
            borderRadius: '4px',
            background: 'var(--ms-surface-1, rgba(148, 163, 184, 0.2))',
          }}
        >
          <div
            className="ms-vc-progress-fill"
            style={{
              width: `${task.progressPercent}%`,
              paddingBlock: '2px',
              background: 'var(--ms-accent, #3b82f6)',
            }}
          />
        </div>
      ) : null}

      <div className="ms-muted-text" style={{ fontSize: '12px', overflowWrap: 'anywhere' }} data-testid="vc-task-message">
        {task.message}
      </div>

      {tailLines.length > 0 ? (
        <pre
          className="ms-vc-task-lines"
          data-testid="vc-task-lines"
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
          {tailLines.join('\n')}
        </pre>
      ) : null}
    </aside>
  )
}
