/**
 * src/web/features/settings/TemplatesSection.tsx —— 动作提示词模板分组过滤与列表容器
 *
 * 约定：
 *   - 按模板 ID 独立维护草稿与打开编辑时的基线文案，切换编辑项或筛选条件不会静默丢弃未保存改动；
 *   - 模板保存或恢复失败时保留草稿并把错误贴身传回对应卡片展示。
 */

import * as React from 'react'

import { PROMPT_TEMPLATE_DATA, type PromptTemplateId } from '../../generated/prompt-data.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import {
  extractTemplatesMap,
  getOrderedTemplateIds,
  getTemplateDisplayMeta,
  isTemplateDraftDirty,
  resolveTemplateOverride,
  type TemplateFamilyFilter,
} from './settings-utils.js'
import { TemplateItemCard } from './TemplateItemCard.js'
import type { TemplateActionResult } from './useSettingsController.js'

interface TemplateDraftEntry {
  readonly text: string
  readonly baseline: string
}

export interface TemplatesSectionProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly settings: Record<string, unknown> | null
  readonly savingId: string | null
  readonly onSaveTemplate: (id: PromptTemplateId, nextText: string) => Promise<TemplateActionResult>
  readonly onResetTemplate: (id: PromptTemplateId) => Promise<TemplateActionResult>
}

