/**
 * src/web/features/skills/skills-model.ts —— 原生双语技能页签纯状态模型与辅助工具
 *
 * 约定与边界：
 *   1. 严格消费 `src/shared/matt-skills.ts` 作为技能清单、顺序与重要程度（core/common/rare）唯一真源；
 *   2. 严格运行在浏览器侧，零 Node 内置模块、零服务端/领域实现导入，仅使用可剥离 TypeScript；
 *   3. 3 层阅读详情栈采用不可变纯函数操作，栈深上限固定为 `SKILL_STACK_MAX = 3`（超限挤掉最底层）。
 */

import type { ApiResult } from '../../../shared/api-contract/index.js'
import {
  SKILLS,
  SKILL_IMPORTANCE_STYLES,
  type MattSkillImportance,
} from '../../../shared/matt-skills.js'

/** 详情阅读栈最大层数：超过 3 层时挤掉最底层，保证人类始终能回溯最近 3 篇技能文档。 */
export const SKILL_STACK_MAX = 3

/** 顶部固定推荐的入口技能名（与既有 SkillsTab 保持一致）。 */
export const RECOMMENDED_SKILL_NAME = 'ask-matt'

/** 由单一真源派生的已知技能名集合，用于 Markdown 正文 `/<skill-name>` 交叉引用识别。 */
export const KNOWN_SKILL_NAME_SET: ReadonlySet<string> = new Set(SKILLS.map((item) => item.name))

export interface SkillCatalogItem {
  readonly name: string
  readonly importance: MattSkillImportance
  readonly recommended: boolean
  readonly installed: boolean
  readonly source: string | null
  readonly path: string | null
}

export interface SkillDocPayload {
  readonly skillName: string
  readonly en: string | null
  readonly zh: string | null
  readonly path: string | null
  readonly pathZh: string | null
}

export interface SkillDetailLayer {
  readonly layerId: number
  readonly skillName: string
  readonly phase: 'loading' | 'ready' | 'error'
  readonly bodyLang: 'en' | 'zh'
  readonly en: string | null
  readonly zh: string | null
  readonly path: string | null
  readonly pathZh: string | null
  readonly errorMessage: string | null
  readonly copied: boolean
}

export interface CopyTextOutcome {
  readonly copied: boolean
  readonly reason: 'clipboard' | 'fallback-needed'
}

export interface SkillTriggerFeedback {
  readonly skillName: string
  readonly status: 'done' | 'error'
  readonly nonce: number
}

export interface SkillOpenOrigin {
  readonly from: 'list' | 'rec' | 'ref'
  readonly scrollTop?: number
  readonly sourceSkillName?: string
  readonly element?: HTMLElement | null
}

export interface SkillPendingRestore {
  readonly mode: 'layer' | 'list'
  readonly layerId?: number
  readonly scrollTop: number
  readonly focusSelector: string | null
  readonly fallbackElement: HTMLElement | null
}

/**
 * 统一判断按键事件是否处于输入法组词态，避免中文/日文选词按 Escape 误清空或误退出详情栈。
 */
export function isImeComposingKeyEvent(event: {
  readonly isComposing?: boolean
  readonly keyCode?: number
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number }
}): boolean {
  const native = event.nativeEvent
  return Boolean(
    event.isComposing
    || event.keyCode === 229
    || native?.isComposing
    || native?.keyCode === 229,
  )
}

/**
 * 判定 `deliverPrompt` 回执是否成功；同时兼容标准 `{ ok: boolean }` 对象与测试桩布尔返回值。
 */
export function isPromptDeliverySucceeded(outcome: unknown): boolean {
  if (outcome === false) return false
  if (outcome && typeof outcome === 'object' && 'ok' in outcome) {
    return (outcome as { ok?: unknown }).ok !== false
  }
  return true
}

/**
 * 按当前搜索词与重要度筛选组合生成清晰的空状态重置引导文案。
 */
