/**
 * src/web/features/settings/TemplateItemCard.tsx —— 单条动作提示词模板卡片与编辑器
 */

import * as React from 'react'

import { PROMPT_TEMPLATE_DATA, type PromptTemplateId } from '../../generated/prompt-data.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import { getTemplateDisplayMeta } from './settings-utils.js'

export interface TemplateItemCardProps {
  readonly id: PromptTemplateId
  readonly locale: LocaleCode
  readonly overrideText: string | null
  readonly isExpanded: boolean
  readonly isEditing: boolean
  readonly isSaving: boolean
  readonly draftText: string
  readonly onToggleExpand: () => void
  readonly onStartEdit: () => void
  readonly onCancelEdit: () => void
  readonly onDraftChange: (text: string) => void
  readonly onSave: () => Promise<void>
  readonly onReset: () => Promise<void>
}

const TEXTAREA_STYLE: React.CSSProperties = {
  width: '100%',
  minWidth: 0,
  minHeight: 112,
  padding: 8,
  borderRadius: 6,
  border: '1px solid var(--ms-card-border)',
  background: 'var(--ms-bg)',
  color: 'var(--ms-fg)',
  fontFamily: 'var(--ms-font-mono)',
  fontSize: 11.5,
  lineHeight: 1.45,
  resize: 'vertical',
}

const PREVIEW_BOX_STYLE: React.CSSProperties = {
  marginTop: 6,
  padding: 7,
  borderRadius: 6,
  border: '1px solid var(--ms-border)',
  background: 'var(--ms-muted)',
  color: 'var(--ms-fg)',
  fontFamily: 'var(--ms-font-mono)',
  fontSize: 11,
  lineHeight: 1.45,
  maxHeight: 160,
  overflowY: 'auto',
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
}

export function TemplateItemCard({
  id,
  locale,
  overrideText,
  isExpanded,
  isEditing,
  isSaving,
  draftText,
  onToggleExpand,
  onStartEdit,
  onCancelEdit,
  onDraftChange,
  onSave,
  onReset,
}: TemplateItemCardProps) {
  const isZh = locale === 'zh'
  const [showDefaultOnly, setShowDefaultOnly] = React.useState(false)
  const entry = PROMPT_TEMPLATE_DATA[id]
  const meta = getTemplateDisplayMeta(id, locale)
  const defaultText = isZh ? entry.zh : entry.en

  return (
    <article
      data-testid={`tpl-item-${id}`}
      style={{
        padding: 8,
        borderRadius: 6,
        border: '1px solid var(--ms-card-border)',
        background: 'var(--ms-bg)',
      }}
    >
      <div className="ms-pixel-card-hd">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>{meta.title}</span>
          <span style={{ fontSize: 11, fontFamily: 'var(--ms-font-mono)', color: 'var(--ms-muted-fg)' }}>
            {id} · v{entry.version}
          </span>
        </div>
        <span className={`ms-pixel-chip ${overrideText ? 'is-triage' : 'is-ready'}`}>
          {overrideText ? (isZh ? '已覆盖' : 'Custom') : (isZh ? '默认' : 'Default')}
        </span>
      </div>

      {entry.placeholders.length > 0 && (
        <div style={{ marginTop: 4, fontSize: 11, color: 'var(--ms-muted-fg)', wordBreak: 'break-all' }}>
          {isZh ? '占位符：' : 'Vars: '}
          {entry.placeholders.map((p) => `{${p}}`).join(', ')}
        </div>
      )}

      <div className="ms-action-row">
        <button
          type="button"
          className="ms-btn"
          data-testid={`tpl-preview-${id}`}
          aria-expanded={isExpanded}
          onClick={() => {
            setShowDefaultOnly(false)
            onToggleExpand()
          }}
        >
          {isExpanded ? (isZh ? '收起预览' : 'Hide') : (isZh ? '查看文案' : 'Preview')}
        </button>
        <button
          type="button"
          className="ms-btn is-active"
          data-testid={`tpl-edit-${id}`}
          onClick={onStartEdit}
        >
          {isZh ? '编辑覆盖' : 'Edit'}
        </button>
        {overrideText && (
          <button
            type="button"
            className="ms-btn"
            data-testid={`tpl-reset-${id}`}
            disabled={isSaving}
            onClick={() => void onReset()}
          >
            {isZh ? '恢复默认' : 'Reset'}
          </button>
        )}
      </div>

      {isExpanded && !isEditing && (
        <div>
          {overrideText && (
            <div className="ms-action-row">
              <button
                type="button"
                className="ms-btn"
                data-testid={`tpl-toggle-default-${id}`}
                onClick={() => setShowDefaultOnly((prev) => !prev)}
              >
                {showDefaultOnly
                  ? (isZh ? '查看已保存覆盖' : 'Show Saved Override')
                  : (isZh ? `查看${locale.toUpperCase()}默认文案` : `Show ${locale.toUpperCase()} Default`)}
              </button>
            </div>
          )}
          <pre style={PREVIEW_BOX_STYLE} data-testid={`tpl-preview-body-${id}`}>
            {overrideText && !showDefaultOnly ? overrideText : defaultText}
          </pre>
        </div>
      )}

      {isEditing && (
        <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <textarea
            value={draftText}
            onChange={(e) => onDraftChange(e.target.value)}
            aria-label={isZh ? `编辑 ${id} 模板` : `Edit ${id} template`}
            data-testid={`tpl-textarea-${id}`}
            style={TEXTAREA_STYLE}
          />
          <div className="ms-action-row" style={{ marginTop: 0 }}>
            <button
              type="button"
              className="ms-btn is-active"
              data-testid={`tpl-save-${id}`}
              disabled={isSaving}
              onClick={() => void onSave()}
            >
              {isSaving ? (isZh ? '保存中…' : 'Saving…') : (isZh ? '保存覆盖' : 'Save Override')}
            </button>
            <button
              type="button"
              className="ms-btn"
              data-testid={`tpl-fill-default-${id}`}
              disabled={isSaving}
              onClick={() => onDraftChange(defaultText)}
            >
              {isZh ? '填入默认文案' : 'Fill Default'}
            </button>
            <button
              type="button"
              className="ms-btn"
              data-testid={`tpl-cancel-${id}`}
              disabled={isSaving}
              onClick={onCancelEdit}
            >
              {isZh ? '取消' : 'Cancel'}
            </button>
          </div>
        </div>
      )}
    </article>
  )
}
