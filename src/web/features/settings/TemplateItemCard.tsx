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
    <article className="ms-tpl-card" data-testid={`tpl-item-${id}`}>
      <div className="ms-pixel-card-hd">
        <div className="ms-tpl-title-col">
          <span className="ms-tpl-title">{meta.title}</span>
          <span className="ms-tpl-meta">
            {id} · v{entry.version}
          </span>
        </div>
        <span className={`ms-pixel-chip ${overrideText ? 'is-triage' : 'is-ready'}`}>
          {overrideText ? (isZh ? '已覆盖' : 'Custom') : (isZh ? '默认' : 'Default')}
        </span>
      </div>

      {entry.placeholders.length > 0 && (
        <div className="ms-tpl-vars">
          {isZh ? '占位符：' : 'Vars: '}
          {entry.placeholders.map((p) => `{${p}}`).join(', ')}
        </div>
      )}

      <div className="ms-action-row">
        <button
          type="button"
          className="ms-btn is-ghost"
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
          className="ms-btn"
          data-testid={`tpl-edit-${id}`}
          onClick={onStartEdit}
        >
          {isZh ? '编辑覆盖' : 'Edit'}
        </button>
        {overrideText && (
          <button
            type="button"
            className="ms-btn is-ghost"
            data-testid={`tpl-reset-${id}`}
            disabled={isSaving}
            onClick={() => void onReset()}
          >
            {isZh ? '恢复默认' : 'Reset'}
          </button>
        )}
      </div>

      {isExpanded && !isEditing && (
        <div className="ms-tpl-preview-wrap">
          {overrideText && (
            <div className="ms-action-row">
              <button
                type="button"
                className="ms-btn is-ghost"
                data-testid={`tpl-toggle-default-${id}`}
                onClick={() => setShowDefaultOnly((prev) => !prev)}
              >
                {showDefaultOnly
                  ? (isZh ? '查看已保存覆盖' : 'Show Saved Override')
                  : (isZh ? `查看${locale.toUpperCase()}默认文案` : `Show ${locale.toUpperCase()} Default`)}
              </button>
            </div>
          )}
          <pre className="ms-tpl-preview" data-testid={`tpl-preview-body-${id}`}>
            {overrideText && !showDefaultOnly ? overrideText : defaultText}
          </pre>
        </div>
      )}

      {isEditing && (
        <div className="ms-tpl-editor">
          <textarea
            className="ms-textarea ms-tpl-textarea"
            value={draftText}
            onChange={(e) => onDraftChange(e.target.value)}
            aria-label={isZh ? `编辑 ${id} 模板` : `Edit ${id} template`}
            data-testid={`tpl-textarea-${id}`}
          />
          <div className="ms-action-row ms-tpl-editor-actions">
            <button
              type="button"
              className="ms-btn is-primary"
              data-testid={`tpl-save-${id}`}
              disabled={isSaving}
              onClick={() => void onSave()}
            >
              {isSaving ? (isZh ? '保存中…' : 'Saving…') : (isZh ? '保存覆盖' : 'Save Override')}
            </button>
            <button
              type="button"
              className="ms-btn is-ghost"
              data-testid={`tpl-fill-default-${id}`}
              disabled={isSaving}
              onClick={() => onDraftChange(defaultText)}
            >
              {isZh ? '填入默认文案' : 'Fill Default'}
            </button>
            <button
              type="button"
              className="ms-btn is-ghost"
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
