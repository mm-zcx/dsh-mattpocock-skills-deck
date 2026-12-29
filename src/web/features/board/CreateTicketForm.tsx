/**
 * src/web/features/board/CreateTicketForm.tsx —— 全页新建工单向导
 *
 * 重点体验保障：
 *   1. 打开时自动聚焦标题输入，提交失败时把焦点移到出错字段或错误提示；
 *   2. 使用同步 submittingRef + 状态双保险防重复提交，提交中禁用表单控件；
 *   3. 标题空值与保留类型标签提供贴身行内提示，正文支持 Ctrl/Cmd+Enter 快捷提交；
 *   4. 已输入草稿时取消或按 Escape 会提示确认，避免误触丢失内容。
 */

import * as React from 'react'

import type { WebApiClient } from '../../api/client.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import { DetailShell } from '../../shared/DetailShell.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { SyncController } from '../../state/sync-controller.js'
import { parseCreateLabels, useUnsavedBeforeUnload } from './board-drafts.js'
import { isStaleOrAbortedBoardResult } from './board-model.js'
import { UnsavedConfirmStrip } from './UnsavedConfirmStrip.js'

export type CreateWizardKind = 'issue' | 'bug' | 'spec' | 'map'
export type CreateScopeKind = 'effort' | 'feature'

export interface CreateTicketFormProps {
  readonly activeCwd: string
  readonly api: WebApiClient
  readonly sync: SyncController
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly availableLabels: readonly string[]
  readonly containers: readonly { readonly key: string; readonly effortId: string; readonly kind: 'map' | 'spec'; readonly title: string }[]
  readonly onCancel: () => void
  readonly onCreated: (key: string) => void
  readonly flashToast: (msg: string) => void
}

