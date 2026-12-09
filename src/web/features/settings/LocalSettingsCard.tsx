/**
 * src/web/features/settings/LocalSettingsCard.tsx —— 整机本机设置（settings.yaml）只读概览与调试摘要卡片
 */

import * as React from 'react'

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { extractTemplatesMap } from './settings-utils.js'

export interface LocalSettingsCardProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly settings: Record<string, unknown> | null
  readonly loading: boolean
  readonly error: string | null
  readonly onRefresh: () => Promise<void>
}

const PRE_STYLE: React.CSSProperties = {
  margin: '6px 0 0',
  padding: 8,
  borderRadius: 6,
  border: '1px solid var(--ms-border)',
  background: 'var(--ms-bg)',
  color: 'var(--ms-code-fg)',
  fontFamily: 'var(--ms-font-mono)',
  fontSize: 11,
  lineHeight: 1.45,
  maxHeight: 200,
  overflow: 'auto',
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-all',
}

export function LocalSettingsCard({
  locale,
  tr,
  settings,
  loading,
  error,
  onRefresh,
}: LocalSettingsCardProps) {
  const isZh = locale === 'zh'
  const [showRaw, setShowRaw] = React.useState(false)

  const version = settings && typeof settings.version === 'number' ? settings.version : 1
  const debugObj = settings && settings.debug && typeof settings.debug === 'object'
    ? (settings.debug as Record<string, unknown>)
    : {}
  const debugEnabled = debugObj.enabled === true
  const sampleRate = typeof debugObj.sampleRate === 'number' ? debugObj.sampleRate : 1
  const workspacesObj = settings && settings.workspaces && typeof settings.workspaces === 'object'
    ? (settings.workspaces as Record<string, Record<string, unknown>>)
    : {}
  const wsEntries = Object.entries(workspacesObj)
  const templateCount = Object.keys(extractTemplatesMap(settings)).length

  return (
    <section
      className="ms-pixel-card"
      aria-label={isZh ? '整机本机设置' : 'Local Machine Settings'}
      data-testid="local-settings-card"
    >
      <div className="ms-pixel-card-hd">
        <span className="ms-pixel-badge is-ready">
          {isZh ? '整机本机设置' : 'Local Settings'}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="ms-pixel-num">v{version}</span>
          <button
            type="button"
            className="ms-btn"
            data-testid="settings-refresh-btn"
            disabled={loading}
            onClick={() => void onRefresh()}
          >
            {loading ? tr('cfg.wsLoading') : tr('cfg.wsRefresh')}
          </button>
        </div>
      </div>

      {error && (
        <div className="ms-muted-text" role="alert" style={{ color: 'var(--ms-danger)' }}>
          {error}
        </div>
      )}

      <div className="ms-chip-row" data-testid="local-settings-summary">
        <span className={`ms-pixel-chip ${debugEnabled ? 'is-ready' : ''}`}>
          {isZh ? '调试开关' : 'Debug'}: {debugEnabled ? 'ON' : 'OFF'}
        </span>
        <span className="ms-pixel-chip">
          {isZh ? '采样率' : 'Sample'}: {sampleRate}
        </span>
        <span className="ms-pixel-chip">
          {isZh ? '工作区记录' : 'Workspaces'}: {wsEntries.length}
        </span>
        <span className="ms-pixel-chip is-triage">
          {isZh ? '模板覆盖' : 'Overrides'}: {templateCount}
        </span>
      </div>

      {wsEntries.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
          {wsEntries.slice(0, 4).map(([wsPath, wsCfg]) => (
            <div
              key={wsPath}
              style={{
                fontSize: 11,
                padding: '4px 6px',
                borderRadius: 4,
                border: '1px solid var(--ms-border)',
                background: 'var(--ms-bg)',
                wordBreak: 'break-all',
              }}
            >
              <div style={{ fontFamily: 'var(--ms-font-mono)', color: 'var(--ms-fg)' }}>{wsPath}</div>
              <div style={{ color: 'var(--ms-muted-fg)' }}>
                bar={String(wsCfg?.statusBar ?? 'hide')} · tools={String(wsCfg?.deckTools ?? 'on')} · suggest={String(wsCfg?.suggest ?? 'on')}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="ms-action-row">
        <button
          type="button"
          className="ms-btn"
          data-testid="toggle-raw-settings-btn"
          aria-expanded={showRaw}
          onClick={() => setShowRaw((prev) => !prev)}
        >
          {showRaw
            ? (isZh ? '收起原始设置 JSON' : 'Hide Raw JSON')
            : (isZh ? '查看原始设置 JSON' : 'Inspect Raw JSON')}
        </button>
      </div>

      {showRaw && (
        <pre style={PRE_STYLE} data-testid="local-settings-raw-json">
          {JSON.stringify(settings ?? {}, null, 2)}
        </pre>
      )}
    </section>
  )
}
