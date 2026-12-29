/**
 * src/web/features/settings/settings-utils.ts —— 设置、动作模板与诊断日志辅助工具
 *
 * 严格保持纯前端浏览器侧实现：零 Node 内置模块、零 localStorage、仅使用可剥离 TypeScript。
 */

import { PROMPT_TEMPLATE_DATA, type PromptTemplateId } from '../../generated/prompt-data.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'

export type TemplateFamilyFilter = 'actions' | 'all'

export interface TemplateMetaInfo {
  readonly id: PromptTemplateId
  readonly family: 'actions' | 'map' | 'creation' | 'workspace'
  readonly zhLabel: string
  readonly enLabel: string
}

const TEMPLATE_META_LIST: ReadonlyArray<TemplateMetaInfo> = [
  { id: 'tpl.diagnose', family: 'actions', zhLabel: '诊断动作', enLabel: 'Diagnose action' },
  { id: 'tpl.fix', family: 'actions', zhLabel: '修复动作', enLabel: 'Fix action' },
  { id: 'tpl.implement', family: 'actions', zhLabel: '实施动作', enLabel: 'Implement action' },
  { id: 'tpl.discuss', family: 'actions', zhLabel: '讨论动作', enLabel: 'Discuss action' },
  { id: 'tpl.research', family: 'actions', zhLabel: '研究动作', enLabel: 'Research action' },
  { id: 'tpl.prototype', family: 'actions', zhLabel: '原型动作', enLabel: 'Prototype action' },
  { id: 'tpl.execute', family: 'actions', zhLabel: '执行动作', enLabel: 'Execute action' },
  { id: 'tpl.takeover', family: 'actions', zhLabel: '接手动作', enLabel: 'Takeover action' },
  { id: 'tpl.supplement', family: 'actions', zhLabel: '补充动作', enLabel: 'Supplement action' },
  { id: 'tpl.handoff1', family: 'actions', zhLabel: '生成交接文档', enLabel: 'Create handoff' },
  { id: 'tpl.handoff2', family: 'actions', zhLabel: '读取交接续做', enLabel: 'Resume handoff' },
  { id: 'fixate', family: 'actions', zhLabel: '思维对齐沉淀', enLabel: 'Alignment & consolidate' },
  { id: 'mapExecute', family: 'map', zhLabel: '推进探索地图', enLabel: 'Advance map' },
  { id: 'mapInspect', family: 'map', zhLabel: '排查地图子议题', enLabel: 'Inspect map wiring' },
  { id: 'complete', family: 'map', zhLabel: '地图完成核对', enLabel: 'Map completion check' },
  { id: 'healthCheck', family: 'map', zhLabel: '仓库开放票体检', enLabel: 'Open ticket health check' },
  { id: 'specExecute', family: 'map', zhLabel: '执行规格单', enLabel: 'Execute spec' },
  { id: 'specSplit', family: 'map', zhLabel: '拆解规格单', enLabel: 'Split spec' },
  { id: 'specComplete', family: 'map', zhLabel: '规格完成核对', enLabel: 'Spec completion check' },
  { id: 'newWayfinder', family: 'creation', zhLabel: '新建探索需求', enLabel: 'New requirement' },
  { id: 'newSpec', family: 'creation', zhLabel: '讨论新规格', enLabel: 'Discuss new spec' },
  { id: 'newBugWayfinder', family: 'creation', zhLabel: '新建缺陷单', enLabel: 'New bug ticket' },
  { id: 'setupRun', family: 'workspace', zhLabel: '初始化工作区', enLabel: 'Setup workspace' },
  { id: 'switchAlign', family: 'workspace', zhLabel: '对齐后端变更', enLabel: 'Align backend switch' },
  { id: 'switchLayout', family: 'workspace', zhLabel: '对齐域文档布局', enLabel: 'Align doc layout' },
  { id: 'installSkills', family: 'workspace', zhLabel: '安装技能套件', enLabel: 'Install skills suite' },
  { id: 'installSkillsFix', family: 'workspace', zhLabel: '技能缺失提示', enLabel: 'Missing skills hint' },
]

const TEMPLATE_META_MAP: ReadonlyMap<PromptTemplateId, TemplateMetaInfo> = new Map(
  TEMPLATE_META_LIST.map((item) => [item.id, item]),
)

/** 返回排序后的模板 ID 列表（核心动作模板排在最前，不遗漏 PROMPT_TEMPLATE_DATA 任何新增键）。 */
export function getOrderedTemplateIds(): PromptTemplateId[] {
  const known = TEMPLATE_META_LIST.map((item) => item.id).filter((id) =>
    Object.prototype.hasOwnProperty.call(PROMPT_TEMPLATE_DATA, id),
  )
  const extra = (Object.keys(PROMPT_TEMPLATE_DATA) as PromptTemplateId[]).filter(
    (id) => !TEMPLATE_META_MAP.has(id),
  )
  return [...known, ...extra]
}

