/**
 * src/web/features/board/CreateTicketForm.tsx —— 全页新建工单向导（吸顶返回栏 + 自然单层滚动 + 吸底提交栏）
 */

import * as React from 'react'

import type { WebApiClient } from '../../api/client.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import { DetailShell } from '../../shared/DetailShell.js'
import type { TranslateFn } from '../../shell/i18n.js'
import type { SyncController } from '../../state/sync-controller.js'
import { isStaleOrAbortedBoardResult } from './board-model.js'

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

const TYPE_LABELS_RESERVED = new Set([
  'wayfinder:map',
  'wayfinder:research',
  'wayfinder:prototype',
  'wayfinder:grilling',
  'wayfinder:task',
  'bug',
])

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
  const [errorMsg, setErrorMsg] = React.useState('')

  const handleChangeKind = (nextKind: CreateWizardKind) => {
    setKind(nextKind)
    if (nextKind === 'spec') setScopeKind('feature')
    else if (nextKind === 'map') setScopeKind('effort')
    if (nextKind === 'map' || nextKind === 'spec') setParentKey('')
  }

  const toggleSuggestedLabel = (lbl: string) => {
    const parts = labelsText.split(',').map((s) => s.trim()).filter(Boolean)
    const exists = parts.some((p) => p.toLowerCase() === lbl.toLowerCase())
    const next = exists
      ? parts.filter((p) => p.toLowerCase() !== lbl.toLowerCase())
      : [...parts, lbl]
    setLabelsText(next.join(', '))
  }

  const handleSubmit = async () => {
    const cleanTitle = title.trim()
    if (!cleanTitle || submitting) {
      if (!cleanTitle) {
        setErrorMsg(locale === 'zh' ? '请填写工单标题' : 'Ticket title is required')
      }
      return
    }

    setSubmitting(true)
    setErrorMsg('')
    try {
      const parsedLabels = labelsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .filter((s) => (kind === 'issue' ? true : !TYPE_LABELS_RESERVED.has(s.toLowerCase())))

      const cleanScope = scopeValue.trim()
      const cleanParent = (kind === 'issue' || kind === 'bug') ? parentKey.trim() : ''

      const res = await api.call(
        '/api/v1/tickets.create',
        {
          cwd: activeCwd,
          kind,
          title: cleanTitle,
          ...(body.trim() ? { body } : {}),
          ...(parsedLabels.length > 0 ? { labels: parsedLabels } : {}),
          ...(cleanParent ? { parentKey: cleanParent } : {}),
          ...(cleanScope ? (scopeKind === 'feature' ? { feature: cleanScope } : { effort: cleanScope }) : {}),
        },
        { epoch: api.getSwitchEpoch(), workspaceScoped: true, domain: 'ticket-create' },
      )

      if (!res.ok) {
        if (!isStaleOrAbortedBoardResult(res)) {
          setErrorMsg(res.error.message)
          flashToast(res.error.message)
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
      setSubmitting(false)
    }
  }

  const kindOptions: ReadonlyArray<{ readonly id: CreateWizardKind; readonly label: string }> = [
    { id: 'issue', label: tr('type.issue') },
    { id: 'bug', label: tr('nav.bug') },
    { id: 'spec', label: tr('type.spec') },
    { id: 'map', label: tr('type.map') },
  ]

  return (
    <DetailShell
      as="section"
      className="ms-board-subview"
      testId="create-ticket-form"
      backTestId="create-cancel-btn"
      backLabel={`← ${tr('list.back')}`}
      onBack={onCancel}
      headerLeading={
        <span className="ms-pixel-badge is-spec">
          {locale === 'zh' ? '新建工单' : 'New Ticket'}
        </span>
      }
      footer={
        <>
          <button type="button" className="ms-btn" onClick={onCancel}>
            {tr('switch.cancel')}
          </button>
          <button
            type="button"
            className="ms-btn is-primary"
            data-testid="create-submit-btn"
            disabled={submitting || !title.trim()}
            onClick={() => void handleSubmit()}
          >
            {submitting ? tr('panel.submitting') : tr('env.formSubmit')}
          </button>
        </>
      }
    >
      <form
        className="ms-board-form"
        onSubmit={(e) => {
          e.preventDefault()
          void handleSubmit()
        }}
      >
        <div
          className="ms-segmented-group"
          role="group"
          aria-label={tr('create.kindGroupAria')}
        >
          {kindOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`ms-seg-btn ${kind === opt.id ? 'is-active' : ''}`}
              data-testid={`create-kind-${opt.id}`}
              aria-pressed={kind === opt.id}
              onClick={() => handleChangeKind(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <input
          type="text"
          className="ms-path-input"
          data-testid="create-title-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={locale === 'zh' ? '输入标题（必填）…' : 'Enter title (required)…'}
        />

        <textarea
          rows={5}
          className="ms-textarea"
          data-testid="create-body-input"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={locale === 'zh' ? '输入正文描述（支持 Markdown，可选）…' : 'Enter description (Markdown supported, optional)…'}
        />

        <div className="ms-board-form-row">
          <input
            type="text"
            className="ms-path-input"
            data-testid="create-labels-input"
            value={labelsText}
            onChange={(e) => setLabelsText(e.target.value)}
            placeholder={locale === 'zh' ? '可选标签，逗号分隔（如 ready-for-agent）' : 'Optional labels, comma-separated'}
          />
          {availableLabels.slice(0, 5).map((lbl) => (
            <button
              key={lbl}
              type="button"
              className="ms-pixel-chip ms-board-label-chip"
              onClick={() => toggleSuggestedLabel(lbl)}
            >
              +{lbl}
            </button>
          ))}
        </div>

        <div className="ms-board-form-row">
          <select
            className="ms-ws-select ms-board-scope-select"
            data-testid="create-scope-kind-select"
            aria-label={tr('create.scopeTypeAria')}
            value={scopeKind}
            onChange={(e) => setScopeKind(e.target.value as CreateScopeKind)}
          >
            <option value="effort">{tr('create.scopeEffort')}</option>
            <option value="feature">{tr('create.scopeFeature')}</option>
          </select>
          <input
            type="text"
            className="ms-path-input"
            data-testid="create-scope-input"
            value={scopeValue}
            onChange={(e) => setScopeValue(e.target.value)}
            placeholder={tr(scopeKind === 'feature' ? 'create.scopeFeaturePlaceholder' : 'create.scopeEffortPlaceholder')}
          />
        </div>

        {(kind === 'issue' || kind === 'bug') && containers.length > 0 && (
          <select
            className="ms-ws-select"
            data-testid="create-parent-select"
            aria-label={locale === 'zh' ? '所属父容器' : 'Parent container'}
            value={parentKey}
            onChange={(e) => setParentKey(e.target.value)}
          >
            <option value="">{locale === 'zh' ? '不挂靠父容器（独立票）' : 'No parent container'}</option>
            {containers.map((c) => (
              <option key={`${c.effortId}:${c.key}`} value={c.key}>
                #{c.key} {c.title} ({c.kind})
              </option>
            ))}
          </select>
        )}

        {errorMsg && (
          <div className="ms-error-card ms-board-inline-alert" role="alert">
            {errorMsg}
          </div>
        )}
      </form>
    </DetailShell>
  )
}
