/**
 * src/web/features/map-v2/map-v2-controller.ts —— 探索地图 V2 纯适配控制器
 *
 * 职责边界：
 *   1. 从工作区快照投影（WorkspaceProjectionState）提取全部探索地图（wayfinder:map / snapshot.maps）
 *      与规格容器（spec / spec.md）；
 *   2. 将 `/api/v1/tickets.mapDetail` 返回的 `{ map, children, feedMeta }` 适配为 `MapDetailPageInputs`，
 *      100% 交给 `#02` 的 `mapDetailPageModelOf()` 计算档案、计数与排序卡片流，不在视图层重算第二套口径；
 *   3. 基于中央 YAML 生成的 `renderPrompt` 与 `tr` 构造卡片与容器的智能体动作文本与宿主打开/复制语义。
 */

import type { TicketsMapDetailData } from '../../../shared/api-contract/index.js'
import { normalizeColor } from '../../../shared/label-color/src/colors.js'
import type { RenderPromptFn, TranslateFn } from '../../shell/i18n.js'
import type { WorkspaceDraftState, WorkspaceProjectionState } from '../../state/store.js'
import {
  cardActionOf,
  mapDetailPageModelOf,
  ticketLabelNamesOf,
  type ContainerKind,
  type MapDetailPageInputs,
  type MapDetailPageModel,
  type MapRowContent,
  type MapTicketRow,
  type MapTicketStats,
  type MapTicketsBucket,
  type SourceActionKind,
  type TicketCardFacts,
  type TicketCardHandlers,
} from './model/index.js'

export interface MapContainerOption {
  readonly id: string
  readonly key: string
  readonly effortId: string
  readonly kind: ContainerKind
  readonly title: string
  readonly destination: string
  readonly state: 'open' | 'closed'
  readonly url: string
  readonly stats: MapTicketStats | null
  readonly row: MapRowContent
}

export type MapFeedLoadStatus = 'idle' | 'loading' | 'ready' | 'error'

export type MapArchiveViewMode = 'active' | 'archived'

export interface PartitionedContainers {
  readonly active: readonly MapContainerOption[]
  readonly archived: readonly MapContainerOption[]
}

export interface MapFeedErrorInfo {
  readonly code?: string
  readonly message: string
}

export interface AdaptedMapModelResult {
  readonly model: MapDetailPageModel
  readonly rowByCardKey: ReadonlyMap<string, MapTicketRow>
  readonly partial: boolean
  readonly truncated: boolean
  readonly feedSource: string
  readonly reason: string
}

const TEMPLATE_BY_SOURCE_ACTION: Readonly<Record<SourceActionKind,
  | 'tpl.diagnose'
  | 'tpl.takeover'
  | 'tpl.supplement'
  | 'tpl.fix'
  | 'tpl.discuss'
  | 'tpl.research'
  | 'tpl.prototype'
  | 'tpl.execute'
  | 'tpl.implement'
>> = {
  diagnose: 'tpl.diagnose',
  takeover: 'tpl.takeover',
  supplement: 'tpl.supplement',
  fix: 'tpl.fix',
  discuss: 'tpl.discuss',
  research: 'tpl.research',
  prototype: 'tpl.prototype',
  execute: 'tpl.execute',
  implement: 'tpl.implement',
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function extractLabelNamesLower(rawLabels: unknown): string[] {
  const list = Array.isArray(rawLabels)
    ? rawLabels
    : (asRecord(rawLabels) && Array.isArray((rawLabels as { nodes?: unknown[] }).nodes)
        ? (rawLabels as { nodes: unknown[] }).nodes
        : [])
  const out: string[] = []
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim().toLowerCase())
    } else {
      const rec = asRecord(item)
      if (rec && typeof rec.name === 'string' && rec.name.trim()) {
        out.push(rec.name.trim().toLowerCase())
      }
    }
  }
  return out
}

