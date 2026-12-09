/**
 * src/web/features/settings/index.tsx —— 原生设置、共享偏好与诊断日志页签入口（#04 占位插槽，由波次三 #07 正式交付）
 */

import type { FeatureTabProps } from '../../shell/feature-props.js'
import { useClientStore } from '../../state/store.js'

export function SettingsFeature({ store, tr, locale }: FeatureTabProps) {
  const prefs = useClientStore(store, (s) => s.view.prefs)

  return (
    <section className="ms-feature-placeholder" data-feature-tab="settings">
      <div className="ms-pixel-card">
        <div className="ms-pixel-card-hd">
          <span className="ms-pixel-badge is-spec">{tr('cfg.status')}</span>
          <span className="ms-pixel-num">{prefs.locale.toUpperCase()}</span>
        </div>
        <p className="ms-muted-text">
          {locale === 'zh'
            ? '共享偏好与诊断日志控制面已接通 Sidecar /api/v1/prefs.* 与 /api/v1/logs.* 契约，完整设置页面将挂载到此懒加载分包。'
            : 'Shared preferences and diagnostic log controls mount into this lazy chunk via Sidecar /api/v1/*.'}
        </p>
      </div>
    </section>
  )
}

export default SettingsFeature
