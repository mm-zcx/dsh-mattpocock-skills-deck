/**
 * src/web/features/checks/ChecksHealthBar.tsx —— 检查结果语义比例健康条
 *
 * 约定：
 *   1. 外观、固定高度、语义配色与 prefers-reduced-motion 统一由 checks-settings.css（S11）管控，本组件仅写入动态百分比宽度；
 *   2. 零裸色值、零外部样式文件依赖，空步骤时不渲染。
 */

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { computeChecksHealthBreakdown } from './checks-diagnostics-summary.js'
import { trSafe, type CheckStepView } from './checks-model.js'

export interface ChecksHealthBarProps {
  readonly steps: ReadonlyArray<CheckStepView>
  readonly locale: LocaleCode
  readonly tr: TranslateFn
}

export function ChecksHealthBar({ steps, locale, tr }: ChecksHealthBarProps) {
  const breakdown = computeChecksHealthBreakdown(steps)
  if (breakdown.total === 0) return null

  const isZh = locale === 'zh'
  const ariaLabel = trSafe(
    tr,
    locale,
    'checks.healthSummaryAria',
    '检查结果占比',
    'Check result distribution',
  )

  return (
    <div
      className="ms-checks-health-bar"
      data-testid="checks-health-bar"
      role="group"
      aria-label={ariaLabel}
    >
      {breakdown.pass > 0 && (
        <span
          className="ms-checks-health-seg ms-checks-health-seg--pass"
          data-testid="checks-health-seg-pass"
          data-count={String(breakdown.pass)}
          title={isZh ? `通过 ${breakdown.pass} 项（${breakdown.passPct}%）` : `${breakdown.pass} passed (${breakdown.passPct}%)`}
          style={{ width: `${breakdown.passPct}%` }}
        />
      )}
      {breakdown.warn > 0 && (
        <span
          className="ms-checks-health-seg ms-checks-health-seg--warn"
          data-testid="checks-health-seg-warn"
          data-count={String(breakdown.warn)}
          title={isZh ? `警告 ${breakdown.warn} 项（${breakdown.warnPct}%）` : `${breakdown.warn} warnings (${breakdown.warnPct}%)`}
          style={{ width: `${breakdown.warnPct}%` }}
        />
      )}
      {breakdown.fail > 0 && (
        <span
          className="ms-checks-health-seg ms-checks-health-seg--fail"
          data-testid="checks-health-seg-fail"
          data-count={String(breakdown.fail)}
          title={isZh ? `失败 ${breakdown.fail} 项（${breakdown.failPct}%）` : `${breakdown.fail} failed (${breakdown.failPct}%)`}
          style={{ width: `${breakdown.failPct}%` }}
        />
      )}
    </div>
  )
}
