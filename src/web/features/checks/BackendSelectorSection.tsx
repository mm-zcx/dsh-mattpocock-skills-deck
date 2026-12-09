/**
 * src/web/features/checks/BackendSelectorSection.tsx —— 多追踪器后端探测与一键切换卡片组
 *
 * 严格遵循三层令牌样式契约与 300px–480px 窄侧栏排版，不引入任何 CSS 文件或 Node 内置模块。
 */

import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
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
  readonly detecting: boolean
  readonly switchingBackendId: string | null
  readonly detectError: string | null
  readonly onRedetect: () => void
  readonly onSelectBackend: (backendId: string) => void
}

export function BackendSelectorSection({
  locale,
  tr,
  activeBackendId,
  detectSource,
  candidates,
  detecting,
  switchingBackendId,
  detectError,
  onRedetect,
  onSelectBackend,
}: BackendSelectorSectionProps) {
  const activeLabel = activeBackendId
    ? formatBackendLabel(activeBackendId, locale)
    : trSafe(tr, locale, 'switch.unboundTitle', '未绑定后端', 'No backend bound')
  const sourceLabel = detectSource ? formatDetectSource(detectSource, tr, locale) : ''

  return (
    <section
      className="ms-pixel-card"
      data-testid="backend-selector-section"
      aria-label={trSafe(tr, locale, 'switch.chooseBackend', '选择后端', 'Choose backend')}
    >
      <div className="ms-pixel-card-hd">
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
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
          onClick={onRedetect}
        >
          {detecting
            ? trSafe(tr, locale, 'env.detecting', '检测中…', 'Detecting…')
            : trSafe(tr, locale, 'switch.retryProbe', '重试探测', 'Retry detection')}
        </button>
      </div>

      {detectError && (
        <div className="ms-error-card" role="alert" data-testid="detect-error-banner">
          <span className="ms-muted-text" style={{ color: 'var(--ms-danger)', margin: 0 }}>
            {detectError}
          </span>
        </div>
      )}

      <div
        data-testid="backend-candidates-list"
        style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '2px' }}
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
              className={`ms-btn ${cand.active ? 'is-active' : ''}`}
              data-testid={`backend-card-${cand.id}`}
              data-backend-id={cand.id}
              data-available={cand.available ? 'true' : 'false'}
              data-active={cand.active ? 'true' : 'false'}
              aria-pressed={cand.active}
              disabled={disabled}
              onClick={() => onSelectBackend(cand.id)}
              style={{
                width: '100%',
                height: 'auto',
                minHeight: '34px',
                padding: '7px 9px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'stretch',
                justifyContent: 'center',
                gap: '3px',
                textAlign: 'left',
                whiteSpace: 'normal',
                opacity: cand.available ? 1 : 0.65,
                cursor: disabled ? 'default' : 'pointer',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '6px',
                  flexWrap: 'wrap',
                  width: '100%',
                }}
              >
                <span style={{ fontWeight: cand.active ? 700 : 600, fontSize: '12px' }}>
                  {cand.label}{' '}
                  <span className="ms-pixel-num">({cand.id})</span>
                </span>
                <span
                  className={`ms-pixel-chip ${cand.active ? 'is-ready' : cand.available ? '' : 'is-bug'}`}
                >
                  {isSwitchingThis
                    ? trSafe(tr, locale, 'switch.confirming', '切换中…', 'Switching…')
                    : cand.active
                      ? (locale === 'zh' ? '当前已选' : 'Active')
                      : cand.available
                        ? (locale === 'zh' ? '可用 · 点击切换' : 'Available · Switch')
                        : trSafe(tr, locale, 'env.missing', '不可用', 'Unavailable')}
                </span>
              </div>

              {!cand.available && cand.reason && (
                <span
                  className="ms-muted-text"
                  data-testid={`backend-reason-${cand.id}`}
                  style={{
                    margin: 0,
                    fontSize: '11px',
                    lineHeight: 1.4,
                    wordBreak: 'break-word',
                  }}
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
