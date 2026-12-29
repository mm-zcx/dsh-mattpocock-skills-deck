/**
 * src/web/shell/shell-parts.tsx —— 应用壳拆分子组件（错误边界与侧栏胶囊状态条）
 */

import * as React from 'react'

import type { LocaleCode } from '../inline/shared-prefs.js'
import type { AppTabId, WorkspaceStatusCounts } from '../state/store.js'
import { tr } from './i18n.js'

interface ErrorBoundaryProps {
  readonly resetKey: string
  readonly title: string
  readonly retryLabel: string
  readonly children: React.ReactNode
}

interface ErrorBoundaryState {
  readonly error: Error | null
}

export class TabErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null })
    }
  }

  render(): React.ReactNode {
    if (this.state.error) {
      return (
        <div className="ms-error-card" role="alert">
          <strong>{this.props.title}</strong>
          <p className="ms-muted-text">{this.state.error.message}</p>
          <button type="button" className="ms-btn" onClick={() => this.setState({ error: null })}>
            {this.props.retryLabel}
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as {
    tagName?: unknown
    readOnly?: unknown
    disabled?: unknown
    isContentEditable?: unknown
    closest?: (selector: string) => Element | null
    getAttribute?: (name: string) => string | null
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return !el.disabled && !el.readOnly
  }
  if (el.isContentEditable) return true
  if (typeof el.closest === 'function') {
    if (el.closest('[contenteditable="true"]') || el.closest('[role="textbox"]')) return true
  }
  return el.getAttribute?.('contenteditable') === 'true'
}

/**
 * 统一判断按键事件是否处于输入法组词态，避免中文/日文选词按 Escape 误清空搜索或误关浮层。
 */
export function isImeComposingKeyEvent(event: {
  readonly isComposing?: boolean
  readonly keyCode?: number
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number }
}): boolean {
  const native = event.nativeEvent
  return Boolean(
    event.isComposing
    || event.keyCode === 229
    || native?.isComposing
    || native?.keyCode === 229,
  )
}

export interface StatusCapsuleProps {
  readonly counts: WorkspaceStatusCounts
  readonly locale: LocaleCode
  readonly onNavigate: (tab: AppTabId, quickFilter?: 'ready' | 'bug' | 'triage') => void
  readonly onRefresh: () => void
}

export function StatusCapsule({ counts, locale, onNavigate, onRefresh }: StatusCapsuleProps) {
  return (
    <div className="ms-capsule-row">
      <button type="button" className="ms-capsule-chip is-ready" onClick={() => onNavigate('board', 'ready')}>
        <span>{tr(locale, 'nav.takeable')}</span>
        <strong className="ms-pixel-num">{counts.ready}</strong>
      </button>
      <button type="button" className="ms-capsule-chip is-bug" onClick={() => onNavigate('board', 'bug')}>
        <span>{tr(locale, 'nav.bug')}</span>
        <strong className="ms-pixel-num">{counts.bugs}</strong>
      </button>
      <button type="button" className="ms-capsule-chip is-triage" onClick={() => onNavigate('board', 'triage')}>
        <span>{tr(locale, 'nav.triage')}</span>
        <strong className="ms-pixel-num">{counts.diagnostics}</strong>
      </button>
      <button type="button" className="ms-capsule-chip is-env" onClick={() => onNavigate('checks')}>
        <span>{tr(locale, 'nav.env')}</span>
        <strong className="ms-pixel-num">{counts.checksTotal > 0 ? `${counts.checksPassed}/${counts.checksTotal}` : '--'}</strong>
      </button>
      <button
        type="button"
        className="ms-capsule-chip ms-capsule-refresh"
        onClick={onRefresh}
        aria-label={tr(locale, 'nav.refresh')}
        title={tr(locale, 'nav.refreshTitle')}
      >
        <svg className="ms-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
          <path d="M13.2 8A5.2 5.2 0 1 1 11.7 4.3" />
          <polyline points="11.8,2.2 12.1,4.6 9.6,4.9" strokeLinejoin="round" />
        </svg>
        <span className="ms-capsule-refresh-label">{tr(locale, 'nav.refresh')}</span>
      </button>
    </div>
  )
}
