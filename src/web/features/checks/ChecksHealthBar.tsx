/**
 * src/web/features/checks/ChecksHealthBar.tsx —— 检查结果语义比例健康条
 *
 * 约定：
 *   1. 全量复用既有 CSS 自定义属性，零裸色值、零外部样式文件依赖；
 *   2. 固定 6px 高度避免数据切换引起垂直跳变，空步骤时不渲染。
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
      style={{
        display: 'flex',
        width: '100%',
        height: '6px',
        flexShrink: 0,
        overflow: 'hidden',
        borderRadius: 'var(--ms-radius-pill)',
        background: 'var(--ms-muted)',
        border: '1px solid var(--ms-border)',
      }}
    >
      {breakdown.pass > 0 && (
        <span
          className="ms-checks-health-seg ms-checks-health-seg--pass"
          data-testid="checks-health-seg-pass"
          data-count={String(breakdown.pass)}
          title={isZh ? `通过 ${breakdown.pass} 项（${breakdown.passPct}%）` : `${breakdown.pass} passed (${breakdown.passPct}%)`}
          style={{
            display: 'block',
            height: '100%',
            width: `${breakdown.passPct}%`,
            background: 'var(--ms-success-accent)',
            transition: 'width 160ms ease',
          }}
        />
      )}
      {breakdown.warn > 0 && (
        <span
          className="ms-checks-health-seg ms-checks-health-seg--warn"
          data-testid="checks-health-seg-warn"
          data-count={String(breakdown.warn)}
          title={isZh ? `警告 ${breakdown.warn} 项（${breakdown.warnPct}%）` : `${breakdown.warn} warnings (${breakdown.warnPct}%)`}
          style={{
            display: 'block',
            height: '100%',
            width: `${breakdown.warnPct}%`,
            background: 'var(--ms-warning-accent)',
            transition: 'width 160ms ease',
          }}
        />
      )}
      {breakdown.fail > 0 && (
        <span
          className="ms-checks-health-seg ms-checks-health-seg--fail"
          data-testid="checks-health-seg-fail"
          data-count={String(breakdown.fail)}
          title={isZh ? `失败 ${breakdown.fail} 项（${breakdown.failPct}%）` : `${breakdown.fail} failed (${breakdown.failPct}%)`}
          style={{
            display: 'block',
            height: '100%',
            width: `${breakdown.failPct}%`,
            background: 'var(--ms-danger-accent)',
            transition: 'width 160ms ease',
          }}
        />
      )}
    </div>
  )
}