export function buildEmptyFilterGuidance(opts: {
  readonly query: string
  readonly importance: 'all' | MattSkillImportance
  readonly importanceLabel: string
  readonly totalCount: number
  readonly locale: 'zh' | 'en'
}): string {
  const trimmed = opts.query.trim()
  if (opts.locale === 'zh') {
    if (trimmed && opts.importance !== 'all') {
      return `未找到匹配“${trimmed}”且属于“${opts.importanceLabel}”的技能，请调整关键词或重置筛选以查看全部 ${opts.totalCount} 项技能。`
    }
    if (trimmed) {
      return `未找到匹配“${trimmed}”的技能，请换个关键词或重置筛选以查看全部 ${opts.totalCount} 项技能。`
    }
    if (opts.importance !== 'all') {
      return `“${opts.importanceLabel}”分类下暂无匹配技能，请重置筛选以查看全部 ${opts.totalCount} 项技能。`
    }
    return `暂无可展示的技能，请重置筛选以查看全部 ${opts.totalCount} 项技能。`
  }

  if (trimmed && opts.importance !== 'all') {
    return `No skills match "${trimmed}" under "${opts.importanceLabel}". Try another keyword or reset filters to view all ${opts.totalCount} skills.`
  }
  if (trimmed) {
    return `No skills match "${trimmed}". Try another keyword or reset filters to view all ${opts.totalCount} skills.`
  }
  if (opts.importance !== 'all') {
    return `No skills found under "${opts.importanceLabel}". Reset filters to view all ${opts.totalCount} skills.`
  }
  return `No skills to display. Reset filters to view all ${opts.totalCount} skills.`
}

/**
 * 在元素链上查找最近的可滚动容器，用于从详情返回列表时精确还原外层滚动位置。
 */
export function findScrollableAncestor(el: HTMLElement | null | undefined): HTMLElement | null {
  let cur: HTMLElement | null = el ?? null
  while (cur) {
    const view = cur.ownerDocument?.defaultView
    const computed = view && typeof view.getComputedStyle === 'function'
      ? view.getComputedStyle(cur)
      : null
    const overflowY = computed && typeof computed.getPropertyValue === 'function'
      ? (computed as unknown as { overflowY?: string }).overflowY || computed.getPropertyValue('overflow-y')
      : ''
    const hasScrollStyle = overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay'
    const hasScrollOverflow = typeof cur.scrollHeight === 'number'
      && typeof cur.clientHeight === 'number'
      && cur.scrollHeight > cur.clientHeight
    if (hasScrollStyle || hasScrollOverflow || cur.scrollTop > 0) {
      return cur
    }
    cur = cur.parentElement
  }
  return null
}

/**
 * 判定失败回包是否因切仓代次过期或请求中止产生。
 * 纯结构判定，避免直接引入 api/client 导致 esbuild 跨分包产生共享分片。
 */
export function isStaleOrAborted<T>(res: ApiResult<T> | null | undefined): boolean {
  if (!res || res.ok) return false
  const detail = res.error?.detail
  return Boolean(detail && (detail.stale === true || detail.aborted === true))
}

/**
 * 将服务端 `/api/v1/skills.list` 返回的安装状态与路径合并进 `SKILLS` 单一真源清单，
 * 始终保持真源顺序与全量 27 项技能不丢失。
 */
export function mergeSkillCatalog(
  apiSkills: ReadonlyArray<Record<string, unknown>> | null | undefined,
): SkillCatalogItem[] {
  const byName = new Map<string, { installed: boolean; source: string | null; path: string | null }>()
  if (Array.isArray(apiSkills)) {
    for (const raw of apiSkills) {
      if (!raw || typeof raw !== 'object') continue
      const name = typeof raw.name === 'string' ? raw.name.trim() : ''
      if (!name) continue
      byName.set(name, {
        installed: raw.installed === true,
        source: typeof raw.source === 'string' && raw.source.trim() ? raw.source.trim() : null,
        path: typeof raw.path === 'string' && raw.path.trim() ? raw.path.trim() : null,
      })
    }
  }

  return SKILLS.map((entry) => {
    const meta = byName.get(entry.name)
    return {
      name: entry.name,
      importance: entry.importance,
      recommended: entry.name === RECOMMENDED_SKILL_NAME,
      installed: meta ? meta.installed : false,
      source: meta ? meta.source : null,
      path: meta ? meta.path : null,
    }
  })
}

/**
 * 计算重要程度色点在原生主题下的样式（回落到 `--ms-*` 语义令牌，避免旧 `--pixel-*` 缺失时失色）。
 */
