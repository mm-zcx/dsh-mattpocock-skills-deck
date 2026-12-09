/**
 * src/web/features/board/index.tsx —— 原生任务板页签入口（#04 占位插槽，由波次三 #05 正式交付）
 */

import type { FeatureTabProps } from '../../shell/feature-props.js'
import { summarizeWorkspaceCounts, useClientStore } from '../../state/store.js'

export function BoardFeature({ store, activeCwd, tr, locale, navigateTab }: FeatureTabProps) {
  const bucket = useClientStore(store, (s) => store.getWorkspaceBucket(activeCwd))
  const counts = summarizeWorkspaceCounts(bucket)

  return (
    <section className="ms-feature-placeholder" data-feature-tab="board">
      <div className="ms-pixel-card">
        <div className="ms-pixel-card-hd">
          <span className="ms-pixel-badge is-spec">{tr('panel.tabList')}</span>
          <span className="ms-pixel-num">rev:{bucket?.rev ?? 0}</span>
        </div>
        <h3 className="ms-pixel-card-title">{activeCwd}</h3>
        <div className="ms-chip-row">
          <span className="ms-pixel-chip is-ready">
            {tr('nav.takeable')} {counts.ready}
          </span>
          <span className="ms-pixel-chip is-bug">
            {tr('nav.bug')} {counts.bugs}
          </span>
          <span className="ms-pixel-chip is-triage">
            {tr('nav.triage')} {counts.diagnostics}
          </span>
        </div>
        <p className="ms-muted-text">
          {locale === 'zh'
            ? '任务板核心视图底座已就绪，完整工单列表、详情评论与新建向导将在后续切片装配到此插槽。'
            : 'Board foundation is ready; full ticket list, detail comments and creation wizard mount into this slot.'}
        </p>
        <div className="ms-action-row">
          <button type="button" className="ms-btn" onClick={() => navigateTab('checks')}>
            {tr('panel.tabChecks')}
          </button>
          <button type="button" className="ms-btn" onClick={() => navigateTab('settings')}>
            {tr('cfg.status')}
          </button>
        </div>
      </div>
    </section>
  )
}

export default BoardFeature