function detectContainerKind(row: Record<string, unknown>, fromMapsArray: boolean): ContainerKind | null {
  const rawType = typeof row.type === 'string' ? row.type.trim().toLowerCase() : ''
  const urlStr = typeof row.url === 'string' ? row.url.trim().toLowerCase() : ''
  const pathStr = typeof row.path === 'string' ? row.path.trim().toLowerCase() : ''
  const labelsLower = extractLabelNamesLower(row.labels)

  if (
    rawType === 'spec'
    || urlStr.endsWith('/spec.md')
    || urlStr.endsWith('\\spec.md')
    || urlStr === 'spec.md'
    || pathStr.endsWith('/spec.md')
    || pathStr.endsWith('\\spec.md')
    || pathStr === 'spec.md'
    || labelsLower.includes('spec')
  ) {
    return 'spec'
  }
  if (
    fromMapsArray
    || rawType === 'map'
    || labelsLower.includes('wayfinder:map')
    || urlStr.endsWith('/map.md')
    || urlStr.endsWith('\\map.md')
    || pathStr.endsWith('/map.md')
    || pathStr.endsWith('\\map.md')
  ) {
    return 'map'
  }
  return null
}

/** 从快照正文回溯提取 `## Destination` 首段文本（当远端或详情只返回正文时兜底）。 */
export function extractDestinationFromBody(body: unknown): string {
  if (typeof body !== 'string' || !body.trim()) return ''
  const match = /(?:^|\n)##\s+Destination\s*\r?\n([\s\S]*?)(?=\r?\n##\s+|$)/i.exec(body)
  if (!match) return ''
  return match[1].trim()
}

function toMapRowContent(raw: Record<string, unknown>, kind: ContainerKind): MapRowContent {
  const tickets = Array.isArray(raw.tickets) ? (raw.tickets as MapTicketRow[]) : undefined
  const stats = asRecord(raw.stats) as MapTicketStats | null
  const destination = typeof raw.destination === 'string' && raw.destination.trim()
    ? raw.destination.trim()
    : extractDestinationFromBody(raw.body)

  return {
    type: kind,
    key: (typeof raw.key === 'string' || typeof raw.key === 'number') ? raw.key : null,
    number: typeof raw.number === 'number' && Number.isFinite(raw.number) ? raw.number : null,
    title: typeof raw.title === 'string' ? raw.title : '',
    destination,
    error: (typeof raw.error === 'string' || asRecord(raw.error)) ? (raw.error as MapRowContent['error']) : null,
    ...(tickets ? { tickets } : {}),
    ...(stats ? { stats } : {}),
  }
}

/** 规范化判断后端原始状态字段是否表示已关闭/合入归档。 */
export function isClosedContainerState(rawState: unknown): boolean {
  const upper = typeof rawState === 'string' ? rawState.trim().toUpperCase() : ''
  return upper === 'CLOSED' || upper === 'MERGED'
}

/** 从工作区快照投影提取全部探索地图与规格容器，按复合键去重并保持稳定顺序。 */
export function extractContainersFromBucket(bucket: WorkspaceProjectionState | null): MapContainerOption[] {
  const snapshot = bucket?.snapshot
  if (!snapshot) return []

  const byId = new Map<string, { raw: Record<string, unknown>; kind: ContainerKind; effortId: string; key: string }>()

  const ingest = (rawObj: unknown, fromMapsArray: boolean): void => {
    const rec = asRecord(rawObj)
    if (!rec) return
    const key = String(rec.key ?? rec.number ?? '').trim()
    if (!key) return
    const kind = detectContainerKind(rec, fromMapsArray)
    if (!kind) return
    const effortId = String(rec.effortId ?? rec.effort ?? rec.feature ?? '').trim()
    const id = `${effortId}:${key}`
    const prev = byId.get(id)
    if (!prev) {
      byId.set(id, { raw: rec, kind, effortId, key })
    } else {
      byId.set(id, {
        raw: { ...prev.raw, ...rec },
        kind: kind === 'spec' || prev.kind === 'spec' ? 'spec' : 'map',
        effortId,
        key,
      })
    }
  }

  for (const m of Array.isArray(snapshot.maps) ? snapshot.maps : []) {
    ingest(m, true)
  }
  for (const iss of Array.isArray(snapshot.issues) ? snapshot.issues : []) {
    ingest(iss, false)
  }

  const out: MapContainerOption[] = []
  for (const [id, entry] of byId) {
    const { raw, kind, effortId, key } = entry
    const row = toMapRowContent(raw, kind)
    const state: 'open' | 'closed' = isClosedContainerState(raw.state ?? raw.status ?? 'OPEN') ? 'closed' : 'open'
    const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : `#${key}`
    const destination = typeof row.destination === 'string' ? row.destination : ''
    const url = typeof raw.url === 'string' ? raw.url.trim() : ''
    const stats = asRecord(raw.stats) as MapTicketStats | null
    out.push({
      id,
      key,
      effortId,
      kind,
      title,
      destination,
      state,
      url,
      stats,
      row,
    })
  }
  return out
}