export function TemplatesSection({
  locale,
  tr,
  settings,
  savingId,
  onSaveTemplate,
  onResetTemplate,
}: TemplatesSectionProps) {
  const isZh = locale === 'zh'
  const [familyFilter, setFamilyFilter] = React.useState<TemplateFamilyFilter>('actions')
  const [query, setQuery] = React.useState('')
  const [expandedId, setExpandedId] = React.useState<PromptTemplateId | null>(null)
  const [editingId, setEditingId] = React.useState<PromptTemplateId | null>(null)
  const [drafts, setDrafts] = React.useState<Readonly<Record<string, TemplateDraftEntry>>>({})
  const [itemErrors, setItemErrors] = React.useState<Readonly<Record<string, string>>>({})

  const overrides = React.useMemo(() => extractTemplatesMap(settings), [settings])
  const allIds = React.useMemo(() => getOrderedTemplateIds(), [])

  const visibleIds = React.useMemo(() => {
    const q = query.trim().toLowerCase()
    return allIds.filter((id) => {
      const meta = getTemplateDisplayMeta(id, locale)
      if (familyFilter === 'actions' && meta.family !== 'actions') return false
      if (!q) return true
      return id.toLowerCase().includes(q) || meta.title.toLowerCase().includes(q)
    })
  }, [allIds, familyFilter, locale, query])

  const unsavedCount = React.useMemo(
    () => Object.values(drafts).filter((d) => isTemplateDraftDirty(d.text, d.baseline)).length,
    [drafts],
  )

  const clearDraft = (id: PromptTemplateId) => {
    setDrafts((prev) => {
      if (!Object.prototype.hasOwnProperty.call(prev, id)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const setItemError = (id: PromptTemplateId, msg: string | null) => {
    setItemErrors((prev) => {
      if (!msg && !Object.prototype.hasOwnProperty.call(prev, id)) return prev
      const next = { ...prev }
      if (msg) next[id] = msg
      else delete next[id]
      return next
    })
  }

  const openEditor = (id: PromptTemplateId) => {
    const entry = PROMPT_TEMPLATE_DATA[id]
    const currentOverride = resolveTemplateOverride(overrides, id)
    const initial = currentOverride ?? (isZh ? entry.zh : entry.en)
    setExpandedId(id)
    setEditingId(id)
    setDrafts((prev) => (
      Object.prototype.hasOwnProperty.call(prev, id)
        ? prev
        : { ...prev, [id]: { text: initial, baseline: initial } }
    ))
  }

  const handleDraftChange = (id: PromptTemplateId, nextText: string) => {
    const entry = PROMPT_TEMPLATE_DATA[id]
    const currentOverride = resolveTemplateOverride(overrides, id)
    const fallbackBaseline = currentOverride ?? (isZh ? entry.zh : entry.en)
    setItemError(id, null)
    setDrafts((prev) => ({
      ...prev,
      [id]: {
        text: nextText,
        baseline: prev[id]?.baseline ?? fallbackBaseline,
      },
    }))
  }

  const handleCancelEdit = (id: PromptTemplateId) => {
    clearDraft(id)
    setItemError(id, null)
    setEditingId((prev) => (prev === id ? null : prev))
  }

  const handleSave = async (id: PromptTemplateId) => {
    const entry = PROMPT_TEMPLATE_DATA[id]
    const currentOverride = resolveTemplateOverride(overrides, id)
    const draft = drafts[id]
    const nextText = draft ? draft.text : (currentOverride ?? (isZh ? entry.zh : entry.en))
    if (!nextText.trim() && !currentOverride) {
      setItemError(id, isZh ? '请输入非空模板文案后再保存。' : 'Please enter non-empty template text before saving.')
      return
    }
    setItemError(id, null)
    const res = await onSaveTemplate(id, nextText)
    if (res.ok) {
      clearDraft(id)
      setEditingId((prev) => (prev === id ? null : prev))
    } else if (res.error) {
      setItemError(id, res.error)
    }
  }

  const handleReset = async (id: PromptTemplateId): Promise<boolean> => {
    setItemError(id, null)
    const res = await onResetTemplate(id)
    if (res.ok) {
      clearDraft(id)
      setEditingId((prev) => (prev === id ? null : prev))
      return true
    }
    if (res.error) {
      setItemError(id, res.error)
    }
    return false
  }

  return (
    <section
      className="ms-pixel-card"
      aria-label={tr('cfg.templatesTitle')}
      data-testid="prompt-templates-section"
    >
      <div className="ms-pixel-card-hd">
        <span className="ms-pixel-badge is-map">{tr('cfg.templatesTitle')}</span>
        <div className="ms-settings-hd-trailing">
          {unsavedCount > 0 && (
            <span className="ms-pixel-chip is-blocked" data-testid="tpl-unsaved-count">
              {isZh ? `${unsavedCount} 项未保存` : `${unsavedCount} unsaved`}
            </span>
          )}
          <span className="ms-pixel-num">{visibleIds.length}/{allIds.length}</span>
        </div>
      </div>

      <p className="ms-muted-text ms-settings-desc">
        {isZh
          ? `默认文案随语言（${locale.toUpperCase()}）即时切换，保存覆盖后持久化至本机 settings.yaml。`
          : `Defaults follow current locale (${locale.toUpperCase()}); saved overrides persist to local settings.yaml.`}
      </p>

      <div className="ms-tpl-toolbar">
        <div className="ms-segmented-group" role="group" aria-label={isZh ? '模板分组筛选' : 'Template filter'}>
          <button
            type="button"
            className={`ms-seg-btn ${familyFilter === 'actions' ? 'is-active' : ''}`}
            data-testid="tpl-filter-actions"
            aria-pressed={familyFilter === 'actions'}
            onClick={() => setFamilyFilter('actions')}
          >
            {isZh ? '核心动作模板' : 'Core Actions'}
          </button>
          <button
            type="button"
            className={`ms-seg-btn ${familyFilter === 'all' ? 'is-active' : ''}`}
            data-testid="tpl-filter-all"
            aria-pressed={familyFilter === 'all'}
            onClick={() => setFamilyFilter('all')}
          >
            {isZh ? '全部模板' : 'All Templates'}
          </button>
        </div>

        <input
          type="search"
          className="ms-path-input ms-tpl-search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={isZh ? '搜索模板 ID 或名称（如 tpl.diagnose）…' : 'Filter by template ID or name…'}
          aria-label={isZh ? '搜索模板' : 'Search templates'}
          data-testid="template-filter-input"
        />
      </div>

      <div className="ms-tpl-list">
        {visibleIds.map((id) => {
          const overrideText = resolveTemplateOverride(overrides, id)
          const draft = drafts[id]
          const entry = PROMPT_TEMPLATE_DATA[id]
          const defaultText = isZh ? entry.zh : entry.en
          const isDirty = draft ? isTemplateDraftDirty(draft.text, draft.baseline) : false
          return (
            <TemplateItemCard
              key={id}
              id={id}
              locale={locale}
              overrideText={overrideText}
              isExpanded={expandedId === id}
              isEditing={editingId === id}
              isSaving={savingId === id}
              isDirty={isDirty}
              errorMessage={itemErrors[id] ?? null}
              draftText={draft ? draft.text : (overrideText ?? defaultText)}
              onToggleExpand={() => setExpandedId((prev) => (prev === id ? null : id))}
              onStartEdit={() => openEditor(id)}
              onCancelEdit={() => handleCancelEdit(id)}
              onDraftChange={(text) => handleDraftChange(id, text)}
              onSave={() => handleSave(id)}
              onReset={() => handleReset(id)}
            />
          )
        })}
        {visibleIds.length === 0 && (
          <div className="ms-muted-text" data-testid="tpl-empty-filter">
            {isZh ? '没有匹配的动作模板。' : 'No matching templates.'}
          </div>
        )}
      </div>
    </section>
  )
}
