/**
 * src/web/features/checks/BackendSelectorSection.tsx —— 多追踪器后端探测、一步步引导与防重切换卡片组
 *
 * 严格遵循 Design Token 样式契约与 300px–480px 窄侧栏排版，不引入任何 CSS 文件或 Node 内置模块。
 */

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { ChecksFeedbackMessage, OnboardingGuideStep } from './checks-guidance.js'
import {
  formatBackendLabel,
  formatDetectSource,
  trSafe,
  type BackendCandidateView,
} from './checks-model.js'

export interface BackendSelectorSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly activeBackendId: string | null
  readonly detectSource: string | null
  readonly candidates: ReadonlyArray<BackendCandidateView>
  readonly guideSteps: ReadonlyArray<OnboardingGuideStep>
  readonly detecting: boolean
  readonly switchingBackendId: string | null
  readonly feedback: ChecksFeedbackMessage | null
  readonly detectError: string | null
  readonly onRedetect: () => void
  readonly onSelectBackend: (backendId: string) => void
}

function guideChipClass(state: OnboardingGuideStep['state']): string {
  if (state === 'done') return 'is-ready'
  if (state === 'current') return 'is-triage'
  return ''
}

function guideStateLabel(state: OnboardingGuideStep['state'], locale: LocaleCode): string {
  if (state === 'done') return locale === 'zh' ? '已完成' : 'Done'
  if (state === 'current') return locale === 'zh' ? '当前步骤' : 'Next step'
  return locale === 'zh' ? '待进行' : 'Later'
}