/** 构造传给模型层的标签色板（含实施动作的规格蓝兜底）。 */
export function buildColorMapForModel(bucket: WorkspaceProjectionState | null): Record<string, string> {
  const out: Record<string, string> = {
    implement: '#1D4ED8',
  }
  const snapshot = bucket?.snapshot
  const deck = asRecord(snapshot?.deck)
  const register = (name: unknown, color: unknown): void => {
    if (typeof name !== 'string' || !name.trim()) return
    const hex = normalizeColor(color)
    if (hex) out[name.trim()] = hex
  }
  for (const list of [deck?.labels, snapshot?.labels]) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const rec = asRecord(item)
      if (rec) register(rec.name, rec.color)
    }
  }
  for (const row of bucket?.labelColors ?? []) {
    register(row.name, row.color)
  }
  return out
}

/** 依据标签阶梯确定生产侧九种动作，与旧内核 rowActionKind 保持同源口径。 */
export function sourceActionOfRow(row: MapTicketRow): SourceActionKind {
  const names = ticketLabelNamesOf(row)
  if (names.length === 0) return 'diagnose'
  const labelSet = new Set(names.map((name) => name.toLowerCase()))
  if (labelSet.has('needs-triage')) return 'diagnose'
  if (labelSet.has('ready-for-human')) return 'takeover'
  if (labelSet.has('needs-info')) return 'supplement'
  if (labelSet.has('bug')) return 'fix'
  if (labelSet.has('wayfinder:grilling')) return 'discuss'
  if (labelSet.has('wayfinder:research')) return 'research'
  if (labelSet.has('wayfinder:prototype')) return 'prototype'
  if (labelSet.has('wayfinder:task')) return 'execute'
  if (labelSet.has('ready-for-agent')) return 'implement'
  return 'execute'
}

/** 将容器列表严格分离为进行中（open）与已完成归档（closed）两组，保持各自相对顺序。 */
export function partitionContainersByArchiveState(
  containers: readonly MapContainerOption[],
): PartitionedContainers {
  const active: MapContainerOption[] = []
  const archived: MapContainerOption[] = []
  for (const container of containers) {
    if (container.state === 'closed') archived.push(container)
    else active.push(container)
  }
  return { active, archived }
}

/** 按草稿直跳键在全量容器中查找匹配容器（支持复合 ID 或裸 key）。 */
export function findContainerByDraftKey(
  containers: readonly MapContainerOption[],
  draftKey: string | null,
): MapContainerOption | null {
  if (!draftKey) return null
  return containers.find((c) => c.id === draftKey || c.key === draftKey) ?? null
}

/** 解析工作区草稿中可能存在的直跳容器键（前向兼容 `#05` 的 WorkspaceDraftState 扩展字段）。 */
export function readDraftContainerKey(draft: WorkspaceDraftState): string | null {
  const extended = draft as WorkspaceDraftState & {
    readonly selectedMapKey?: string | null
    readonly selectedContainerKey?: string | null
  }
  const raw = extended.selectedMapKey ?? extended.selectedContainerKey ?? null
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null
}

