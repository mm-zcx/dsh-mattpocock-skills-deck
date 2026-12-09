/**
 * src/web/features/settings/TemplatesSection.tsx —— 动作提示词模板分组过滤与列表容器
 */

import * as React from 'react'

import { PROMPT_TEMPLATE_DATA, type PromptTemplateId } from '../../generated/prompt-data.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import {
  extractTemplatesMap,
  getOrderedTemplateIds,
  getTemplateDisplayMeta,
  resolveTemplateOverride,
  type TemplateFamilyFilter,
} from './settings-utils.js'
import { TemplateItemCard } from './TemplateItemCard.js'

export interface TemplatesSectionProps {
  readonly locale: LocaleCode
  readonly settings: Record<string, unknown> | null
  readonly savingId: string | null
  readonly onSaveTemplate: (id: PromptTemplateId, nextText: string) => Promise<boolean>
  readonly onResetTemplate: (id: PromptTemplateId) => Promise<boolean>
}

const INPUT_STYLE: React.CSSProperties = {
  width: '100%',
  minWidth: 0,
  height: 28,
  padding: '0 8px',
  borderRadius: 6,
  border: '1px solid var(--ms-card-border)',
  background: 'var(--ms-bg)',
  color: 'var(--ms-fg)',
  fontFamily: 'var(--ms-font-sans)',
  fontSize: 12,
}

export function TemplatesSection({
  locale,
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
  const [draftText, setDraftText] = React.useState('')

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

  const openEditor = (id: PromptTemplateId) => {
    const entry = PROMPT_TEMPLATE_DATA[id]
    const currentOverride = resolveTemplateOverride(overrides, id)
    setExpandedId(id)
    setEditingId(id)
    setDraftText(currentOverride ?? (isZh ? entry.zh : entry.en))
  }

  const handleSave = async (id: PromptTemplateId) => {
    if (!draftText.trim()) {
      if (await onResetTemplate(id)) setEditingId(null)
      return
    }
    if (await onSaveTemplate(id, draftText)) setEditingId(null)
  }

  const handleReset = async (id: PromptTemplateId) => {
    if (await onResetTemplate(id)) {
      const entry = PROMPT_TEMPLATE_DATA[id]
      setDraftText(isZh ? entry.zh : entry.en)
      setEditingId(null)
    }
  }

  return (
    <section
      className="ms-pixel-card"
      aria-label={isZh ? '动作提示词模板' : 'Action Prompt Templates'}
      data-testid="prompt-templates-section"
    >
      <div className="ms-pixel-card-hd">
        <span className="ms-pixel-badge is-map">
          {isZh ? '动作提示词模板' : 'Action Prompt Templates'}
        </span>
        <span className="ms-pixel-num">{visibleIds.length}/{allIds.length}</span>
      </div>

      <p className="ms-muted-text" style={{ margin: '2px 0' }}>
        {isZh
          ? `默认文案随语言（${locale.toUpperCase()}）即时切换，保存覆盖后持久化至本机 settings.yaml。`
          : `Defaults follow current locale (${locale.toUpperCase()}); saved overrides persist to local settings.yaml.`}
      </p>

      <div className="ms-action-row" role="group" aria-label={isZh ? '模板分组筛选' : 'Template filter'}>
        <button
          type="button"
          className={`ms-btn ${familyFilter === 'actions' ? 'is-active' : ''}`}
          data-testid="tpl-filter-actions"
          aria-pressed={familyFilter === 'actions'}
          onClick={() => setFamilyFilter('actions')}
        >
          {isZh ? '核心动作模板' : 'Core Actions'}
        </button>
        <button
          type="button"
          className={`ms-btn ${familyFilter === 'all' ? 'is-active' : ''}`}
          data-testid="tpl-filter-all"
          aria-pressed={familyFilter === 'all'}
          onClick={() => setFamilyFilter('all')}
        >
          {isZh ? '全部模板' : 'All Templates'}
        </button>
      </div>

      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={isZh ? '搜索模板 ID 或名称（如 tpl.diagnose）…' : 'Filter by template ID or name…'}
        aria-label={isZh ? '搜索模板' : 'Search templates'}
        data-testid="template-filter-input"
        style={INPUT_STYLE}
      />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
        {visibleIds.map((id) => (
          <TemplateItemCard
            key={id}
            id={id}
            locale={locale}
            overrideText={resolveTemplateOverride(overrides, id)}
            isExpanded={expandedId === id}
            isEditing={editingId === id}
            isSaving={savingId === id}
            draftText={draftText}
            onToggleExpand={() => setExpandedId((prev) => (prev === id ? null : id))}
            onStartEdit={() => openEditor(id)}
            onCancelEdit={() => setEditingId(null)}
            onDraftChange={setDraftText}
            onSave={() => handleSave(id)}
            onReset={() => handleReset(id)}
          />
        ))}
        {visibleIds.length === 0 && (
          <div className="ms-muted-text" data-testid="tpl-empty-filter">
            {isZh ? '没有匹配的动作模板。' : 'No matching templates.'}
          </div>
        )}
      </div>
    </section>
  )
}