export function getImportanceDotPresentation(importance: MattSkillImportance): {
  readonly backgroundColor: string
  readonly borderColor: string
  readonly hollow: boolean
} {
  const spec = SKILL_IMPORTANCE_STYLES[importance] ?? SKILL_IMPORTANCE_STYLES.common
  if (spec.hollow) {
    return {
      backgroundColor: 'transparent',
      borderColor: 'var(--ms-card-border)',
      hollow: true,
    }
  }
  const color = importance === 'core'
    ? 'var(--pixel-warn, var(--ms-warning))'
    : 'var(--pixel-ok, var(--ms-success))'
  return {
    backgroundColor: color,
    borderColor: color,
    hollow: false,
  }
}

/** 压入一层新技能详情；超过 `maxDepth`（默认 3）时从栈底挤出最旧一层。 */
export function pushSkillLayer(
  stack: ReadonlyArray<SkillDetailLayer>,
  layer: SkillDetailLayer,
  maxDepth: number = SKILL_STACK_MAX,
): SkillDetailLayer[] {
  const limit = Math.max(1, maxDepth)
  const next = [...stack, layer]
  return next.length > limit ? next.slice(next.length - limit) : next
}

/** 弹出栈顶一层；栈空后自动回到列表视图。 */
export function popSkillLayer(stack: ReadonlyArray<SkillDetailLayer>): SkillDetailLayer[] {
  if (stack.length === 0) return []
  return stack.slice(0, -1)
}

/**
 * 面包屑直跳：保留指定 `layerId` 及其下层，弹出其上的所有层。
 * 若目标层已不在栈中则返回原栈浅拷贝，避免误清当前阅读态。
 */
export function popToSkillLayer(
  stack: ReadonlyArray<SkillDetailLayer>,
  layerId: number,
): SkillDetailLayer[] {
  const idx = stack.findIndex((item) => item.layerId === layerId)
  if (idx < 0) return [...stack]
  return stack.slice(0, idx + 1)
}

/** 清理已不在栈中的层键（如滚动位置与返回焦点记录），防止长期阅读堆积过期引用。 */
export function pruneLayerRecordMap<T>(
  map: Map<number, T>,
  activeStack: ReadonlyArray<SkillDetailLayer>,
): void {
  const alive = new Set(activeStack.map((item) => item.layerId))
  for (const key of Array.from(map.keys())) {
    if (!alive.has(key)) {
      map.delete(key)
    }
  }
}

/** 按稳定 `layerId` 更新仍存在于栈中的层（已弹出或被挤出栈的晚到响应直接忽略）。 */
export function updateSkillLayerById(
  stack: ReadonlyArray<SkillDetailLayer>,
  layerId: number,
  updater: (current: SkillDetailLayer) => SkillDetailLayer,
): SkillDetailLayer[] {
  let changed = false
  const next = stack.map((item) => {
    if (item.layerId !== layerId) return item
    changed = true
    return updater(item)
  })
  return changed ? next : [...stack]
}

/** 按初始缓存或加载态构造栈层快照对象，减少控制器中的重复字段模板。 */
export function createSkillDetailLayer(
  layerId: number,
  skillName: string,
  cached?: SkillDocPayload,
): SkillDetailLayer {
  if (cached) {
    return {
      layerId,
      skillName,
      phase: 'ready',
      bodyLang: cached.en ? 'en' : 'zh',
      en: cached.en,
      zh: cached.zh,
      path: cached.path,
      pathZh: cached.pathZh,
      errorMessage: null,
      copied: false,
    }
  }
  return {
    layerId,
    skillName,
    phase: 'loading',
    bodyLang: 'en',
    en: null,
    zh: null,
    path: null,
    pathZh: null,
    errorMessage: null,
    copied: false,
  }
}

/** 获取当前层在当前阅读语种下应复制的文档路径（中文态优先 `pathZh`，回落 `path`）。 */
export function resolveActiveCopyPath(layer: SkillDetailLayer | null): string | null {
  if (!layer || layer.phase !== 'ready') return null
  if (layer.bodyLang === 'zh' && layer.zh) {
    return layer.pathZh || layer.path || null
  }
  return layer.path || null
}

/** 在浏览器/受限沙箱环境下安全写入剪贴板。 */
export async function copyTextSafely(text: string): Promise<CopyTextOutcome> {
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
    // 沙箱或测试环境下剪贴板不可用时静默回落，不抛出未捕获异常
  }
  return { copied: false, reason: 'fallback-needed' }
}
