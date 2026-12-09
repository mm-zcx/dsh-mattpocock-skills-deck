/**
 * src/web/features/checks/index.tsx —— 原生环境检查与后端选择页签入口（#04 占位插槽，由波次三 #06 正式交付）
 */

import type { FeatureTabProps } from '../../shell/feature-props.js'
import { useClientStore } from '../../state/store.js'

export function ChecksFeature({ store, activeCwd, tr, locale, sync }: FeatureTabProps) {
  const bucket = useClientStore(store, (s) => store.getWorkspaceBucket(activeCwd))
  const checks = bucket?.checks

  return (
    <section className="ms-feature-placeholder" data-feature-tab="checks">
      <div className="ms-pixel-card">
        <div className="ms-pixel-card-hd">
          <span className="ms-pixel-badge is-ready">{tr('panel.tabChecks')}</span>
          <span className="ms-pixel-num">
            {checks ? `${checks.passed}/${checks.total}` : '--'}
          </span>
        </div>
        <p className="ms-muted-text">
          {locale === 'zh'
            ? `当前后端：${bucket?.backendId || tr('panel.noRepo')}。多后端探测、切换与环境检查链视图将挂载到此懒加载分包。`
            : `Backend: ${bucket?.backendId || tr('panel.noRepo')}. Tracker detection and check chain mount into this lazy chunk.`}
        </p>
        <div className="ms-action-row">
          <button type="button" className="ms-btn" onClick={() => void sync.refreshCurrent(true)}>
            {tr('env.recheck')}
          </button>
        </div>
      </div>
    </section>
  )
}

export default ChecksFeature
