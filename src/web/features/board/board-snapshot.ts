/**
 * src/web/features/board/board-snapshot.ts —— 快照到任务板条目、标签色板与依赖状态的纯投影
 */

import type { LabelColorEntry } from '../../../shared/api-contract/index.js'
import { normalizeColor } from '../../../shared/label-color/src/colors.js'
import type { WorkspaceProjectionState } from '../../state/store.js'

export type BoardItemKind = 'map' | 'spec' | 'issue'

export interface BoardLabelInfo {
  readonly name: string
  readonly color: string
  readonly description?: string
}

export interface BoardBlockerRef {
  readonly key: string
  readonly title: string
  readonly state?: 'open' | 'closed'
}

export interface BoardItem {
  readonly id: string
  readonly key: string
  readonly effortId: string
  readonly kind: BoardItemKind
  readonly title: string
  readonly state: 'open' | 'closed'
  readonly labels: readonly BoardLabelInfo[]
  readonly labelNamesLower: readonly string[]
  readonly assignees: readonly string[]
  readonly parentKey: string | null
  readonly blockedBy: readonly BoardBlockerRef[]
  readonly isBlocked: boolean
  readonly isTakeable: boolean
  readonly isBug: boolean
  readonly isDiagnostic: boolean
  readonly url: string
  readonly updatedAt: string
  readonly commentCount: number
  readonly progressPercent: number | null
  readonly childTotal: number
  readonly childClosed: number
}

export interface BoardContainerRef {
  readonly key: string
  readonly effortId: string
  readonly kind: 'map' | 'spec'
  readonly title: string
}

export interface BoardProjection {
  readonly items: readonly BoardItem[]
  readonly availableLabels: readonly string[]
  readonly colorByLabelLower: Readonly<Record<string, string>>
  readonly containers: readonly BoardContainerRef[]
}

/** 按背景六位十六进制色值计算高对比度前景色。 */
export function contrastTextForHex(hex: string): string {
  const clean = normalizeColor(hex)
  if (!clean) return 'var(--ms-fg)'
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return lum > 0.62 ? '#140a1e' : '#ffffff'
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function listFromArrayOrNodes(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  const rec = asRecord(raw)
  return rec && Array.isArray(rec.nodes) ? rec.nodes : []
}

function extractRawLabels(raw: unknown): Array<{ name: string; color: string; description?: string }> {
  const out: Array<{ name: string; color: string; description?: string }> = []
  for (const item of listFromArrayOrNodes(raw)) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ name: item.trim(), color: '' })
    } else {
      const rec = asRecord(item)
      if (rec && typeof rec.name === 'string' && rec.name.trim()) {
        out.push({
          name: rec.name.trim(),
          color: normalizeColor(rec.color) ?? '',
          ...(typeof rec.description === 'string' && rec.description ? { description: rec.description } : {}),
        })
      }
    }
  }
  return out
}

function extractAssignees(raw: unknown, claimedBy: unknown): string[] {
  const out: string[] = []
  for (const entry of listFromArrayOrNodes(raw)) {
    if (typeof entry === 'string' && entry.trim()) {
      if (!out.includes(entry.trim())) out.push(entry.trim())
    } else {
      const rec = asRecord(entry)
      const name = rec ? String(rec.login ?? rec.name ?? '').trim() : ''
      if (name && !out.includes(name)) out.push(name)
    }
  }
  if (out.length === 0 && typeof claimedBy === 'string' && claimedBy.trim()) {
    out.push(claimedBy.trim())
  }
  return out
}

function extractBlockers(row: Record<string, unknown>): BoardBlockerRef[] {
  const rawList = Array.isArray(row.blockedByRefs) ? row.blockedByRefs : listFromArrayOrNodes(row.blockedBy)
  const out: BoardBlockerRef[] = []
  for (const item of rawList) {
    if (typeof item === 'number' && Number.isFinite(item)) {
      out.push({ key: String(item), title: '' })
    } else if (typeof item === 'string' && item.trim()) {
      out.push({ key: item.trim(), title: '' })
    } else {
      const rec = asRecord(item)
      const key = rec ? String(rec.key ?? rec.number ?? '').trim() : ''
      if (!key) continue
      const st = typeof rec?.state === 'string' ? rec.state.trim().toLowerCase() : ''
      out.push({
        key,
        title: typeof rec?.title === 'string' ? rec.title : '',
        ...(st === 'closed' || st === 'open' ? { state: st } : {}),
      })
    }
  }
  return out
}

