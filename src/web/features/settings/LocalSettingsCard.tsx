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
      aria-label={tr('cfg.localTitle')}
      data-testid="local-settings-card"
    >
      <div className="ms-pixel-card-hd">
        <span className="ms-pixel-badge is-ready">{tr('cfg.localTitle')}</span>
        <div className="ms-settings-hd-trailing">
          <span className="ms-pixel-num">v{version}</span>
          <button
            type="button"
            className="ms-btn"
            data-testid="settings-refresh-btn"
            aria-busy={loading}
            disabled={loading}
            onClick={() => void onRefresh()}
          >
            {loading ? tr('cfg.wsLoading') : tr('cfg.wsRefresh')}
          </button>
        </div>
      </div>

      {error && (
        <div className="ms-muted-text ms-settings-error" role="alert">
          {error}
        </div>
      )}

      <div className="ms-chip-row ms-settings-chips" data-testid="local-settings-summary">
        <span className={`ms-pixel-chip ${debugEnabled ? 'is-ready' : ''}`}>
          {isZh ? '调试开关' : 'Debug'}: {debugEnabled ? (isZh ? '开' : 'On') : (isZh ? '关' : 'Off')}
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
        <div className="ms-local-ws-list">
          {wsEntries.slice(0, 4).map(([wsPath, wsCfg]) => {
            const statusBarVal = String(wsCfg?.statusBar ?? 'hide')
            const deckToolsVal = String(wsCfg?.deckTools ?? 'on')
            const suggestVal = String(wsCfg?.suggest ?? 'on')
            const labelBar = isZh
              ? (statusBarVal === 'show' ? '显示' : '隐藏')
              : statusBarVal
            const labelTools = isZh
              ? (deckToolsVal === 'on' ? '开' : '关')
              : deckToolsVal
            const labelSuggest = isZh
              ? (suggestVal === 'on' ? '开' : '关')
              : suggestVal
            return (
              <div key={wsPath} className="ms-local-ws-item">
                <div className="ms-local-ws-path">{wsPath}</div>
                <div className="ms-local-ws-meta">
                  {isZh
                    ? `状态条：${labelBar} · 工具：${labelTools} · 建议：${labelSuggest}`
                    : `Status bar: ${labelBar} · Tools: ${labelTools} · Suggest: ${labelSuggest}`}
                </div>
              </div>
            )
          })}
          {wsEntries.length > 4 && (
            <div className="ms-local-ws-overflow">
              {isZh
                ? `其余 ${wsEntries.length - 4} 个工作区记录可在下方原始设置中查看。`
                : `${wsEntries.length - 4} more workspace records available in raw settings below.`}
            </div>
          )}
        </div>
      )}

      <div className="ms-action-row">
        <button
          type="button"
          className="ms-btn is-ghost"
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
        <pre className="ms-settings-pre" data-testid="local-settings-raw-json">
          {JSON.stringify(settings ?? {}, null, 2)}
        </pre>
      )}
    </section>
  )
}
