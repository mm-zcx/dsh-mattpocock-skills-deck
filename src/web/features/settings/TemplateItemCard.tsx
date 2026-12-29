/**
 * src/web/features/settings/TemplateItemCard.tsx —— 单条动作提示词模板卡片与编辑器
 *
 * 约定：
 *   - 存在未保存草稿时在卡片头部展示醒目的「未保存」徽标；
 *   - 恢复默认（以及保存空文案清空覆盖）统一走内联二次确认条，默认聚焦「取消」，支持 Escape 取消并回焦触发按钮；
 *   - 保存或恢复失败时保留用户编辑内容，并在编辑器旁贴身提示原因。
 */

import * as React from 'react'

import { PROMPT_TEMPLATE_DATA, type PromptTemplateId } from '../../generated/prompt-data.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import { isImeComposingKeyEvent } from '../../shell/shell-parts.js'
import { extractDraftPlaceholders, getTemplateDisplayMeta, isCancelEscapeKey } from './settings-utils.js'

/** 判断按键事件是否为 Ctrl+S / Cmd+S 保存快捷键（跳过输入法组词态与 Alt/Shift 组合键）。 */
export function isSaveShortcutKey(event: {
  readonly key: string
  readonly ctrlKey?: boolean
  readonly metaKey?: boolean
  readonly altKey?: boolean
  readonly shiftKey?: boolean
  readonly isComposing?: boolean
  readonly keyCode?: number
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number }
}): boolean {
  if (isImeComposingKeyEvent(event)) return false
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false
  return event.key.toLowerCase() === 's'
}

export interface TemplateItemCardProps {
  readonly id: PromptTemplateId
  readonly locale: LocaleCode
  readonly overrideText: string | null
  readonly isExpanded: boolean
  readonly isEditing: boolean
  readonly isSaving: boolean
  readonly isDirty?: boolean
  readonly errorMessage?: string | null
  readonly draftText: string
  readonly onToggleExpand: () => void
  readonly onStartEdit: () => void
  readonly onCancelEdit: () => void
  readonly onDraftChange: (text: string) => void
  readonly onSave: () => Promise<void>
  readonly onReset: () => Promise<boolean>
}

