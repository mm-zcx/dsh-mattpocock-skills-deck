/**
 * src/web/features/settings/PrefsSection.tsx —— 双语切换与共享持久化偏好分区
 *
 * 所有偏好全部经 Sidecar `/api/v1/prefs.set` 读写 `${PLUGIN_DATA}/ui-prefs.json`，
 * 与对话内联快捷状态条（src/web/inline/status-bar）共享同一份持久化文件，严禁使用 localStorage。
 */

import type * as React from 'react'

import {
  PREF_KEY_AUTO_INLINE_BAR,
  PREF_KEY_LOCALE,
  PREF_KEY_PANE_BAR_POS,
  PREF_KEY_SEND_MODE,
  serializeAutoInlineBar,
  type LocaleCode,
  type PaneBarPos,
  type SendMode,
  type SharedPrefsSnapshot,
} from '../../inline/shared-prefs.js'

export interface PrefsSectionProps {
  readonly locale: LocaleCode
  readonly prefs: SharedPrefsSnapshot
  readonly busyKey: string | null
  readonly refreshing: boolean
  readonly onUpdatePref: (key: string, value: string) => Promise<void>
  readonly onRefreshPrefs: () => Promise<void>
}

const ROW_STYLE: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: 5,
  paddingTop: 6,
  borderTop: '1px solid var(--ms-border)',
}

const ROW_HEAD_STYLE: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: 6,
  flexWrap: 'wrap',
}

const LABEL_STYLE: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: 'var(--ms-fg)',
}

const HINT_STYLE: React.CSSProperties = {
  fontSize: 11,
  color: 'var(--ms-muted-fg)',
}

export function PrefsSection({
  locale,
  prefs,
  busyKey,
  refreshing,
  onUpdatePref,
  onRefreshPrefs,
}: PrefsSectionProps) {
  const isZh = locale === 'zh'

  const renderSegment = <T extends string>(
    groupLabel: string,
    prefKey: string,
    currentVal: T,
    options: ReadonlyArray<{ readonly value: T; readonly label: string; readonly testId: string }>,
  ) => (
    <div className="ms-action-row" role="group" aria-label={groupLabel} style={{ marginTop: 2 }}>
      {options.map((opt) => {
        const active = currentVal === opt.value
        return (
          <button
            key={opt.value}
            type="button"
            className={`ms-btn ${active ? 'is-active' : ''}`}
            data-testid={opt.testId}
            aria-pressed={active}
            disabled={busyKey === prefKey}
            onClick={() => void onUpdatePref(prefKey, opt.value)}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )

  return (
    <section
      className="ms-pixel-card"
      aria-label={isZh ? '共享持久化偏好' : 'Shared Persistent Preferences'}
      data-testid="prefs-section"
    >
      <div className="ms-pixel-card-hd">
        <span className="ms-pixel-badge is-spec">
          {isZh ? '共享偏好' : 'Shared Prefs'}
        </span>
        <button
          type="button"
          className="ms-btn"
          data-testid="prefs-refresh-btn"
          disabled={refreshing || busyKey !== null}
          onClick={() => void onRefreshPrefs()}
        >
          {refreshing ? (isZh ? '同步中…' : 'Syncing…') : (isZh ? '重新读取' : 'Reload')}
        </button>
      </div>

      <p className="ms-muted-text" style={{ margin: '2px 0' }}>
        {isZh
          ? '与中间快捷状态条共同持久化至 ui-prefs.json，即时同步到全局壳层与内联状态条。'
          : 'Persisted to ui-prefs.json and shared immediately between the side panel and inline status bar.'}
      </p>

      <div style={ROW_STYLE}>
        <div style={ROW_HEAD_STYLE}>
          <span style={LABEL_STYLE}>{isZh ? '界面与模板语言' : 'Interface & Prompt Language'}</span>
          <span style={HINT_STYLE}>{prefs.locale === 'zh' ? 'zh' : 'en'}</span>
        </div>
        {renderSegment<LocaleCode>(
          isZh ? '语言选择' : 'Language',
          PREF_KEY_LOCALE,
          prefs.locale,
          [
            { value: 'zh', label: '简体中文 (ZH)', testId: 'pref-locale-zh' },
            { value: 'en', label: 'English (EN)', testId: 'pref-locale-en' },
          ],
        )}
      </div>

      <div style={ROW_STYLE}>
        <div style={ROW_HEAD_STYLE}>
          <span style={LABEL_STYLE}>{isZh ? '指令发送模式' : 'Prompt Delivery Mode'}</span>
          <span style={HINT_STYLE}>
            {prefs.sendMode === 'send'
              ? (isZh ? '直接发送到对话' : 'Send directly')
              : (isZh ? '附为待编辑上下文' : 'Attach as context')}
          </span>
        </div>
        {renderSegment<SendMode>(
          isZh ? '指令发送模式' : 'Prompt Delivery Mode',
          PREF_KEY_SEND_MODE,
          prefs.sendMode,
          [
            { value: 'send', label: isZh ? '直发对话' : 'Send directly', testId: 'pref-send-mode-send' },
            { value: 'context', label: isZh ? '附为上下文' : 'Attach context', testId: 'pref-send-mode-context' },
          ],
        )}
      </div>

      <div style={ROW_STYLE}>
        <div style={ROW_HEAD_STYLE}>
          <span style={LABEL_STYLE}>{isZh ? '侧栏状态条位置' : 'Sidebar Status Bar Position'}</span>
          <span style={HINT_STYLE}>{prefs.paneBarPos}</span>
        </div>
        {renderSegment<PaneBarPos>(
          isZh ? '侧栏状态条位置' : 'Sidebar Status Bar Position',
          PREF_KEY_PANE_BAR_POS,
          prefs.paneBarPos,
          [
            { value: 'bottom', label: isZh ? '底部停靠' : 'Bottom', testId: 'pref-pane-pos-bottom' },
            { value: 'top', label: isZh ? '顶部停靠' : 'Top', testId: 'pref-pane-pos-top' },
            { value: 'hidden', label: isZh ? '隐藏' : 'Hidden', testId: 'pref-pane-pos-hidden' },
          ],
        )}
      </div>

      <div style={ROW_STYLE}>
        <div style={ROW_HEAD_STYLE}>
          <span style={LABEL_STYLE}>{isZh ? '对话流中间自动状态条' : 'Auto Inline Status Bar'}</span>
          <span style={HINT_STYLE}>
            {prefs.autoInlineBar ? (isZh ? '开启 (on)' : 'On') : (isZh ? '关闭 (off)' : 'Off')}
          </span>
        </div>
        {renderSegment<'on' | 'off'>(
          isZh ? '对话流中间自动状态条' : 'Auto Inline Status Bar',
          PREF_KEY_AUTO_INLINE_BAR,
          serializeAutoInlineBar(prefs.autoInlineBar),
          [
            { value: 'on', label: isZh ? '自动附带: 开' : 'Auto Bar: On', testId: 'pref-auto-inline-on' },
            { value: 'off', label: isZh ? '自动附带: 关' : 'Auto Bar: Off', testId: 'pref-auto-inline-off' },
          ],
        )}
      </div>
    </section>
  )
}