/** 计算当前应选中的容器 ID：优先本地显式选择或草稿直跳键，其次回落列表首项。 */
export function resolveSelectedContainerId(
  containers: readonly MapContainerOption[],
  localSelectedId: string | null,
  draftKey: string | null,
): string | null {
  if (containers.length === 0) return null
  if (localSelectedId && containers.some((c) => c.id === localSelectedId)) {
    return localSelectedId
  }
  const matched = findContainerByDraftKey(containers, draftKey)
  if (matched) return matched.id
  return containers[0].id
}

/** 计算调用 `/api/v1/tickets.*` 时的作用域参数（effort 与 feature 互斥）。 */
export function scopeForContainer(container: Pick<MapContainerOption, 'effortId' | 'kind'>): {
  effort?: string
  feature?: string
} {
  const clean = container.effortId.trim()
  if (!clean) return {}
  return container.kind === 'spec' ? { feature: clean } : { effort: clean }
}

/** 生成卡片的规范查找键（与 `ticketCardFacts.ts` 的 `rowKey` 对齐）。 */
export function cardRowKeyOfRow(row: MapTicketRow): string {
  if (row.key !== undefined && row.key !== null && String(row.key).trim() !== '') {
    return String(row.key).trim()
  }
  if (typeof row.number === 'number' && Number.isFinite(row.number)) {
    return String(row.number)
  }
  return ''
}

export function cardIdPrefixForContainer(cwd: string, container: MapContainerOption): string {
  const cwdTag = cwd.replace(/[^A-Za-z0-9_-]+/g, '-').slice(-18) || 'ws'
  const cTag = container.id.replace(/[^A-Za-z0-9_-]+/g, '-') || 'map'
  return `m2-${cwdTag}-${cTag}`
}

/** 将服务端返回的 `{ map, children, feedMeta }` 适配并喂给 `mapDetailPageModelOf()`。 */
export function buildMapDetailPageModel(params: {
  readonly cwd: string
  readonly container: MapContainerOption
  readonly detailData: TicketsMapDetailData | null
  readonly loadStatus: MapFeedLoadStatus
  readonly errorInfo: MapFeedErrorInfo | null
  readonly colorOf: Record<string, string>
  readonly tr: TranslateFn
  readonly handlersFactory: (rows: MapTicketRow[]) => TicketCardHandlers
}): AdaptedMapModelResult {
  const { cwd, container, detailData, loadStatus, errorInfo, colorOf, tr, handlersFactory } = params

  const mergedMapRecord: Record<string, unknown> = {
    ...container.row,
    ...(detailData?.map ?? {}),
    type: container.kind,
  }
  if (!mergedMapRecord.destination || !String(mergedMapRecord.destination).trim()) {
    mergedMapRecord.destination = container.destination || extractDestinationFromBody(detailData?.map?.body)
  }
  // 保留快照行自带子票打底（ticketFeedOf 会将 live/projection 子票按编号增量合并到快照上）
  if (!Array.isArray(mergedMapRecord.tickets) && Array.isArray(container.row.tickets)) {
    mergedMapRecord.tickets = container.row.tickets
  }

  const mapRow = toMapRowContent(mergedMapRecord, container.kind)

  let bucket: MapTicketsBucket | null = null
  const feedMeta = detailData?.feedMeta
  if (detailData) {
    const items = Array.isArray(detailData.children) ? (detailData.children as MapTicketRow[]) : []
    const totalCount = typeof feedMeta?.totalCount === 'number' && Number.isFinite(feedMeta.totalCount)
      ? feedMeta.totalCount
      : items.length
    const missing = totalCount > items.length ? totalCount - items.length : 0
    const stats = (feedMeta?.stats ?? detailData.map?.stats ?? container.stats ?? null) as MapTicketStats | null
    bucket = {
      mode: 'real',
      items,
      stats,
      total: totalCount,
      capped: Boolean(feedMeta?.truncated),
      missing,
    }
  } else if (loadStatus === 'loading') {
    bucket = { mode: 'loading' }
  } else if (loadStatus === 'error') {
    bucket = {
      mode: 'err',
      error: {
        kind: errorInfo?.code === 'backend_unsupported' ? 'unsupported' : 'network',
        message: errorInfo?.message ?? '',
      },
    }
  }

  let capturedRows: MapTicketRow[] = []
  const inputs: MapDetailPageInputs = {
    map: mapRow,
    bucket,
    cardIdPrefix: cardIdPrefixForContainer(cwd, container),
    effortId: container.effortId,
    colorOf,
    actionOf: sourceActionOfRow,
    textOf: (key, vars) => tr(key, vars),
    handlers: (rows) => {
      capturedRows = rows
      return handlersFactory(rows)
    },
  }

  const model = mapDetailPageModelOf(inputs)
  const rowByCardKey = new Map<string, MapTicketRow>()
  for (const row of capturedRows) {
    const k = cardRowKeyOfRow(row)
    if (k && !rowByCardKey.has(k)) rowByCardKey.set(k, row)
  }

  return {
    model,
    rowByCardKey,
    partial: Boolean(feedMeta?.partial),
    truncated: Boolean(feedMeta?.truncated),
    feedSource: feedMeta?.source ?? (detailData ? 'live' : 'snapshot'),
    reason: typeof feedMeta?.reason === 'string' ? feedMeta.reason : '',
  }
}

