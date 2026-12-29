/**
 * src/web/features/checks/CheckChainSection.tsx —— 分步环境检查链展示、分组折叠与反馈区块
 *
 * 单条步骤的脱敏原文折叠复制与单条重检/修复已拆入 CheckStepCard.tsx，保持本文件职责清晰且易读。
 */

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { CheckStepCard } from './CheckStepCard.js'
import { ChecksHealthBar } from './ChecksHealthBar.js'
import type { ChecksFeedbackMessage, StepCopyFeedback } from './checks-guidance.js'
import { trSafe, type CheckStepView } from './checks-model.js'

export interface CheckChainSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly activeBackendId: string | null
  readonly steps: ReadonlyArray<CheckStepView>
  readonly passed: number
  readonly total: number
  readonly loading: boolean
  readonly running: boolean
  readonly recheckingStepId: string | null
  readonly assisting: boolean
  readonly fixingTarget: string | null
  readonly copyBusyKey: string | null
  readonly copyFeedback: StepCopyFeedback | null
  readonly feedback: ChecksFeedbackMessage | null
  readonly error: string | null
  readonly onRecheck: () => void
  readonly onRecheckStep: (step: CheckStepView) => void
  readonly onAssistFix: () => void
  readonly onCopyStep: (step: CheckStepView) => void
  readonly onCopyRawError: (step: CheckStepView, safeRawText: string) => void
  readonly onAssistStepFix: (step: CheckStepView) => void
  readonly onCopyFullReport?: () => void
  readonly fullReportCopying?: boolean
  readonly fullReportCopyOk?: boolean | null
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
  recheckingStepId,
  assisting,
  fixingTarget,
  copyBusyKey,
  copyFeedback,
  feedback,
  error,
  onRecheck,
  onRecheckStep,
  onAssistFix,
  onCopyStep,
  onCopyRawError,
  onAssistStepFix,
  onCopyFullReport,
  fullReportCopying = false,
  fullReportCopyOk = null,
}: CheckChainSectionProps) {
  const isZh = locale === 'zh'
  const unpassedSteps = [
    ...steps.filter((s) => s.tone === 'fail'),
    ...steps.filter((s) => s.tone === 'pending'),
  ]
  const passedSteps = steps.filter((s) => s.tone === 'pass')

  const hasFail = unpassedSteps.some((s) => s.tone === 'fail')
  const allPassed = total > 0 && passed >= total && !hasFail
  const needsRepair = !activeBackendId || hasFail || (total > 0 && passed < total)
  const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((passed / total) * 100))) : 0

  const summaryBadgeClass = allPassed ? 'is-ready' : hasFail ? 'is-bug' : ''
  const summaryStatusText = allPassed
    ? trSafe(tr, locale, 'env.chainDone', '✓ 链条已全部通过', '✓ All checks passed')
    : hasFail
      ? trSafe(tr, locale, 'env.missing', '存在异常项', 'Issues found')
      : total > 0
        ? trSafe(tr, locale, 'env.partial', '部分就绪', 'Partial')
        : trSafe(tr, locale, 'env.pending', '等待探测', 'Pending')

  const progressToneClass = allPassed ? 'is-ready' : hasFail ? 'is-fail' : 'is-pending'
  const busyRecheck = loading || running
  const isFixingAll = fixingTarget === 'all'
  const showFeedback = Boolean(feedback && (!error || feedback.tone !== 'fail'))

  const renderStepCard = (step: CheckStepView) => (
    <CheckStepCard
      key={step.id}
      step={step}
      locale={locale}
      tr={tr}
      busyRecheck={busyRecheck}
      recheckingStepId={recheckingStepId}
      assisting={assisting}
      fixingTarget={fixingTarget}
      copyBusyKey={copyBusyKey}
      copyFeedback={copyFeedback}
      onRecheckStep={onRecheckStep}
      onCopyStep={onCopyStep}
      onCopyRawError={onCopyRawError}
      onAssistStepFix={onAssistStepFix}
    />
  )

  return (
    <section
      className="ms-pixel-card"
      data-testid="check-chain-section"
      aria-label={trSafe(tr, locale, 'panel.tabChecks', '环境检查', 'Checks')}
    >
      <div className="ms-pixel-card-hd">
        <div className="ms-checks-hd-group">
          <span className={`ms-pixel-badge ${summaryBadgeClass}`} data-testid="checks-summary-badge">
            {summaryStatusText}
          </span>
          <span className="ms-pixel-num" data-testid="checks-summary-count">
            {total > 0 ? `${passed}/${total}` : '--'}
          </span>
        </div>

        <div className="ms-checks-hd-group">
          <button
            type="button"
            className="ms-btn"
            data-testid="checks-recheck-btn"
            disabled={busyRecheck}
            aria-busy={(running && recheckingStepId === null) || undefined}
            onClick={onRecheck}
          >
            {running && recheckingStepId === null
              ? trSafe(tr, locale, 'env.checking', '检查中…', 'Checking…')
              : trSafe(tr, locale, 'env.recheck', '重新检查', 'Re-check')}
          </button>

          {onCopyFullReport && (
            <button
              type="button"
              className="ms-btn is-ghost"
              data-testid="checks-copy-full-report-btn"
              disabled={fullReportCopying}
              aria-busy={fullReportCopying || undefined}
              onClick={onCopyFullReport}
            >
              {fullReportCopying
                ? (isZh ? '复制中…' : 'Copying…')
                : fullReportCopyOk === true
                  ? trSafe(tr, locale, 'checks.copyFullReportOk', '已复制完整诊断摘要', 'Full diagnostic summary copied')
                  : trSafe(tr, locale, 'checks.copyFullReport', '复制完整诊断摘要', 'Copy full diagnostic summary')}
            </button>
          )}

          {needsRepair && (
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid="checks-assist-fix-btn"
              title={trSafe(tr, locale, 'env.actInjectGuide', '注入修复指引', 'Inject fix guide')}
              disabled={assisting}
              aria-busy={isFixingAll || undefined}
              onClick={onAssistFix}
            >
              {isFixingAll
                ? (isZh ? '正在提交修复…' : 'Submitting fix…')
                : trSafe(tr, locale, 'env.assistFixAll', '让智能体协助修复', 'Ask Agent to Fix')}
            </button>
          )}
        </div>
      </div>

      <div
        className="ms-checks-progress"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={Math.max(1, total)}
        aria-valuenow={passed}
      >
        <div
          className={`ms-checks-progress-fill ${progressToneClass}`}
          style={{ width: `${pct}%` }}
        />
      </div>

      <ChecksHealthBar steps={steps} locale={locale} tr={tr} />

      {fullReportCopyOk !== null && (
        <span
          className="ms-muted-text ms-check-step-hint"
          role={fullReportCopyOk ? 'status' : 'alert'}
          aria-live={fullReportCopyOk ? 'polite' : undefined}
          data-testid="checks-copy-full-report-status"
        >
          {fullReportCopyOk
            ? trSafe(tr, locale, 'checks.copyFullReportOk', '已复制完整诊断摘要', 'Full diagnostic summary copied')
            : trSafe(tr, locale, 'env.stepCopyFail', '复制失败，请检查剪贴板权限', 'Copy failed — check clipboard permissions')}
        </span>
      )}

      {error && (
        <div className="ms-error-card" role="alert" data-testid="checks-error-banner">
          <span className="ms-muted-text ms-checks-error-text">{error}</span>
        </div>
      )}

      {showFeedback && feedback && (
        <div
          className="ms-check-step"
          data-step-tone={feedback.tone === 'pass' ? 'pass' : feedback.tone === 'fail' ? 'fail' : 'pending'}
          role={feedback.tone === 'fail' ? 'alert' : 'status'}
          aria-live={feedback.tone === 'fail' ? undefined : 'polite'}
          data-testid="checks-feedback-banner"
        >
          <span className="ms-muted-text ms-check-step-detail">{feedback.text}</span>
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
        <div className="ms-checks-groups" data-testid="checks-step-list">
          {unpassedSteps.length > 0 && (
            <ul className="ms-checks-list" data-testid="checks-unpassed-list">
              {unpassedSteps.map(renderStepCard)}
            </ul>
          )}

          {passedSteps.length > 0 && (
            <details className="ms-checks-passed-group" data-testid="checks-passed-details">
              <summary className="ms-checks-passed-summary" data-testid="checks-passed-summary">
                {trSafe(
                  tr,
                  locale,
                  'env.passedGroup',
                  `已通过 ${passedSteps.length} 项`,
                  `${passedSteps.length} passed`,
                  { n: passedSteps.length },
                )}
              </summary>
              <ul className="ms-checks-list ms-checks-passed-list" data-testid="checks-passed-list">
                {passedSteps.map(renderStepCard)}
              </ul>
            </details>
          )}
        </div>
      )}
    </section>
  )
}