export function BackendSelectorSection({
  locale,
  tr,
  activeBackendId,
  detectSource,
  candidates,
  guideSteps,
  detecting,
  switchingBackendId,
  feedback,
  detectError,
  onRedetect,
  onSelectBackend,
}: BackendSelectorSectionProps) {
  const isZh = locale === 'zh'
  const activeLabel = activeBackendId
    ? formatBackendLabel(activeBackendId, locale)
    : trSafe(tr, locale, 'switch.unboundTitle', '未绑定后端', 'No backend bound')
  const sourceLabel = detectSource ? formatDetectSource(detectSource, tr, locale) : ''
  const hasOtherAvailable = candidates.some((c) => c.available && !c.active)
  const showFeedback = Boolean(feedback && (!detectError || feedback.tone !== 'fail'))

  return (
    <section
      className="ms-pixel-card"
      data-testid="backend-selector-section"
      aria-label={trSafe(tr, locale, 'switch.chooseBackend', '选择后端', 'Choose backend')}
    >
      <div className="ms-pixel-card-hd">
        <div className="ms-checks-hd-group">
          <span className="ms-pixel-badge is-spec">
            {trSafe(tr, locale, 'switch.chooseBackend', '选择后端', 'Choose backend')}
          </span>
          <span
            className={`ms-pixel-badge ${activeBackendId ? 'is-ready' : ''}`}
            data-testid="active-backend-badge"
            data-backend-id={activeBackendId ?? ''}
          >
            {activeLabel}
          </span>
          {sourceLabel && (
            <span className="ms-pixel-chip" data-testid="detect-source-badge">
              {sourceLabel}
            </span>
          )}
        </div>

        <button
          type="button"
          className="ms-btn"
          data-testid="detect-refresh-btn"
          disabled={detecting || switchingBackendId !== null}
          aria-busy={detecting || undefined}
          onClick={onRedetect}
        >
          {detecting
            ? trSafe(tr, locale, 'env.detecting', '检测中…', 'Detecting…')
            : trSafe(tr, locale, 'switch.retryProbe', '重试探测', 'Retry detection')}
        </button>
      </div>

      {detectError && (
        <div className="ms-error-card" role="alert" data-testid="detect-error-banner">
          <span className="ms-muted-text ms-checks-error-text">{detectError}</span>
        </div>
      )}

      {showFeedback && feedback && (
        <div
          className="ms-check-step"
          data-step-tone={feedback.tone === 'pass' ? 'pass' : feedback.tone === 'fail' ? 'fail' : 'pending'}
          role={feedback.tone === 'fail' ? 'alert' : 'status'}
          aria-live={feedback.tone === 'fail' ? undefined : 'polite'}
          data-testid="backend-feedback-banner"
        >
          <span className="ms-muted-text ms-check-step-detail">{feedback.text}</span>
        </div>
      )}

      {guideSteps.length > 0 && (
        <div
          className="ms-checks-groups"
          data-testid="backend-onboarding-guide"
          aria-label={isZh ? '初始化步骤引导' : 'Setup guide'}
        >
          <p className="ms-muted-text ms-check-step-hint">
            {isZh
              ? '当前工作区还未完成准备，按下面步骤操作即可开始使用：'
              : 'This workspace is not ready yet. Follow these steps to get started:'}
          </p>
          <ol className="ms-checks-list">
            {guideSteps.map((step) => (
              <li
                key={step.stepNo}
                className="ms-check-step"
                data-testid={`backend-guide-step-${step.stepNo}`}
                data-step-tone={step.state === 'done' ? 'pass' : step.state === 'current' ? 'pending' : undefined}
              >
                <div className="ms-check-step-head">
                  <span className="ms-check-step-title">
                    <span className="ms-pixel-num" aria-hidden="true">
                      {step.stepNo}.
                    </span>
                    <span>{step.title}</span>
                  </span>
                  <span className={`ms-pixel-chip ${guideChipClass(step.state)}`}>
                    {guideStateLabel(step.state, locale)}
                  </span>
                </div>
                <p className="ms-muted-text ms-check-step-detail">{step.detail}</p>
              </li>
            ))}
          </ol>
        </div>
      )}

      {(hasOtherAvailable || switchingBackendId !== null) && (
        <p
          className="ms-muted-text ms-check-step-hint"
          data-testid="backend-switch-note"
          data-switching={switchingBackendId !== null ? 'true' : undefined}
          aria-hidden={switchingBackendId !== null || undefined}
          style={switchingBackendId !== null ? { visibility: 'hidden' } : undefined}
        >
          {isZh
            ? '点击其他可用卡片会立即切换记录方式；原有数据会保留在原处，可随时切回。'
            : 'Clicking another available card switches immediately; previous data stays safe and can be restored anytime.'}
        </p>
      )}

      <div
        className="ms-backend-list"
        role="group"
        aria-label={isZh ? '可用记录方式列表' : 'Available tracking options'}
        data-testid="backend-candidates-list"
      >
        {candidates.map((cand) => {
          const isSwitchingThis = switchingBackendId === cand.id
          const isBusy = switchingBackendId !== null
          const isExplicitActive = cand.active && detectSource === 'explicit'
          const disabled = !cand.available || isBusy || isExplicitActive

          return (
            <button
              key={cand.id}
              type="button"
              className={`ms-btn ms-backend-card ${cand.active ? 'is-active' : ''}`}
              data-testid={`backend-card-${cand.id}`}
              data-backend-id={cand.id}
              data-available={cand.available ? 'true' : 'false'}
              data-active={cand.active ? 'true' : 'false'}
              aria-pressed={cand.active}
              aria-busy={isSwitchingThis || undefined}
              disabled={disabled}
              onClick={() => onSelectBackend(cand.id)}
            >
              <div className="ms-backend-card-head">
                <span className="ms-backend-card-name">
                  {cand.label}{' '}
                  <span className="ms-pixel-num">({cand.id})</span>
                </span>
                <span
                  className={`ms-pixel-chip ${cand.active ? 'is-ready' : cand.available ? '' : 'is-bug'}`}
                >
                  {isSwitchingThis
                    ? trSafe(tr, locale, 'switch.confirming', '切换中…', 'Switching…')
                    : cand.active
                      ? trSafe(tr, locale, 'env.backendActive', '当前已选', 'Active')
                      : cand.available
                        ? trSafe(tr, locale, 'env.backendSwitch', '可用 · 点击切换', 'Available · Switch')
                        : trSafe(tr, locale, 'env.missing', '不可用', 'Unavailable')}
                </span>
              </div>

              {!cand.available && cand.reason && (
                <span
                  className="ms-muted-text ms-backend-reason"
                  data-testid={`backend-reason-${cand.id}`}
                  title={cand.reason}
                >
                  {cand.reason}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </section>
  )
}
