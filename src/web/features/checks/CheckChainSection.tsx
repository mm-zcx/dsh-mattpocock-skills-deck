/**
 * src/web/features/checks/CheckChainSection.tsx —— 分步环境检查链展示、手动重跑与协助修复区块
 */

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { trSafe, type CheckStepTone, type CheckStepView } from './checks-model.js'

export interface CheckChainSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly activeBackendId: string | null
  readonly steps: ReadonlyArray<CheckStepView>
  readonly passed: number
  readonly total: number
  readonly loading: boolean
  readonly running: boolean
  readonly assisting: boolean
  readonly error: string | null
  readonly onRecheck: () => void
  readonly onAssistFix: () => void
}

function toneSymbol(tone: CheckStepTone): string {
  if (tone === 'pass') return '✓'
  if (tone === 'fail') return '!'
  return '…'
}

function toneColor(tone: CheckStepTone): string {
  if (tone === 'pass') return 'var(--ms-success)'
  if (tone === 'fail') return 'var(--ms-danger)'
  return 'var(--ms-warning)'
}

function toneChipClass(tone: CheckStepTone): string {
  if (tone === 'pass') return 'is-ready'
  if (tone === 'fail') return 'is-bug'
  return 'is-triage'
}

function toneStatusLabel(tone: CheckStepTone, tr: TranslateFn, locale: LocaleCode): string {
  if (tone === 'pass') return trSafe(tr, locale, 'env.ready', '通过', 'Pass')
  if (tone === 'fail') return trSafe(tr, locale, 'env.missing', '异常', 'Fail')
  return trSafe(tr, locale, 'env.pending', '待处理', 'Pending')
}

export function CheckChainSection({
  locale,
  tr,
  activeBackendId,
  steps,
  passed,
  total,
  loading,
  running,
  assisting,
  error,
  onRecheck,
  onAssistFix,
}: CheckChainSectionProps) {
  const hasFail = steps.some((s) => s.tone === 'fail')
  const allPassed = total > 0 && passed >= total && !hasFail
  const needsRepair = !activeBackendId || hasFail || (total > 0 && passed < total)
  const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((passed / total) * 100))) : 0

  const summaryBadgeClass = allPassed ? 'is-ready' : hasFail ? 'is-spec' : ''
  const summaryStatusText = allPassed
    ? trSafe(tr, locale, 'env.chainDone', '✓ 链条已全部通过', '✓ All checks passed')
    : hasFail
      ? trSafe(tr, locale, 'env.missing', '存在异常项', 'Issues found')
      : total > 0
        ? trSafe(tr, locale, 'env.partial', '部分就绪', 'Partial')
        : trSafe(tr, locale, 'env.pending', '等待探测', 'Pending')

  return (
    <section
      className="ms-pixel-card"
      data-testid="check-chain-section"
      aria-label={trSafe(tr, locale, 'panel.tabChecks', '环境检查', 'Checks')}
    >
      <div className="ms-pixel-card-hd">
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <span className={`ms-pixel-badge ${summaryBadgeClass}`} data-testid="checks-summary-badge">
            {summaryStatusText}
          </span>
          <span className="ms-pixel-num" data-testid="checks-summary-count">
            {total > 0 ? `${passed}/${total}` : '--'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="ms-btn"
            data-testid="checks-recheck-btn"
            disabled={loading || running}
            onClick={onRecheck}
          >
            {running
              ? trSafe(tr, locale, 'env.checking', '检查中…', 'Checking…')
              : trSafe(tr, locale, 'env.recheck', '重新检查', 'Re-check')}
          </button>

          {needsRepair && (
            <button
              type="button"
              className="ms-btn is-active"
              data-testid="checks-assist-fix-btn"
              title={trSafe(tr, locale, 'env.actInjectGuide', '注入修复指引', 'Inject fix guide')}
              disabled={assisting}
              onClick={onAssistFix}
            >
              {locale === 'zh' ? '让智能体协助修复' : 'Ask Agent to Fix'}
            </button>
          )}
        </div>
      </div>

      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={Math.max(1, total)}
        aria-valuenow={passed}
        style={{
          width: '100%',
          height: '6px',
          borderRadius: '999px',
          background: 'var(--ms-muted)',
          border: '1px solid var(--ms-border)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: `${pct}%`,
            height: '100%',
            background: allPassed ? 'var(--ms-success)' : hasFail ? 'var(--ms-danger)' : 'var(--ms-warning)',
            transition: 'width 160ms ease',
          }}
        />
      </div>

      {error && (
        <div className="ms-error-card" role="alert" data-testid="checks-error-banner">
          <span className="ms-muted-text" style={{ color: 'var(--ms-danger)', margin: 0 }}>
            {error}
          </span>
        </div>
      )}

      {loading && steps.length === 0 ? (
        <div className="ms-loading" data-testid="checks-loading">
          {trSafe(tr, locale, 'env.checking', '检查中…', 'Checking…')}
        </div>
      ) : steps.length === 0 ? (
        <p className="ms-muted-text" data-testid="checks-empty">
          {trSafe(tr, locale, 'err.chainEmpty', '暂无检查步骤', 'No check steps reported')}
        </p>
      ) : (
        <ul
          data-testid="checks-step-list"
          style={{
            listStyle: 'none',
            margin: 0,
            padding: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}
        >
          {steps.map((step) => (
            <li
              key={step.id}
              data-testid={`check-step-${step.id}`}
              data-step-status={step.status}
              data-step-tone={step.tone}
              style={{
                padding: '7px 9px',
                borderRadius: '6px',
                border: '1px solid var(--ms-border)',
                background: 'var(--ms-bg)',
                display: 'flex',
                flexDirection: 'column',
                gap: '3px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '6px',
                  flexWrap: 'wrap',
                }}
              >
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                    fontSize: '12px',
                    fontWeight: 600,
                    wordBreak: 'break-word',
                  }}
                >
                  <span
                    aria-hidden="true"
                    className="ms-pixel-num"
                    style={{ color: toneColor(step.tone), fontWeight: 700 }}
                  >
                    {toneSymbol(step.tone)}
                  </span>
                  <span>{step.title}</span>
                </span>
                <span className={`ms-pixel-chip ${toneChipClass(step.tone)}`}>
                  {toneStatusLabel(step.tone, tr, locale)}
                </span>
              </div>

              {step.detail && (
                <p
                  className="ms-muted-text"
                  data-testid={`check-step-detail-${step.id}`}
                  style={{ margin: 0, fontSize: '11px', wordBreak: 'break-word' }}
                >
                  {step.detail}
                </p>
              )}

              {step.hint && (
                <p
                  className="ms-muted-text"
                  data-testid={`check-step-hint-${step.id}`}
                  style={{
                    margin: 0,
                    fontSize: '11px',
                    color: 'var(--ms-secondary-fg)',
                    wordBreak: 'break-word',
                  }}
                >
                  {step.hint}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