export function TemplateItemCard({
  id,
  locale,
  overrideText,
  isExpanded,
  isEditing,
  isSaving,
  isDirty = false,
  errorMessage = null,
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
  const [confirmingReset, setConfirmingReset] = React.useState(false)
  const [resetReason, setResetReason] = React.useState<'reset' | 'empty-save'>('reset')
  const resetBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const saveBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const cancelConfirmBtnRef = React.useRef<HTMLButtonElement | null>(null)
  const restoreFocusAfterCancelRef = React.useRef(false)

  const entry = PROMPT_TEMPLATE_DATA[id]
  const meta = getTemplateDisplayMeta(id, locale)
  const defaultText = isZh ? entry.zh : entry.en
  const confirmTitleId = `tpl-reset-confirm-title-${id}`
  const confirmDescId = `tpl-reset-confirm-desc-${id}`
  const errorId = `tpl-error-${id}`
  const draftPlaceholders = React.useMemo(
    () => (isEditing ? extractDraftPlaceholders(draftText) : []),
    [isEditing, draftText],
  )

  React.useEffect(() => {
    if (confirmingReset) {
      cancelConfirmBtnRef.current?.focus?.()
    } else if (restoreFocusAfterCancelRef.current) {
      restoreFocusAfterCancelRef.current = false
      const target = resetReason === 'empty-save' ? saveBtnRef.current : resetBtnRef.current
      target?.focus?.()
    }
  }, [confirmingReset, resetReason])

  const openResetConfirm = (reason: 'reset' | 'empty-save') => {
    setResetReason(reason)
    setConfirmingReset(true)
  }

  const cancelResetConfirm = (restoreFocus: boolean) => {
    if (isSaving) return
    restoreFocusAfterCancelRef.current = restoreFocus
    setConfirmingReset(false)
  }

  const handleConfirmReset = async () => {
    if (isSaving) return
    const ok = await onReset()
    if (ok) {
      restoreFocusAfterCancelRef.current = false
      setConfirmingReset(false)
    }
  }

  const handleSaveClick = async () => {
    if (isSaving) return
    if (!draftText.trim()) {
      if (overrideText) {
        // 空草稿会清除已保存覆盖，改为弹内联二次确认防误删。
        openResetConfirm('empty-save')
      } else {
        await onSave()
      }
      return
    }
    setConfirmingReset(false)
    await onSave()
  }

  const handleConfirmKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isCancelEscapeKey(e)) {
      e.preventDefault()
      e.stopPropagation()
      cancelResetConfirm(true)
    }
  }

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!isSaveShortcutKey(e)) return
    e.preventDefault()
    void handleSaveClick()
  }

  return (
    <article className="ms-tpl-card" data-testid={`tpl-item-${id}`}>
      <div className="ms-pixel-card-hd">
        <div className="ms-tpl-title-col">
          <span className="ms-tpl-title">{meta.title}</span>
          <span className="ms-tpl-meta">
            {id} · v{entry.version}
          </span>
        </div>
        <div className="ms-tpl-card-chips">
          {isDirty && (
            <span className="ms-pixel-chip is-blocked" data-testid={`tpl-unsaved-${id}`}>
              {isZh ? '未保存' : 'Unsaved'}
            </span>
          )}
          <span className={`ms-pixel-chip ${overrideText ? 'is-triage' : 'is-ready'}`}>
            {overrideText ? (isZh ? '已覆盖' : 'Custom') : (isZh ? '默认' : 'Default')}
          </span>
        </div>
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
          aria-expanded={isEditing}
          onClick={onStartEdit}
        >
          {isEditing ? (isZh ? '正在编辑' : 'Editing') : (isZh ? '编辑覆盖' : 'Edit')}
        </button>
        {overrideText && (
          <button
            ref={resetBtnRef}
            type="button"
            className="ms-btn is-ghost"
            data-testid={`tpl-reset-${id}`}
            aria-expanded={confirmingReset && resetReason === 'reset'}
            disabled={isSaving}
            onClick={() => {
              if (confirmingReset && resetReason === 'reset') cancelResetConfirm(false)
              else openResetConfirm('reset')
            }}
          >
            {isZh ? '恢复默认' : 'Reset'}
          </button>
        )}
      </div>

      {confirmingReset && (
        <div
          className="ms-tpl-confirm"
          role="alertdialog"
          aria-labelledby={confirmTitleId}
          aria-describedby={confirmDescId}
          data-testid={`tpl-reset-confirm-box-${id}`}
          onKeyDown={handleConfirmKeyDown}
        >
          <div className="ms-tpl-confirm-title" id={confirmTitleId}>
            {resetReason === 'empty-save'
              ? (isZh ? '内容为空，确认清除当前覆盖并恢复默认？' : 'Content is empty. Reset to default template?')
              : (isZh ? '确认恢复此模板的默认文案？' : 'Confirm resetting this template to default?')}
          </div>
          <div className="ms-tpl-confirm-desc" id={confirmDescId}>
            {isZh
              ? '确认后将移除当前已保存的自定义覆盖内容，此操作无法撤销。按 Esc 可取消。'
              : 'This removes your saved custom override and cannot be undone. Press Esc to cancel.'}
          </div>
          <div className="ms-action-row ms-tpl-confirm-actions">
            <button
              type="button"
              className="ms-btn is-danger"
              data-testid={`tpl-reset-confirm-${id}`}
              aria-busy={isSaving}
              disabled={isSaving}
              onClick={() => void handleConfirmReset()}
            >
              {isSaving ? (isZh ? '恢复中…' : 'Resetting…') : (isZh ? '确认恢复默认' : 'Confirm Reset')}
            </button>
            <button
              ref={cancelConfirmBtnRef}
              type="button"
              className="ms-btn is-ghost"
              data-testid={`tpl-reset-cancel-${id}`}
              disabled={isSaving}
              onClick={() => cancelResetConfirm(true)}
            >
              {isZh ? '取消' : 'Cancel'}
            </button>
          </div>
        </div>
      )}

      {errorMessage && !isEditing && (
        <div className="ms-settings-feedback is-danger" role="alert" data-testid={`tpl-error-${id}`}>
          {errorMessage}
        </div>
      )}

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
          {draftPlaceholders.length > 0 && (
            <div
              className="ms-tpl-placeholder-chips ms-chip-row ms-settings-chips"
              role="list"
              aria-label={isZh ? '当前草稿占位符' : 'Draft placeholders'}
              data-testid={`tpl-draft-placeholders-${id}`}
            >
              {draftPlaceholders.map((name) => (
                <span key={name} className="ms-pixel-chip" role="listitem">
                  {`{${name}}`}
                </span>
              ))}
            </div>
          )}
          <textarea
            className="ms-textarea ms-tpl-textarea"
            value={draftText}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={handleTextareaKeyDown}
            aria-label={isZh ? `编辑 ${id} 模板` : `Edit ${id} template`}
            aria-invalid={errorMessage ? true : undefined}
            aria-describedby={errorMessage ? errorId : undefined}
            data-testid={`tpl-textarea-${id}`}
          />
          {errorMessage && (
            <div id={errorId} className="ms-settings-feedback is-danger" role="alert" data-testid={`tpl-error-${id}`}>
              {errorMessage}
            </div>
          )}
          <div className="ms-action-row ms-tpl-editor-actions">
            <button
              ref={saveBtnRef}
              type="button"
              className="ms-btn is-primary"
              data-testid={`tpl-save-${id}`}
              aria-busy={isSaving}
              disabled={isSaving}
              onClick={() => void handleSaveClick()}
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
              onClick={() => {
                setConfirmingReset(false)
                onCancelEdit()
              }}
            >
              {isZh ? '取消' : 'Cancel'}
            </button>
          </div>
        </div>
      )}
    </article>
  )
}
