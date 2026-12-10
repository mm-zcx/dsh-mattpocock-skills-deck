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
        <strong>{counts.ready}</strong>
      </button>
      <button type="button" className="ms-capsule-chip is-bug" onClick={() => onNavigate('board', 'bug')}>
        <span>{tr(locale, 'nav.bug')}</span>
        <strong>{counts.bugs}</strong>
      </button>
      <button type="button" className="ms-capsule-chip is-triage" onClick={() => onNavigate('board', 'triage')}>
        <span>{tr(locale, 'nav.triage')}</span>
        <strong>{counts.diagnostics}</strong>
      </button>
      <button type="button" className="ms-capsule-chip is-env" onClick={() => onNavigate('checks')}>
        <span>{tr(locale, 'nav.env')}</span>
        <strong>{counts.checksTotal > 0 ? `${counts.checksPassed}/${counts.checksTotal}` : '--'}</strong>
      </button>
      <button type="button" className="ms-capsule-chip ms-capsule-refresh" onClick={onRefresh}>
        {tr(locale, 'nav.refresh')}
      </button>
    </div>
  )
}
