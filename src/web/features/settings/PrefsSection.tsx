/**
 * src/web/features/settings/PrefsSection.tsx —— 双语切换与共享持久化偏好分区
 *
 * 所有偏好全部经 Sidecar `/api/v1/prefs.set` 读写 `${PLUGIN_DATA}/ui-prefs.json`，
 * 与对话内联快捷状态条（src/web/inline/status-bar）共享同一份持久化文件，严禁使用 localStorage。
 */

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
import type { TranslateFn } from '../../shell/i18n.js'
import type { PrefsFeedbackState } from './useSettingsController.js'

export interface PrefsSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly prefs: SharedPrefsSnapshot
  readonly busyKey?: string | null
  readonly busyKeys?: ReadonlyArray<string>
  readonly refreshing: boolean
  readonly feedback?: PrefsFeedbackState | null
  readonly onUpdatePref: (key: string, value: string) => Promise<void>
  readonly onRefreshPrefs: () => Promise<void>
}

export function PrefsSection({
  locale,
  tr,
  prefs,
  busyKey = null,
  busyKeys = [],
  refreshing,
  feedback = null,
  onUpdatePref,
  onRefreshPrefs,
}: PrefsSectionProps) {
  const isZh = locale === 'zh'
  const isKeyBusy = (key: string) => busyKey === key || busyKeys.includes(key)
  const anyBusy = busyKey !== null || busyKeys.length > 0

  const renderSegment = <T extends string>(
    groupLabel: string,
    prefKey: string,
    currentVal: T,
    options: ReadonlyArray<{ readonly value: T; readonly label: string; readonly testId: string }>,
  ) => {
    const keyBusy = isKeyBusy(prefKey)
    return (
      <div
        className="ms-segmented-group ms-pref-segment"
        role="group"
        aria-label={groupLabel}
        aria-busy={keyBusy}
      >
        {options.map((opt) => {
          const active = currentVal === opt.value
          return (
            <button
              key={opt.value}
              type="button"
              className={`ms-seg-btn ${active ? 'is-active' : ''}`}
              data-testid={opt.testId}
              aria-pressed={active}
              disabled={keyBusy}
              onClick={() => void onUpdatePref(prefKey, opt.value)}
            >
              {opt.label}
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <section
      className="ms-pixel-card"
      aria-label={tr('cfg.prefsTitle')}
      data-testid="prefs-section"
    >
      <div className="ms-pixel-card-hd">
        <span className="ms-pixel-badge is-spec">{tr('cfg.tabPrefs')}</span>
        <button
          type="button"
          className="ms-btn"
          data-testid="prefs-refresh-btn"
          aria-busy={refreshing}
          disabled={refreshing || anyBusy}
          onClick={() => void onRefreshPrefs()}
        >
          {refreshing ? tr('cfg.prefsSyncing') : tr('cfg.prefsReload')}
        </button>
      </div>

      <p className="ms-muted-text ms-settings-desc">{tr('cfg.prefsDesc')}</p>

      <div
        className={feedback ? `ms-settings-feedback is-${feedback.tone}` : 'ms-sr-only'}
        role={feedback?.tone === 'danger' ? 'alert' : 'status'}
        aria-live={feedback?.tone === 'danger' ? 'assertive' : 'polite'}
        data-testid="prefs-feedback"
      >
        {feedback?.message ?? ''}
      </div>

      <div className="ms-pref-row">
        <div className="ms-pref-row-head">
          <span className="ms-pref-label">{isZh ? '界面与模板语言' : 'Interface & Prompt Language'}</span>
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

      <div className="ms-pref-row">
        <div className="ms-pref-row-head">
          <span className="ms-pref-label">{isZh ? '指令发送模式' : 'Prompt Delivery Mode'}</span>
          <span className="ms-pref-hint">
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

      <div className="ms-pref-row">
        <div className="ms-pref-row-head">
          <span className="ms-pref-label">{isZh ? '侧栏状态条位置' : 'Sidebar Status Bar Position'}</span>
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

      <div className="ms-pref-row">
        <div className="ms-pref-row-head">
          <span className="ms-pref-label">{isZh ? '对话自动推荐下一步' : 'Auto Next-Step Suggestions'}</span>
          <span className="ms-pref-hint">
            {prefs.autoInlineBar ? (isZh ? '开启' : 'On') : (isZh ? '关闭' : 'Off')}
          </span>
        </div>
        {renderSegment<'on' | 'off'>(
          isZh ? '对话自动推荐下一步' : 'Auto Next-Step Suggestions',
          PREF_KEY_AUTO_INLINE_BAR,
          serializeAutoInlineBar(prefs.autoInlineBar),
          [
            { value: 'on', label: isZh ? '自动推荐: 开' : 'Auto Suggest: On', testId: 'pref-auto-inline-on' },
            { value: 'off', label: isZh ? '自动推荐: 关' : 'Auto Suggest: Off', testId: 'pref-auto-inline-off' },
          ],
        )}
      </div>
    </section>
  )
}
