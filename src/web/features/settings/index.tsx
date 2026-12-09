/**
 * src/web/features/settings/index.tsx —— 原生设置、动作模板、共享持久化偏好与诊断日志页签
 *
 * 严格边界：
 *   - 仅经 Sidecar `/api/v1/prefs.*`、`/api/v1/settings.*`、`/api/v1/logs.*` 读写状态；
 *   - 零 `window.localStorage`、零 `<a download>`、零 Node 内置模块与后端直接引用。
 */

import * as React from 'react'

import type { FeatureTabProps } from '../../shell/feature-props.js'
import { useClientStore } from '../../state/store.js'
import { LocalSettingsCard } from './LocalSettingsCard.js'
import { LogsSection } from './LogsSection.js'
import { PrefsSection } from './PrefsSection.js'
import { TemplatesSection } from './TemplatesSection.js'
import { useSettingsController } from './useSettingsController.js'

type SettingsSectionFilter = 'all' | 'prefs' | 'templates' | 'logs'

export function SettingsFeature(props: FeatureTabProps) {
  const { store, locale, tr } = props
  const isZh = locale === 'zh'
  const prefs = useClientStore(store, (s) => s.view.prefs)
  const [section, setSection] = React.useState<SettingsSectionFilter>('all')

  const ctrl = useSettingsController(props)

  const filterTabs: ReadonlyArray<{ readonly id: SettingsSectionFilter; readonly label: string }> = [
    { id: 'all', label: isZh ? '全部' : 'All' },
    { id: 'prefs', label: isZh ? '共享偏好' : 'Prefs' },
    { id: 'templates', label: isZh ? '本机与模板' : 'Templates' },
    { id: 'logs', label: isZh ? '诊断日志' : 'Logs' },
  ]

  return (
    <section
      className="ms-settings-root"
      data-feature-tab="settings"
      aria-label={tr('cfg.status')}
      style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
    >
      <div
        className="ms-action-row"
        role="group"
        aria-label={isZh ? '设置分区筛选' : 'Settings section filter'}
        style={{ marginTop: 0 }}
      >
        {filterTabs.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`ms-btn ${section === item.id ? 'is-active' : ''}`}
            data-testid={`settings-section-${item.id}`}
            aria-pressed={section === item.id}
            onClick={() => setSection(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {(section === 'all' || section === 'prefs') && (
        <PrefsSection
          locale={locale}
          prefs={prefs}
          busyKey={ctrl.busyPrefKey}
          refreshing={ctrl.refreshingPrefs}
          onUpdatePref={ctrl.handleUpdatePref}
          onRefreshPrefs={ctrl.handleRefreshPrefs}
        />
      )}

      {(section === 'all' || section === 'templates') && (
        <>
          <LocalSettingsCard
            locale={locale}
            tr={tr}
            settings={ctrl.settings}
            loading={ctrl.settingsLoading}
            error={ctrl.settingsError}
            onRefresh={ctrl.loadSettings}
          />
          <TemplatesSection
            locale={locale}
            settings={ctrl.settings}
            savingId={ctrl.savingTplId}
            onSaveTemplate={ctrl.handleSaveTemplate}
            onResetTemplate={ctrl.handleResetTemplate}
          />
        </>
      )}

      {(section === 'all' || section === 'logs') && (
        <LogsSection
          locale={locale}
          tr={tr}
          status={ctrl.logsStatus}
          loading={ctrl.logsLoading}
          error={ctrl.logsError}
          exportResult={ctrl.exportResult}
          copyFallbackVisible={ctrl.copyFallbackVisible}
          busyAction={ctrl.logsBusyAction}
          onRefreshStatus={ctrl.loadLogsStatus}
          onToggleSwitch={ctrl.handleToggleLogsSwitch}
          onExportLogs={ctrl.handleExportLogs}
          onOpenDir={ctrl.handleOpenLogsDir}
          onClearLogs={ctrl.handleClearLogs}
          onCopyExportPath={ctrl.handleCopyExportPath}
        />
      )}
    </section>
  )
}

export default SettingsFeature
