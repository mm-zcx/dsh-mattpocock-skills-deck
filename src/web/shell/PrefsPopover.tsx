/**
 * src/web/shell/PrefsPopover.tsx —— 顶栏快捷偏好浮层组件
 *
 * 交互与无障碍约定：
 *   1. 触发按钮始终声明 `aria-expanded` 与 `aria-controls="ms-prefs-popover"`；
 *   2. 浮层常驻挂载并通过 `hidden` / `aria-hidden` 同步控制显隐，便于读屏器与测试稳定定位；
 *   3. 按下 `Escape` 关闭时通过 `onClose(true)` 把焦点交还触发按钮；点击外部空白关闭时不强抢新焦点；
 *   4. 每项偏好按钮前配备直白的设置名称，避免首次使用者只能靠缩写猜测功能含义。
 */

import * as React from 'react'

import type { LocaleCode, PaneBarPos, SendMode } from '../inline/shared-prefs.js'
import { tr } from './i18n.js'

export interface PrefsPopoverProps {
  readonly open: boolean
  readonly locale: LocaleCode
  readonly sendMode: SendMode
  readonly paneBarPos: PaneBarPos
  readonly autoInlineBar: boolean
  readonly anchorRef: React.RefObject<HTMLDivElement | null>
  readonly triggerRef: React.RefObject<HTMLButtonElement | null>
  readonly onToggle: () => void
  readonly onClose: (restoreFocus: boolean) => void
  readonly onToggleSendMode: () => void
  readonly onToggleLocale: () => void
  readonly onCyclePaneBarPos: () => void
  readonly onToggleAutoInlineBar: () => void
  readonly onOpenSettings: () => void
}

export function PrefsPopover({
  open,
  locale,
  sendMode,
  paneBarPos,
  autoInlineBar,
  anchorRef,
  triggerRef,
  onToggle,
  onClose,
  onToggleSendMode,
  onToggleLocale,
  onCyclePaneBarPos,
  onToggleAutoInlineBar,
  onOpenSettings,
}: PrefsPopoverProps) {
  const sendModeValue = sendMode === 'send'
    ? (locale === 'zh' ? '直发对话' : 'Send directly')
    : (locale === 'zh' ? '附上下文' : 'Attach context')

  const paneBarValue = paneBarPos === 'bottom'
    ? (locale === 'zh' ? '底部' : 'Bottom')
    : paneBarPos === 'top'
      ? (locale === 'zh' ? '顶部' : 'Top')
      : (locale === 'zh' ? '隐藏' : 'Hidden')

  const inlineBarValue = autoInlineBar
    ? (locale === 'zh' ? '开启' : 'On')
    : (locale === 'zh' ? '关闭' : 'Off')

  return (
    <div className="ms-prefs-anchor" ref={anchorRef}>
      <button
        ref={triggerRef}
        id="ms-prefs-popover-btn"
        type="button"
        className={`ms-btn is-icon ${open ? 'is-active' : ''}`}
        data-testid="prefs-popover-btn"
        aria-expanded={open}
        aria-controls="ms-prefs-popover"
        aria-haspopup="dialog"
        aria-label={tr(locale, 'shell.prefsOpen')}
        title={tr(locale, 'shell.prefsOpen')}
        onClick={onToggle}
      >
        <svg className="ms-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
          <line x1="2.5" y1="4.5" x2="13.5" y2="4.5" />
          <circle cx="5.5" cy="4.5" r="1.5" fill="currentColor" />
          <line x1="2.5" y1="8" x2="13.5" y2="8" />
          <circle cx="10.5" cy="8" r="1.5" fill="currentColor" />
          <line x1="2.5" y1="11.5" x2="13.5" y2="11.5" />
          <circle cx="6.5" cy="11.5" r="1.5" fill="currentColor" />
        </svg>
      </button>

      <div
        id="ms-prefs-popover"
        className="ms-prefs-popover"
        role="dialog"
        aria-labelledby="ms-prefs-popover-title"
        aria-label={tr(locale, 'shell.prefsTitle')}
        hidden={!open}
        aria-hidden={!open}
        data-testid="prefs-popover"
      >
        <div className="ms-prefs-popover-header">
          <span id="ms-prefs-popover-title" className="ms-prefs-popover-title">
            {tr(locale, 'shell.prefsTitle')}
          </span>
          <button
            type="button"
            className="ms-btn is-ghost is-icon ms-popover-close"
            aria-label={locale === 'zh' ? '关闭偏好面板' : 'Close preferences'}
            title={locale === 'zh' ? '关闭（Esc）' : 'Close (Esc)'}
            onClick={() => onClose(true)}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>

        <div className="ms-prefs-popover-list">
          <button
            type="button"
            className={`ms-btn ${sendMode === 'context' ? 'is-active' : ''}`}
            data-testid="send-mode-btn"
            onClick={onToggleSendMode}
          >
            <span className="ms-prefs-row-label">{locale === 'zh' ? '发送方式' : 'Delivery'}</span>
            <span className="ms-prefs-row-val">{sendModeValue}</span>
          </button>

          <button
            type="button"
            className="ms-btn"
            data-testid="locale-toggle-btn"
            onClick={onToggleLocale}
          >
            <span className="ms-prefs-row-label">{locale === 'zh' ? '界面语言' : 'Language'}</span>
            <span className="ms-prefs-row-val">{locale === 'zh' ? '中文' : 'English'}</span>
          </button>

          <button
            type="button"
            className={`ms-btn ${paneBarPos !== 'hidden' ? 'is-active' : ''}`}
            data-testid="pane-bar-pos-btn"
            onClick={onCyclePaneBarPos}
          >
            <span className="ms-prefs-row-label">{locale === 'zh' ? '状态条位置' : 'Status bar'}</span>
            <span className="ms-prefs-row-val">{paneBarValue}</span>
          </button>

          <button
            type="button"
            className={`ms-btn ${autoInlineBar ? 'is-active' : ''}`}
            data-testid="auto-inline-btn"
            onClick={onToggleAutoInlineBar}
          >
            <span className="ms-prefs-row-label">{locale === 'zh' ? '对话快捷条' : 'Inline bar'}</span>
            <span className="ms-prefs-row-val">{inlineBarValue}</span>
          </button>
        </div>

        <div className="ms-prefs-popover-divider" />
        <div className="ms-prefs-popover-footer">
          <button
            type="button"
            className="ms-btn is-ghost"
            data-testid="prefs-open-settings-btn"
            onClick={onOpenSettings}
          >
            {tr(locale, 'shell.prefsMoreSettings')}
          </button>
        </div>
      </div>
    </div>
  )
}
