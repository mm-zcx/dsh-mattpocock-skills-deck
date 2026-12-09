/**
 * src/web/shell/shell-parts.tsx —— 应用壳拆分子组件（错误边界、侧栏胶囊状态条与阶段四过渡视图）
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

export function defaultOpenLegacy(url: string, target: 'self' | 'blank'): void {
  if (typeof window === 'undefined') return
  if (target === 'blank') {
    window.open(url, '_blank', 'noopener,noreferrer')
    return
  }
  if (window.location && typeof window.location.assign === 'function') {
    window.location.assign(url)
  }
}

export interface TransitionPanelProps {
  readonly tab: 'vc'
  readonly locale: LocaleCode
  readonly onOpenLegacy: (target: 'self' | 'blank') => void
}

export function TransitionPanel({ tab, locale, onOpenLegacy }: TransitionPanelProps) {
  const meta = {
    title: tr(locale, 'panel.tabVersionControl'),
    stageNote: locale === 'zh' ? '阶段四过渡视图 · 计划于阶段四原生迁入' : 'Stage 4 Transition · Native rewrite in Stage 4',
    detail: locale === 'zh'
      ? 'Git 版本管理与工作树操作按蓝图将在阶段四独立迁入；当前可通过经典完整版完整操作。'
      : 'Git version control migrates independently in Stage 4. Open Classic Edition to continue using full VC tools.',
  }

  return (
    <section className="ms-transition-card" data-transition-tab={tab}>
      <div className="ms-pixel-card-hd">
        <span className="ms-pixel-badge is-map">{meta.title}</span>
        <span className="ms-pixel-num">{meta.stageNote}</span>
      </div>
      <p className="ms-muted-text">{meta.detail}</p>
      <div className="ms-action-row">
        <button type="button" className="ms-btn is-active" data-testid="legacy-self-btn" onClick={() => onOpenLegacy('self')}>
          {locale === 'zh' ? '在当前页切往经典完整版 (/legacy)' : 'Open Classic Edition here (/legacy)'}
        </button>
        <button type="button" className="ms-btn" data-testid="legacy-blank-btn" onClick={() => onOpenLegacy('blank')}>
          {locale === 'zh' ? '在新窗口打开经典版' : 'Open Classic in new window'}
        </button>
      </div>
    </section>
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
