/**
 * src/web/features/checks/CheckStepCard.tsx —— 单条环境检查步骤展示、错误原文折叠复制与单条修复/重检操作
 *
 * 样式全量复用 checks-settings.css 既有类与 Design Token，不引入外部 CSS 或裸色值。
 */

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import { redactCredentialPreview, type StepCopyFeedback } from './checks-guidance.js'
import { trSafe, type CheckStepTone, type CheckStepView } from './checks-model.js'

export interface CheckStepCardProps {
  readonly step: CheckStepView
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly busyRecheck: boolean
  readonly recheckingStepId: string | null
  readonly assisting: boolean
  readonly fixingTarget: string | null
  readonly copyBusyKey: string | null
  readonly copyFeedback: StepCopyFeedback | null
  readonly onRecheckStep: (step: CheckStepView) => void
  readonly onCopyStep: (step: CheckStepView) => void
  readonly onCopyRawError: (step: CheckStepView, safeRawText: string) => void
  readonly onAssistStepFix: (step: CheckStepView) => void
}

function toneSymbol(tone: CheckStepTone): string {
  if (tone === 'pass') return '✓'
  if (tone === 'fail') return '!'
  return '…'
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

export function CheckStepCard({
  step,
  locale,
  tr,
  busyRecheck,
  recheckingStepId,
  assisting,
  fixingTarget,
  copyBusyKey,
  copyFeedback,
  onRecheckStep,
  onCopyStep,
  onCopyRawError,
  onAssistStepFix,
}: CheckStepCardProps) {
  const isZh = locale === 'zh'
  const isRecheckingThis = recheckingStepId === step.id
  const isFixingThis = fixingTarget === step.id
  const diagCopyKey = `diag:${step.id}`
  const rawCopyKey = `raw:${step.id}`
  const isCopyingDiag = copyBusyKey === diagCopyKey
  const isCopyingRaw = copyBusyKey === rawCopyKey

  const stepFeedback = copyFeedback && copyFeedback.stepId === step.id ? copyFeedback : null
  const diagFeedbackText = stepFeedback && stepFeedback.kind === 'diag'
    ? (stepFeedback.ok
        ? trSafe(tr, locale, 'env.stepCopied', '已复制诊断', 'Diagnostic copied')
        : trSafe(tr, locale, 'env.stepCopyFail', '复制失败', 'Copy failed'))
    : ''
  const rawFeedbackText = stepFeedback && stepFeedback.kind === 'raw'
    ? (stepFeedback.ok
        ? (isZh ? '已复制错误原文' : 'Error details copied')
        : trSafe(tr, locale, 'env.stepCopyFail', '复制失败，请检查剪贴板权限', 'Copy failed — check clipboard permissions'))
    : ''

  // 仅对界面已展示的错误原文做常见凭证脱敏，避免复制时把令牌原文带出。
  const safeDetail = step.detail ? redactCredentialPreview(step.detail) : ''

  return (
    <li
      className="ms-check-step"
      data-testid={`check-step-${step.id}`}
      data-step-status={step.status}
      data-step-tone={step.tone}
    >
      <div className="ms-check-step-head">
        <span className="ms-check-step-title">
          <span
            aria-hidden="true"
            className="ms-pixel-num ms-check-step-symbol"
            data-step-tone={step.tone}
          >
            {toneSymbol(step.tone)}
          </span>
          <span>{step.title}</span>
        </span>
        <span className={`ms-pixel-chip ${toneChipClass(step.tone)}`}>
          {toneStatusLabel(step.tone, tr, locale)}
        </span>
      </div>

      {safeDetail && (
        <p
          className="ms-muted-text ms-check-step-detail"
          data-testid={`check-step-detail-${step.id}`}
        >
          {safeDetail}
        </p>
      )}

      {step.hint && (
        <p
          className="ms-muted-text ms-check-step-hint"
          data-testid={`check-step-hint-${step.id}`}
        >
          {step.hint}
        </p>
      )}

      {step.tone === 'fail' && safeDetail && (
        <details
          className="ms-checks-passed-group"
          data-testid={`check-step-error-details-${step.id}`}
        >
          <summary
            className="ms-check-step-hint"
            data-testid={`check-step-error-summary-${step.id}`}
          >
            {isZh ? '查看错误原文' : 'View raw error'}
          </summary>
          <pre
            className="ms-settings-pre"
            data-testid={`check-step-error-pre-${step.id}`}
          >
            {safeDetail}
          </pre>
          <div className="ms-check-step-actions">
            {rawFeedbackText && (
              <span
                className="ms-muted-text ms-check-step-hint"
                role={stepFeedback?.ok ? 'status' : 'alert'}
                aria-live={stepFeedback?.ok ? 'polite' : undefined}
                data-testid={`check-step-raw-copy-status-${step.id}`}
              >
                {rawFeedbackText}
              </span>
            )}
            <button
              type="button"
              className="ms-btn is-ghost ms-check-step-btn"
              data-testid={`check-step-copy-raw-${step.id}`}
              aria-label={isZh ? `复制「${step.title}」的错误原文` : `Copy raw error for ${step.title}`}
              disabled={isCopyingRaw}
              aria-busy={isCopyingRaw || undefined}
              onClick={() => onCopyRawError(step, safeDetail)}
            >
              {isCopyingRaw
                ? (isZh ? '复制中…' : 'Copying…')
                : stepFeedback?.kind === 'raw' && stepFeedback.ok
                  ? (isZh ? '已复制原文' : 'Copied')
                  : (isZh ? '复制原文' : 'Copy error')}
            </button>
          </div>
        </details>
      )}

      {step.tone === 'fail' && (
        <div className="ms-check-step-actions">
          {diagFeedbackText && (
            <span
              className="ms-muted-text ms-check-step-hint"
              role={stepFeedback?.ok ? 'status' : 'alert'}
              aria-live={stepFeedback?.ok ? 'polite' : undefined}
              data-testid={`check-step-copy-status-${step.id}`}
            >
              {diagFeedbackText}
            </span>
          )}
          <button
            type="button"
            className="ms-btn is-ghost ms-check-step-btn"
            data-testid={`check-step-recheck-${step.id}`}
            aria-label={isZh ? `重检「${step.title}」` : `Re-check ${step.title}`}
            disabled={busyRecheck}
            aria-busy={isRecheckingThis || undefined}
            onClick={() => onRecheckStep(step)}
          >
            {isRecheckingThis
              ? trSafe(tr, locale, 'env.checking', '检查中…', 'Checking…')
              : (isZh ? '重检此项' : 'Re-check item')}
          </button>
          <button
            type="button"
            className="ms-btn is-ghost ms-check-step-btn"
            data-testid={`check-step-copy-${step.id}`}
            aria-label={isZh ? `复制「${step.title}」的诊断信息` : `Copy diagnostic for ${step.title}`}
            disabled={isCopyingDiag}
            aria-busy={isCopyingDiag || undefined}
            onClick={() => onCopyStep(step)}
          >
            {isCopyingDiag
              ? (isZh ? '复制中…' : 'Copying…')
              : stepFeedback?.kind === 'diag' && stepFeedback.ok
                ? (isZh ? '已复制' : 'Copied')
                : trSafe(tr, locale, 'env.stepCopy', '复制诊断', 'Copy diagnostic')}
          </button>
          <button
            type="button"
            className="ms-btn is-primary ms-check-step-btn"
            data-testid={`check-step-fix-${step.id}`}
            aria-label={isZh ? `修复「${step.title}」` : `Fix ${step.title}`}
            disabled={assisting}
            aria-busy={isFixingThis || undefined}
            onClick={() => onAssistStepFix(step)}
          >
            {isFixingThis
              ? (isZh ? '正在提交修复…' : 'Submitting fix…')
              : trSafe(tr, locale, 'env.stepFix', '修复此项', 'Fix this')}
          </button>
        </div>
      )}
    </li>
  )
}
