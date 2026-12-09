/**
 * src/web/shell/i18n.ts —— 基于 YAML 生成 ESM 模块的国际化取词与提示词渲染器
 *
 * 单一真源约定（spec.md §1）：
 *   1. 直接静态导入 src/web/generated/locale-data.ts 与 src/web/generated/prompt-data.ts，
 *      零硬编码文案副本；
 *   2. 安全回退链完全由 config/languages.yaml 派生的 LANG_CONFIG / LANGUAGES_YAML 计算，
 *      不写死特定语种回退路径。
 */

import {
  LANG_CONFIG,
  LOCALE_COPY,
  LOCALE_LANGS,
  type LocaleKey,
  type LocaleLang,
} from '../generated/locale-data.js'
import {
  LANGUAGES_YAML,
  PROMPT_FRAGMENT_DATA,
  PROMPT_TEMPLATE_DATA,
  type PromptFragmentShape,
  type PromptTemplateEntry,
  type PromptTemplateId,
} from '../generated/prompt-data.js'
import type { LocaleCode } from '../inline/shared-prefs.js'

export type { LocaleKey, LocaleLang, PromptTemplateEntry, PromptTemplateId }

export type TemplateVars = Readonly<Record<string, string | number | boolean | null | undefined>>

export type TranslateFn = (key: LocaleKey | string, vars?: TemplateVars) => string
export type RenderPromptFn = (templateId: PromptTemplateId, vars?: TemplateVars) => string

interface FallbackLangConfig {
  readonly default: string
  readonly languages: Readonly<Record<string, { readonly fallback: ReadonlyArray<string> }>>
}

/** 按 LANGUAGES_YAML / LANG_CONFIG 构建去重、防环的安全语言回退链。 */
export function buildLanguageFallbackChain(
  locale: string | null | undefined,
  cfg: FallbackLangConfig = LANGUAGES_YAML,
): string[] {
  const out: string[] = []
  const pushUnique = (id: string): void => {
    if (id && !out.includes(id)) out.push(id)
  }

  const languages = cfg?.languages || {}
  const defaultId = typeof cfg?.default === 'string' && cfg.default ? cfg.default : 'zh'
  const raw = typeof locale === 'string' ? locale.trim().toLowerCase() : ''
  const primary = raw.split('-')[0]

  let cursor = primary && languages[primary] ? primary : (raw && languages[raw] ? raw : defaultId)
  const visited = new Set<string>()

  while (cursor && !visited.has(cursor)) {
    visited.add(cursor)
    pushUnique(cursor)
    const entry = languages[cursor]
    const fb = entry && Array.isArray(entry.fallback) ? entry.fallback : []
    cursor = fb.length > 0 && typeof fb[0] === 'string' && fb[0] ? fb[0] : ''
  }

  pushUnique(defaultId)
  for (const lang of LOCALE_LANGS) {
    pushUnique(lang)
  }
  return out
}

function interpolatePlaceholders(template: string, vars?: TemplateVars): string {
  if (!vars) return template
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) return match
    const val = vars[name]
    return val === undefined || val === null ? '' : String(val)
  })
}

/** 按指定语言与回退链读取中央词表并渲染 `{name}` 占位符。 */
export function tr(
  locale: LocaleCode | string,
  key: LocaleKey | string,
  vars?: TemplateVars,
): string {
  const chain = buildLanguageFallbackChain(locale, LANG_CONFIG)
  for (const lang of chain) {
    const dict = (LOCALE_COPY as Record<string, Readonly<Record<string, string>>>)[lang]
    if (dict && Object.prototype.hasOwnProperty.call(dict, key)) {
      const raw = dict[key]
      if (typeof raw === 'string') {
        return interpolatePlaceholders(raw, vars)
      }
    }
  }
  return String(key)
}

/** 按指定语言与 LANGUAGES_YAML 回退链渲染中央提示词模板并替换占位符。 */
export function renderPrompt(
  locale: LocaleCode | string,
  templateId: PromptTemplateId,
  vars?: TemplateVars,
): string {
  const entry = (PROMPT_TEMPLATE_DATA as Record<string, PromptTemplateEntry>)[templateId]
  if (!entry) return ''

  const chain = buildLanguageFallbackChain(locale, LANGUAGES_YAML)
  let raw = ''
  for (const lang of chain) {
    const candidate = (entry as unknown as Record<string, unknown>)[lang]
    if (typeof candidate === 'string' && candidate.length > 0) {
      raw = candidate
      break
    }
  }
  if (!raw) {
    raw = entry.zh || entry.en || ''
  }
  return interpolatePlaceholders(raw, vars)
}

export function getPromptEntry(templateId: PromptTemplateId): PromptTemplateEntry | null {
  return (PROMPT_TEMPLATE_DATA as Record<string, PromptTemplateEntry>)[templateId] ?? null
}

export function getPromptFragment(
  fragmentId: string,
  locale: LocaleCode | string,
): string {
  const frag = (PROMPT_FRAGMENT_DATA as Record<string, PromptFragmentShape>)[fragmentId]
  if (!frag) return ''
  const chain = buildLanguageFallbackChain(locale, LANGUAGES_YAML)
  for (const lang of chain) {
    const text = (frag as unknown as Record<string, unknown>)[lang]
    if (typeof text === 'string' && text.length > 0) return text
  }
  return frag.zh || frag.en || ''
}

export function getSupportedLocales(): ReadonlyArray<LocaleLang> {
  return LOCALE_LANGS
}

export function createTranslator(locale: LocaleCode): {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly renderPrompt: RenderPromptFn
} {
  return {
    locale,
    tr: (key, vars) => tr(locale, key, vars),
    renderPrompt: (templateId, vars) => renderPrompt(locale, templateId, vars),
  }
}