/** 提取某张子票行的来源链接或本地路径。 */
export function rowUrlOf(row: MapTicketRow | undefined): string {
  const raw = (row as (MapTicketRow & { url?: unknown }) | undefined)?.url
  return typeof raw === 'string' ? raw.trim() : ''
}

/** 构造子票的智能体提示词与语义标签。 */
export function buildTicketPromptPayload(params: {
  readonly facts: TicketCardFacts
  readonly row: MapTicketRow | undefined
  readonly effortId: string
  readonly tr: TranslateFn
  readonly renderPrompt: RenderPromptFn
}): {
  readonly prompt: string
  readonly actionLabel: string
  readonly semanticTitle: string
  readonly shortLabel: string
  readonly itemRef: string
  readonly url: string
} {
  const { facts, row, effortId, tr, renderPrompt } = params
  const url = rowUrlOf(row)
  const keyText = facts.rowKey || facts.noText.replace(/^#/, '')
  const itemRef = url || `#${keyText}${effortId ? ` (${effortId})` : ''}`
  const sourceAction = row ? sourceActionOfRow(row) : 'execute'
  const templateId = TEMPLATE_BY_SOURCE_ACTION[sourceAction]
  const actionKey = cardActionOf(sourceAction)
  const actionLabel = tr(`card.act.${actionKey}`)
  const prompt = renderPrompt(templateId, { url: itemRef })
  const displayNo = facts.noText || `#${keyText}`
  return {
    prompt,
    actionLabel,
    semanticTitle: `[${displayNo}] ${facts.title}`,
    shortLabel: `[${displayNo}] ${actionLabel}`,
    itemRef,
    url,
  }
}

/** 构造容器级（探索地图 / 规格容器）的推荐推进提示词。 */
export function buildContainerPromptPayload(params: {
  readonly container: MapContainerOption
  readonly total: number
  readonly closed: number
  readonly locale: 'zh' | 'en'
  readonly renderPrompt: RenderPromptFn
}): {
  readonly label: string
  readonly prompt: string
  readonly title: string
} {
  const { container, total, closed, locale, renderPrompt } = params
  const itemRef = container.url || `#${container.key}${container.effortId ? ` (${container.effortId})` : ''}`
  const title = `[#${container.key}] ${container.title}`

  if (container.kind === 'spec') {
    if (total === 0) {
      return {
        label: locale === 'zh' ? '拆票' : 'Split',
        prompt: renderPrompt('specSplit', { url: itemRef }),
        title,
      }
    }
    if (closed >= total) {
      return {
        label: locale === 'zh' ? '核对完成' : 'Verify & Complete',
        prompt: renderPrompt('specComplete', { url: itemRef, closed, total }),
        title,
      }
    }
    return {
      label: locale === 'zh' ? '推进规格' : 'Execute Spec',
      prompt: renderPrompt('specExecute', { url: itemRef }),
      title,
    }
  }

  if (total > 0 && closed >= total) {
    return {
      label: locale === 'zh' ? '核对收尾' : 'Complete Map',
      prompt: renderPrompt('complete', { url: itemRef, closed, total }),
      title,
    }
  }

  return {
    label: locale === 'zh' ? '推进地图' : 'Advance Map',
    prompt: `/wayfinder ${itemRef}\n\n${renderPrompt('mapExecute')}`,
    title,
  }
}

export type DrawerMutationKind = 'load' | 'patch' | 'comment' | 'label'

export interface DrawerSubmitGuard {
  /** 尝试同步占锁；若同一类写操作正在执行则返回 false，避免快速连点重复提交。 */
  tryEnter(actionKey: string): boolean
  /** 在异步请求结束的 finally 分支中释放对应锁。 */
  leave(actionKey: string): void
  /** 查询某一类操作是否仍在提交中。 */
  isBusy(actionKey: string): boolean
  /** 在切换工单或卸载抽屉时清空全部残留状态。 */
  reset(): void
}

/** 创建抽屉写操作同步防重锁，阻断 React 状态提交前发生的同帧双击重复发包。 */
export function createDrawerSubmitGuard(): DrawerSubmitGuard {
  const inflight = new Set<string>()
  return {
    tryEnter(actionKey: string): boolean {
      if (inflight.has(actionKey)) return false
      inflight.add(actionKey)
      return true
    },
    leave(actionKey: string): void {
      inflight.delete(actionKey)
    },
    isBusy(actionKey: string): boolean {
      return inflight.has(actionKey)
    },
    reset(): void {
      inflight.clear()
    },
  }
}

/** 为抽屉内加载、编辑、标签与评论失败生成用户可读的平实提示，避免空白错误反馈。 */
export function resolveDrawerErrorMessage(
  rawMessage: unknown,
  kind: DrawerMutationKind,
  locale: 'zh' | 'en',
): string {
  const clean = typeof rawMessage === 'string' ? rawMessage.trim() : ''
  if (clean) return clean
  if (locale === 'zh') {
    if (kind === 'comment') return '评论发送失败，已保留你的草稿，请稍后重试。'
    if (kind === 'label') return '标签保存失败，已保留输入内容，请稍后重试。'
    if (kind === 'patch') return '操作未能保存，请检查状态后重试。'
    return '详情加载失败，请稍后重试。'
  }
  if (kind === 'comment') return 'Failed to post comment. Your draft is preserved; please try again.'
  if (kind === 'label') return 'Failed to save label. Your input is preserved; please try again.'
  if (kind === 'patch') return 'Failed to save changes. Please retry.'
  return 'Failed to load ticket details. Please retry.'
}

/** 判断键盘事件是否应关闭详情抽屉；输入法组合态、已消费事件或带修饰键的按键一律忽略。 */
export function shouldCloseDrawerOnKey(eventLike: {
  readonly key?: string
  readonly defaultPrevented?: boolean
  readonly isComposing?: boolean
  readonly ctrlKey?: boolean
  readonly metaKey?: boolean
  readonly altKey?: boolean
}): boolean {
  if (!eventLike || eventLike.key !== 'Escape') return false
  if (eventLike.defaultPrevented || eventLike.isComposing) return false
  if (eventLike.ctrlKey || eventLike.metaKey || eventLike.altKey) return false
  return true
}

/** 计算关闭详情抽屉后用于兜底恢复焦点的触发按钮选择器。 */
export function resolveCardFocusFallbackSelector(ticketKey: string, isContainerSelf: boolean): string {
  if (isContainerSelf) return '[data-testid="map-v2-container-archive-btn"]'
  const clean = String(ticketKey || '').trim()
  if (!clean) return '[data-testid="map-v2-selector"]'
  return `[data-testid="map-v2-card-open-${clean}"]`
}