export function CreateTicketForm({
  activeCwd,
  api,
  sync,
  locale,
  tr,
  availableLabels,
  containers,
  onCancel,
  onCreated,
  flashToast,
}: CreateTicketFormProps) {
  const [kind, setKind] = React.useState<CreateWizardKind>('issue')
  const [title, setTitle] = React.useState('')
  const [body, setBody] = React.useState('')
  const [labelsText, setLabelsText] = React.useState('')
  const [scopeKind, setScopeKind] = React.useState<CreateScopeKind>('effort')
  const [scopeValue, setScopeValue] = React.useState('')
  const [parentKey, setParentKey] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  const [titleError, setTitleError] = React.useState('')
  const [errorMsg, setErrorMsg] = React.useState('')
  const [confirmDiscard, setConfirmDiscard] = React.useState(false)

  const submittingRef = React.useRef(false)
  const titleInputRef = React.useRef<HTMLInputElement | null>(null)
  const errorBannerRef = React.useRef<HTMLDivElement | null>(null)

  const isDirty = Boolean(title.trim() || body.trim() || labelsText.trim() || scopeValue.trim() || parentKey.trim())
  useUnsavedBeforeUnload(isDirty && !submitting)

  React.useEffect(() => {
    const el = titleInputRef.current
    if (el && typeof el.focus === 'function') el.focus()
  }, [])

  const { all: parsedInputLabels, ignored: ignoredReservedLabels, submitLabels } = React.useMemo(
    () => parseCreateLabels(labelsText, kind),
    [kind, labelsText],
  )

  const requestCancel = React.useCallback(() => {
    if (submittingRef.current) return
    if (!isDirty || confirmDiscard) {
      onCancel()
      return
    }
    setConfirmDiscard(true)
  }, [confirmDiscard, isDirty, onCancel])

  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.preventDefault()
      requestCancel()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [requestCancel])

  const handleChangeKind = (nextKind: CreateWizardKind) => {
    if (submitting) return
    setKind(nextKind)
    setConfirmDiscard(false)
    if (nextKind === 'spec') setScopeKind('feature')
    else if (nextKind === 'map') setScopeKind('effort')
    if (nextKind === 'map' || nextKind === 'spec') setParentKey('')
  }

  const toggleSuggestedLabel = (lbl: string) => {
    if (submitting) return
    const exists = parsedInputLabels.some((p) => p.toLowerCase() === lbl.toLowerCase())
    const next = exists
      ? parsedInputLabels.filter((p) => p.toLowerCase() !== lbl.toLowerCase())
      : [...parsedInputLabels, lbl]
    setLabelsText(next.join(', '))
    setConfirmDiscard(false)
  }

  const handleSubmit = async () => {
    if (submittingRef.current || submitting) return
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      setTitleError(locale === 'zh' ? '请填写工单标题后再提交' : 'Ticket title is required')
      setErrorMsg('')
      const el = titleInputRef.current
      if (el && typeof el.focus === 'function') el.focus()
      return
    }

    submittingRef.current = true
    setSubmitting(true)
    setTitleError('')
    setErrorMsg('')
    setConfirmDiscard(false)
    try {
      const cleanScope = scopeValue.trim()
      const cleanParent = (kind === 'issue' || kind === 'bug') ? parentKey.trim() : ''

      const res = await api.call(
        '/api/v1/tickets.create',
        {
          cwd: activeCwd,
          kind,
          title: cleanTitle,
          ...(body.trim() ? { body } : {}),
          ...(submitLabels.length > 0 ? { labels: submitLabels } : {}),
          ...(cleanParent ? { parentKey: cleanParent } : {}),
          ...(cleanScope ? (scopeKind === 'feature' ? { feature: cleanScope } : { effort: cleanScope }) : {}),
        },
        { epoch: api.getSwitchEpoch(), workspaceScoped: true, domain: 'ticket-create' },
      )

      if (!res.ok) {
        if (!isStaleOrAbortedBoardResult(res)) {
          // 页内已有 role="alert" 错误横幅并主动移焦，不再重复触发同文案 Toast 以免读屏双播。
          setErrorMsg(res.error.message)
          const alertEl = errorBannerRef.current
          if (alertEl && typeof alertEl.focus === 'function') alertEl.focus()
        }
        return
      }

      await sync.applyWriteRev(activeCwd)
      const createdKey = typeof res.data?.key === 'string' ? res.data.key : cleanTitle
      flashToast(
        locale === 'zh'
          ? `已创建 #${createdKey}：${cleanTitle}`
          : `Created #${createdKey}: ${cleanTitle}`,
      )
      onCreated(createdKey)
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  const kindOptions: ReadonlyArray<{ readonly id: CreateWizardKind; readonly label: string }> = [
    { id: 'issue', label: tr('type.issue') },
    { id: 'bug', label: tr('nav.bug') },
    { id: 'spec', label: tr('type.spec') },
    { id: 'map', label: tr('type.map') },
  ]

  const titleHintText = locale === 'zh' ? '必填 · 建议一句话说清目标或问题' : 'Required'

  return (
    <DetailShell
      as="section"
      className="ms-board-subview"
      testId="create-ticket-form"
      backTestId="create-cancel-btn"
      backLabel={`← ${tr('list.back')}`}
      onBack={requestCancel}
      headerLeading={
        <>
          <span className="ms-pixel-badge is-spec">
            {locale === 'zh' ? '新建工单' : 'New Ticket'}
          </span>
          {isDirty && !submitting && (
            <span className="ms-pixel-chip is-triage" data-testid="create-dirty-badge">
              {locale === 'zh' ? '草稿未提交' : 'Unsaved draft'}
            </span>
          )}
        </>
      }
      footer={
        <>
          <span className="ms-board-footer-hint">
            {locale === 'zh' ? '正文内按 Ctrl+Enter 提交' : 'Ctrl/Cmd+Enter in description submits'}
          </span>
          <button type="button" className="ms-btn" disabled={submitting} onClick={requestCancel}>
            {tr('switch.cancel')}
          </button>
          <button
            type="button"
            className="ms-btn is-primary"
            data-testid="create-submit-btn"
            aria-busy={submitting}
            disabled={submitting || !title.trim()}
            onClick={() => void handleSubmit()}
          >
            {submitting ? tr('panel.submitting') : tr('env.formSubmit')}
          </button>
        </>
      }
    >
      {confirmDiscard && (
        <UnsavedConfirmStrip
          testId="create-unsaved-confirm"
          keepTestId="create-keep-editing-btn"
          discardTestId="create-discard-btn"
          message={locale === 'zh'
            ? '当前有尚未提交的工单内容，离开后会清空。确定放弃吗？'
            : 'You have unsaved ticket content. Discard and leave?'}
          keepLabel={locale === 'zh' ? '继续编辑' : 'Keep editing'}
          discardLabel={locale === 'zh' ? '放弃并退出' : 'Discard'}
          onKeep={() => setConfirmDiscard(false)}
          onDiscard={onCancel}
        />
      )}

      <form
        className="ms-board-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void handleSubmit()
        }}
      >
        <div className="ms-segmented-group" role="group" aria-label={tr('create.kindGroupAria')}>
          {kindOptions.map((opt) => (
            <button key={opt.id} type="button" className={`ms-seg-btn ${kind === opt.id ? 'is-active' : ''}`} data-testid={`create-kind-${opt.id}`} aria-pressed={kind === opt.id} disabled={submitting} onClick={() => handleChangeKind(opt.id)}>
              {opt.label}
            </button>
          ))}
        </div>

        <div className="ms-board-field">
          <div className="ms-board-field-head">
            <label className="ms-board-field-label" htmlFor="ms-create-title-input">{locale === 'zh' ? '标题' : 'Title'}</label>
            <span className="ms-board-field-hint">{titleHintText}</span>
          </div>
          <input
            ref={titleInputRef}
            id="ms-create-title-input"
            type="text"
            className={`ms-path-input${titleError ? ' is-invalid' : ''}`}
            data-testid="create-title-input"
            aria-invalid={Boolean(titleError)}
            aria-describedby={titleError ? 'ms-create-title-error' : undefined}
            value={title}
            disabled={submitting}
            onChange={(e) => {
              const next = e.target.value
              setTitle(next)
              if (titleError && next.trim()) setTitleError('')
              if (confirmDiscard) setConfirmDiscard(false)
            }}
            onBlur={() => { if (!title.trim() && isDirty) setTitleError(locale === 'zh' ? '请填写工单标题后再提交' : 'Ticket title is required') }}
            placeholder={locale === 'zh' ? '输入标题（必填）…' : 'Enter title (required)…'}
          />
          {titleError && <span id="ms-create-title-error" className="ms-board-field-error" role="alert" data-testid="create-title-error">{titleError}</span>}
        </div>

        <div className="ms-board-field">
          <label className="ms-board-field-label" htmlFor="ms-create-body-input">{locale === 'zh' ? '描述（可选）' : 'Description (optional)'}</label>
          <textarea
            id="ms-create-body-input"
            rows={5}
            className="ms-textarea"
            data-testid="create-body-input"
            value={body}
            disabled={submitting}
            onChange={(e) => { setBody(e.target.value); if (confirmDiscard) setConfirmDiscard(false) }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent?.isComposing) { e.preventDefault(); void handleSubmit() }
            }}
            placeholder={locale === 'zh' ? '输入正文描述（支持 Markdown，可选）…' : 'Enter description (Markdown supported, optional)…'}
          />
        </div>

        <div className="ms-board-field">
          <div className="ms-board-form-row">
            <input
              type="text"
              className="ms-path-input"
              data-testid="create-labels-input"
              aria-label={locale === 'zh' ? '可选标签' : 'Optional labels'}
              aria-describedby={ignoredReservedLabels.length > 0 ? 'ms-create-labels-warning' : undefined}
              value={labelsText}
              disabled={submitting}
              onChange={(e) => setLabelsText(e.target.value)}
              placeholder={locale === 'zh' ? '可选标签，逗号分隔（如 ready-for-agent）' : 'Optional labels, comma-separated'}
            />
            {availableLabels.slice(0, 5).map((lbl) => (
              <button key={lbl} type="button" className="ms-pixel-chip ms-board-label-chip" disabled={submitting} onClick={() => toggleSuggestedLabel(lbl)}>+{lbl}</button>
            ))}
          </div>
          {ignoredReservedLabels.length > 0 && (
            <span id="ms-create-labels-warning" className="ms-board-field-warning" role="status" data-testid="create-labels-warning">
              {locale === 'zh'
                ? `类型标签（${ignoredReservedLabels.join('、')}）会按上方所选类型自动补齐，提交时会跳过手填重复项。`
                : `Reserved type labels (${ignoredReservedLabels.join(', ')}) are applied automatically by kind and will be skipped.`}
            </span>
          )}
        </div>

        <div className="ms-board-form-row">
          <select className="ms-ws-select ms-board-scope-select" data-testid="create-scope-kind-select" aria-label={tr('create.scopeTypeAria')} value={scopeKind} disabled={submitting} onChange={(e) => setScopeKind(e.target.value as CreateScopeKind)}>
            <option value="effort">{tr('create.scopeEffort')}</option>
            <option value="feature">{tr('create.scopeFeature')}</option>
          </select>
          <input type="text" className="ms-path-input" data-testid="create-scope-input" aria-label={tr(scopeKind === 'feature' ? 'create.scopeFeature' : 'create.scopeEffort')} value={scopeValue} disabled={submitting} onChange={(e) => setScopeValue(e.target.value)} placeholder={tr(scopeKind === 'feature' ? 'create.scopeFeaturePlaceholder' : 'create.scopeEffortPlaceholder')} />
        </div>

        {(kind === 'issue' || kind === 'bug') && containers.length > 0 && (
          <select className="ms-ws-select" data-testid="create-parent-select" aria-label={locale === 'zh' ? '所属父容器' : 'Parent container'} value={parentKey} disabled={submitting} onChange={(e) => setParentKey(e.target.value)}>
            <option value="">{locale === 'zh' ? '不挂靠父容器（独立票）' : 'No parent container'}</option>
            {containers.map((c) => (
              <option key={`${c.effortId}:${c.key}`} value={c.key}>#{c.key} {c.title} ({c.kind === 'map' ? tr('type.map') : tr('type.spec')})</option>
            ))}
          </select>
        )}

        {errorMsg && (
          <div ref={errorBannerRef} tabIndex={-1} className="ms-board-feedback-banner is-error" role="alert" data-testid="create-submit-error">
            {errorMsg}
          </div>
        )}
      </form>
    </DetailShell>
  )
}