function buildColorPalette(
  snapshot: Record<string, unknown> | null,
  bucketColors: readonly LabelColorEntry[] | undefined,
): Record<string, string> {
  const map: Record<string, string> = {}
  const reg = (name: unknown, color: unknown): void => {
    if (typeof name !== 'string' || !name.trim()) return
    const hex = normalizeColor(color)
    if (hex) map[name.trim().toLowerCase()] = hex
  }
  const deck = asRecord(snapshot?.deck)
  for (const src of [deck?.labels, snapshot?.labels]) {
    if (!Array.isArray(src)) continue
    for (const item of src) {
      const rec = asRecord(item)
      if (rec) reg(rec.name, rec.color)
    }
  }
  for (const row of bucketColors ?? []) reg(row.name, row.color)
  return map
}

function parseProgress(row: Record<string, unknown>, progressOf: Record<string, unknown> | null, key: string): number | null {
  const prog = asRecord(row.progress)
  if (prog && typeof prog.percent === 'number' && Number.isFinite(prog.percent)) return prog.percent
  if (typeof row.progress === 'number' && Number.isFinite(row.progress)) return row.progress
  if (progressOf && typeof progressOf[key] === 'number' && Number.isFinite(progressOf[key])) return progressOf[key] as number
  return null
}

/** 从 store 工作区投影桶提取去重后的全部工单、探索地图与规格容器。 */
export function projectBoardItems(bucket: WorkspaceProjectionState | null): BoardProjection {
  const snapshot = bucket?.snapshot ?? null
  const colorByLabelLower = buildColorPalette(snapshot, bucket?.labelColors)
  if (!snapshot) return { items: [], availableLabels: [], colorByLabelLower, containers: [] }

  const progressOf = asRecord(asRecord(snapshot.deck)?.progressOf)
  type DraftRow = { row: Record<string, unknown>; effortId: string; key: string; parentKey: string | null; hint?: 'container'; childTotal: number; childClosed: number }
  const byId = new Map<string, DraftRow>()
  const order: string[] = []

  const ingest = (raw: unknown, opts: { fallbackEffort?: string; fallbackParent?: string | null; hint?: 'container'; childTotal?: number; childClosed?: number } = {}): void => {
    const rec = asRecord(raw)
    const key = rec ? String(rec.key ?? rec.number ?? '').trim() : ''
    if (!rec || !key) return
    const effortId = String(rec.effortId ?? rec.effort ?? opts.fallbackEffort ?? '').trim()
    const id = `${effortId}:${key}`
    const parentKey = rec.parentKey != null && String(rec.parentKey).trim() ? String(rec.parentKey).trim() : (opts.fallbackParent ?? null)
    const prev = byId.get(id)
    if (!prev) {
      order.push(id)
      byId.set(id, { row: rec, effortId, key, parentKey, hint: opts.hint, childTotal: opts.childTotal ?? 0, childClosed: opts.childClosed ?? 0 })
    } else {
      byId.set(id, {
        row: { ...prev.row, ...rec },
        effortId,
        key,
        parentKey: parentKey ?? prev.parentKey,
        hint: opts.hint ?? prev.hint,
        childTotal: Math.max(prev.childTotal, opts.childTotal ?? 0),
        childClosed: Math.max(prev.childClosed, opts.childClosed ?? 0),
      })
    }
  }

  for (const m of Array.isArray(snapshot.maps) ? snapshot.maps : []) {
    const mapRec = asRecord(m)
    if (!mapRec) continue
    const mapKey = String(mapRec.key ?? mapRec.number ?? '').trim()
    const mapEffort = String(mapRec.effortId ?? mapRec.effort ?? '').trim()
    const tickets = Array.isArray(mapRec.tickets) ? mapRec.tickets : []
    const stats = asRecord(mapRec.stats)
    const total = stats && typeof stats.total === 'number' ? stats.total : tickets.length
    const closed = stats && typeof stats.closed === 'number'
      ? stats.closed
      : tickets.filter((t) => String(asRecord(t)?.state ?? '').toUpperCase() === 'CLOSED').length
    ingest(mapRec, { hint: 'container', childTotal: total, childClosed: closed })
    for (const t of tickets) ingest(t, { fallbackEffort: mapEffort, fallbackParent: mapKey || null })
  }
  for (const iss of Array.isArray(snapshot.issues) ? snapshot.issues : []) ingest(iss)

  const stateById = new Map<string, 'open' | 'closed'>()
  const stateByKey = new Map<string, 'open' | 'closed'>()
  for (const id of order) {
    const entry = byId.get(id)!
    const st = String(entry.row.state ?? entry.row.status ?? 'OPEN').toUpperCase() === 'CLOSED' ? 'closed' : 'open'
    stateById.set(id, st)
    if (!stateByKey.has(entry.key)) stateByKey.set(entry.key, st)
  }

  const labelSet = new Set<string>()
  const items: BoardItem[] = []
  const containers: BoardContainerRef[] = []

  for (const id of order) {
    const { row, effortId, key, parentKey, hint, childTotal, childClosed } = byId.get(id)!
    const labels: BoardLabelInfo[] = extractRawLabels(row.labels).map((l) => {
      const lower = l.name.toLowerCase()
      const color = l.color || colorByLabelLower[lower] || ''
      if (color && !colorByLabelLower[lower]) colorByLabelLower[lower] = color
      labelSet.add(l.name)
      return { name: l.name, color, ...(l.description ? { description: l.description } : {}) }
    })
    const labelNamesLower = labels.map((l) => l.name.toLowerCase())
    const rawType = typeof row.type === 'string' ? row.type.trim().toLowerCase() : ''
    const kind: BoardItemKind = rawType === 'spec' ? 'spec' : (rawType === 'map' || labelNamesLower.includes('wayfinder:map') || hint === 'container') ? 'map' : 'issue'
    const state = stateById.get(id) ?? 'open'
    const blockedBy = extractBlockers(row).map((b) => {
      const resolved = b.state ?? stateById.get(`${effortId}:${b.key}`) ?? stateByKey.get(b.key)
      return resolved ? { ...b, state: resolved } : b
    })
    const isBlocked = state === 'open' && blockedBy.some((b) => b.state !== 'closed')
    const isBug = labelNamesLower.includes('bug')
    const isDiagnostic = labelNamesLower.includes('needs-triage') || labelNamesLower.includes('needs-info')
    const isTakeable = state === 'open' && !isBlocked && (
      labelNamesLower.includes('ready-for-agent')
      || (!isBug && !isDiagnostic && !labelNamesLower.includes('ready-for-human') && !labelNamesLower.includes('wontfix'))
    )
    const commentCount = typeof row.commentCount === 'number' && Number.isFinite(row.commentCount)
      ? row.commentCount
      : (Array.isArray(row.comments) ? row.comments.length : 0)
    const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim() : `#${key}`
    if (kind === 'map' || kind === 'spec') containers.push({ key, effortId, kind, title })

    items.push({
      id,
      key,
      effortId,
      kind,
      title,
      state,
      labels,
      labelNamesLower,
      assignees: extractAssignees(row.assignees, row.claimedBy),
      parentKey,
      blockedBy,
      isBlocked,
      isTakeable,
      isBug,
      isDiagnostic,
      url: typeof row.url === 'string' ? row.url : '',
      updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : '',
      commentCount,
      progressPercent: parseProgress(row, progressOf, key),
      childTotal,
      childClosed,
    })
  }

  for (const c of bucket?.labelColors ?? []) if (c.name.trim()) labelSet.add(c.name.trim())
  return { items, availableLabels: Array.from(labelSet).sort((a, b) => a.localeCompare(b)), colorByLabelLower, containers }
}