export function getTemplateDisplayMeta(id: PromptTemplateId, locale: LocaleCode): {
  readonly title: string
  readonly family: TemplateMetaInfo['family']
} {
  const meta = TEMPLATE_META_MAP.get(id)
  if (!meta) {
    return {
      title: id,
      family: id.startsWith('tpl.') ? 'actions' : 'workspace',
    }
  }
  return {
    title: locale === 'zh' ? meta.zhLabel : meta.enLabel,
    family: meta.family,
  }
}

export function extractTemplatesMap(settings: Record<string, unknown> | null): Record<string, string> {
  if (!settings || typeof settings !== 'object') return {}
  const raw = settings.templates
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v.trim().length > 0) {
      out[k] = v
    }
  }
  return out
}

/**
 * 读取模板覆盖文本：优先匹配精确模板 ID（如 tpl.diagnose），
 * 兼容旧版不带 `tpl.` 前缀的键名（如 diagnose）。
 */
export function resolveTemplateOverride(
  overrides: Readonly<Record<string, string>>,
  id: PromptTemplateId,
): string | null {
  if (Object.prototype.hasOwnProperty.call(overrides, id) && overrides[id]) {
    return overrides[id]
  }
  if (id.startsWith('tpl.')) {
    const legacyKey = id.slice(4)
    if (Object.prototype.hasOwnProperty.call(overrides, legacyKey) && overrides[legacyKey]) {
      return overrides[legacyKey]
    }
  }
  return null
}

/** 构造用于恢复默认模板的补丁（同时清理新键与兼容旧键）。 */
export function buildTemplateResetPatch(
  id: PromptTemplateId,
  overrides: Readonly<Record<string, string>>,
): Record<string, null> {
  const patch: Record<string, null> = { [id]: null }
  if (id.startsWith('tpl.')) {
    const legacyKey = id.slice(4)
    if (Object.prototype.hasOwnProperty.call(overrides, legacyKey)) {
      patch[legacyKey] = null
    }
  }
  return patch
}

export function formatBytes(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) return '0 B'
  if (sizeBytes < 1024) return `${Math.round(sizeBytes)} B`
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`
  return `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`
}

export interface CopyResult {
  readonly copied: boolean
  readonly reason: 'clipboard' | 'fallback-needed'
}

export async function copyTextSafely(text: string): Promise<CopyResult> {
  try {
    if (
      typeof navigator !== 'undefined'
      && navigator.clipboard
      && typeof navigator.clipboard.writeText === 'function'
    ) {
      await navigator.clipboard.writeText(text)
      return { copied: true, reason: 'clipboard' }
    }
  } catch {
    // 沙箱内剪贴板不可用时走下方显式兜底提示，不抛出异常
  }
  return { copied: false, reason: 'fallback-needed' }
}

/** 按 WAI-ARIA Tabs 约定计算方向键与 Home/End 对应的目标子页签索引。 */
export function resolveNextSubtabIndex(
  currentIndex: number,
  key: string,
  total: number,
): number | null {
  if (total <= 0) return null
  if (key === 'ArrowRight' || key === 'ArrowDown') return (currentIndex + 1) % total
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (currentIndex - 1 + total) % total
  if (key === 'Home') return 0
  if (key === 'End') return total - 1
  return null
}

/** 判断按键事件是否为纯净的 Escape 取消动作（忽略输入法组词态与组合修饰键）。 */
export function isCancelEscapeKey(event: {
  readonly key: string
  readonly isComposing?: boolean
  readonly nativeEvent?: { readonly isComposing?: boolean }
  readonly ctrlKey?: boolean
  readonly metaKey?: boolean
  readonly altKey?: boolean
  readonly shiftKey?: boolean
}): boolean {
  if (event.key !== 'Escape') return false
  if (event.isComposing || event.nativeEvent?.isComposing) return false
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false
  return true
}

/** 判断模板草稿是否与打开编辑时的基线文案不同（用于控制「未保存」徽标）。 */
export function isTemplateDraftDirty(draftText: string, baselineText: string): boolean {
  return draftText !== baselineText
}

/**
 * 从模板草稿中按首次出现顺序提取去重后的 `{xxx}` 占位符名称。
 * 忽略双花括号模板指令（如 `{{shared:firstPrinciples}}`）、空括号与含空白/引号的文本。
 */
export function extractDraftPlaceholders(text: string): string[] {
  if (!text) return []
  const seen = new Set<string>()
  const re = /\{([A-Za-z0-9_.-]+)\}/g
  let match: RegExpExecArray | null
  while ((match = re.exec(text)) !== null) {
    const start = match.index
    const end = start + match[0].length
    if (text[start - 1] === '{' || text[end] === '}') continue
    seen.add(match[1])
  }
  return Array.from(seen)
}
