/**
 * src/web/features/skills/index.tsx —— 原生双语技能阅读页签入口
 *
 * 严格遵循单向依赖与零闭包隔离规范：
 *   - 技能清单与重要程度唯一消费 `src/shared/matt-skills.ts`，文案消费中央词表 `tr('skilldesc.' + name)`；
 *   - 列表态展示顶部通用建议 `/ask-matt` 药丸；打开详情后隐藏推荐条释放阅读器满高（DOM 常驻保活）；
 *   - 严禁 import `*.css`、`src/client/`、`src/server/`、`node:*` 或做 JS 几何量改循环。
 */

import * as React from 'react'

import type { FeatureTabProps } from '../../shell/feature-props.js'
import { SkillDetailReader } from './SkillDetailReader.js'
import { RECOMMENDED_SKILL_NAME } from './skills-model.js'
import { SkillsList } from './SkillsList.js'
import { useSkillsController } from './useSkillsController.js'

export function SkillsFeature({
  api,
  host,
  locale,
  tr,
  activeCwd,
  flashToast,
  deliverPrompt,
}: FeatureTabProps) {
  const ctrl = useSkillsController({
    api,
    locale,
    tr,
    activeCwd,
    flashToast,
    deliverPrompt,
  })

  const detailOpen = ctrl.activeLayer !== null

  const handleOpenExternalUrl = React.useCallback((url: string) => {
    host.openExternal(url)
  }, [host])

  return (
    <section
      className={`ms-skills-root${detailOpen ? ' is-detail-open' : ''}`}
      data-feature-tab="skills"
      aria-label={tr('panel.tabSkills')}
    >
      <div
        className="ms-sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="skills-live-status"
      >
        {ctrl.liveMessage}
      </div>

      <div
        className="ms-skills-rec-bar"
        data-testid="skills-recommended-bar"
        hidden={detailOpen}
      >
        <span
          className="ms-skills-rec-title"
          data-testid="skills-recommended-title"
        >
          {tr('skill.generic')}
        </span>

        <button
          type="button"
          className="ms-capsule-chip ms-skills-rec-pill"
          data-testid="skill-rec-ask-matt"
          onClick={(e) => ctrl.openSkill(RECOMMENDED_SKILL_NAME, { from: 'rec', element: e.currentTarget })}
        >
          /{RECOMMENDED_SKILL_NAME}
        </button>
      </div>

      {ctrl.activeLayer ? (
        <SkillDetailReader
          layer={ctrl.activeLayer}
          stack={ctrl.stack}
          stackDepth={ctrl.stack.length}
          locale={locale}
          tr={tr}
          triggerFeedback={ctrl.triggerFeedback}
          triggeringSkillName={ctrl.triggeringSkillName}
          onClose={ctrl.closeTopLayer}
          onJumpToLayer={ctrl.jumpToLayer}
          onCloseAll={ctrl.closeAllLayers}
          onRetry={ctrl.retryActiveLayer}
          onToggleLang={ctrl.toggleBodyLang}
          onCopyPath={ctrl.copyActivePath}
          onTrigger={ctrl.triggerSkill}
          onOpenSkill={ctrl.openSkill}
          onOpenExternalUrl={handleOpenExternalUrl}
          onRecordScroll={ctrl.recordLayerScroll}
          onConsumeRestore={ctrl.consumeRestoreForLayer}
          onAnnounce={ctrl.announceLive}
        />
      ) : (
        <SkillsList
          items={ctrl.catalog}
          locale={locale}
          tr={tr}
          loading={ctrl.listLoading}
          error={ctrl.listError}
          triggerFeedback={ctrl.triggerFeedback}
          triggeringSkillName={ctrl.triggeringSkillName}
          listRootRef={ctrl.listRootRef}
          onReload={() => void ctrl.reloadList()}
          onOpenDetail={ctrl.openSkill}
          onTrigger={(name) => void ctrl.triggerSkill(name)}
          onAnnounce={ctrl.announceLive}
          onConsumeRestore={ctrl.consumeRestoreForList}
        />
      )}
    </section>
  )
}

export default SkillsFeature
