// src/server/services/tickets-helpers.ts —— 工单服务纯校验、载荷归一、写后刷新与地图投影回落辅助。

import * as path from 'node:path'

import {
  apiErr,
  type ApiErr,
  type TicketsMapDetailMode,
  type TicketsMapFeedMeta,
} from '../../shared/api-contract/index.js'
import type { SidecarAssembly } from '../assembly.js'
import { redactReplayableSecrets } from './error-sanitize.js'
import {
  assertPathInsideRoot,
  hasInvalidControlChars,
  isPlainObject,
  mapHostErrorToApiErr,
  validateSafeSegment,
} from './shared.js'

const MAX_LABEL_NAME_LEN = 100
const MAX_LABEL_COUNT = 50

/** 校验标签名数组：每项必须是非空字符串、无控制字符且不超过长度上限。 */
export function validateLabelArray(
  raw: unknown,
  fieldName: string,
): { ok: true; value: string[] } | { ok: false; err: ApiErr } {
  if (!Array.isArray(raw)) {
    return { ok: false, err: apiErr('invalid_input', `${fieldName} 必须是标签名字符串数组`) }
  }
  if (raw.length > MAX_LABEL_COUNT) {
    return { ok: false, err: apiErr('invalid_input', `${fieldName} 标签数量超出上限（最多 ${MAX_LABEL_COUNT} 个）`) }
  }
  const clean: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') {
      return { ok: false, err: apiErr('invalid_input', `${fieldName} 中每个标签名都必须是非空字符串`) }
    }
    const trimmed = item.trim()
    if (!trimmed || trimmed.length > MAX_LABEL_NAME_LEN || hasInvalidControlChars(item)) {
      return { ok: false, err: apiErr('invalid_input', `${fieldName} 包含非法标签名（空值、控制字符或超长）`) }
    }
    clean.push(trimmed)
  }
  return { ok: true, value: clean }
}

export const VALID_CREATE_KINDS = new Set([
  'map',
  'map-ticket',
  'spec',
  'spec-ticket',
  'bug',
  'issue',
])

const SAFE_REASON_TOKENS = new Set([
  'capped',
  'missing-sub-issues',
  'projection-miss',
  'projection-error',
  'live-fetch-failed',
  'live-fetch-error',
  'snapshot-fallback',
  'unsupported',
  'no-backend',
  'network',
  'timeout',
  'rate-limit',
  'library-corrupt',
  'library-not-wired',
])

export function validateOptionalScope(
  req: { effort?: unknown; feature?: unknown },
): { ok: true; effort?: string; feature?: string } | { ok: false; err: ApiErr } {
  let effort: string | undefined
  let feature: string | undefined

  if (req.effort !== undefined && req.effort !== null) {
    if (typeof req.effort === 'string' && req.effort === '') {
      // 空字符串视为未指定作用域
    } else {
      const checked = validateSafeSegment(req.effort, 'effort')
      if (!checked.ok) return checked
      effort = checked.value
    }
  }

  if (req.feature !== undefined && req.feature !== null) {
    if (typeof req.feature === 'string' && req.feature === '') {
      // 空字符串视为未指定作用域
    } else {
      const checked = validateSafeSegment(req.feature, 'feature')
      if (!checked.ok) return checked
      feature = checked.value
    }
  }

  return { ok: true, effort, feature }
}

export function assertMdWriteSandbox(
  canonicalRoot: string,
  scope: { effort?: string; feature?: string },
): { ok: true } | { ok: false; err: ApiErr } {
  const scratchCheck = assertPathInsideRoot(canonicalRoot, path.join(canonicalRoot, '.scratch'))
  if (!scratchCheck.ok) return scratchCheck

  const scopedName = scope.effort ?? scope.feature
  if (scopedName) {
    const effortCheck = assertPathInsideRoot(
      canonicalRoot,
      path.join(canonicalRoot, '.scratch', 'efforts', scopedName),
    )
    if (!effortCheck.ok) return effortCheck
  }
  return { ok: true }
}

export function extractBodyText(rawBody: unknown): string {
  if (typeof rawBody === 'string') return rawBody
  if (rawBody && typeof rawBody === 'object') {
    const obj = rawBody as Record<string, unknown>
    if (typeof obj.text === 'string') return obj.text
    if (Array.isArray(obj.chunks)) {
      return obj.chunks.filter((item): item is string => typeof item === 'string').join('')
    }
    if (typeof obj.raw === 'string') return obj.raw
  }
  return ''
}

export function normalizeTicketFromDeckData(data: Record<string, unknown>): Record<string, unknown> {
  const ticketRaw = isPlainObject(data.ticket) ? { ...data.ticket } : {}
  const bodyObj = isPlainObject(data.body) ? data.body : null
  const bodyText = typeof ticketRaw.body === 'string'
    ? ticketRaw.body
    : extractBodyText(data.body)

  return {
    ...ticketRaw,
    ...(bodyText ? { body: bodyText } : {}),
    ...(bodyObj && typeof bodyObj.digest === 'string' ? { bodyDigest: bodyObj.digest } : {}),
    ...(Array.isArray(data.comments) ? { comments: data.comments } : {}),
  }
}

export interface ParsedContainerProjection {
  map: Record<string, unknown>
  children: Record<string, unknown>[]
  stats?: Record<string, unknown>
  totalCount: number
  loadedCount: number
}

export function parseMapDetailMode(
  rawMode: unknown,
): { ok: true; mode: TicketsMapDetailMode } | { ok: false; err: ApiErr } {
  if (rawMode === undefined || rawMode === null) {
    return { ok: true, mode: 'auto' }
  }
  if (rawMode === 'projection' || rawMode === 'live' || rawMode === 'auto') {
    return { ok: true, mode: rawMode }
  }
  return {
    ok: false,
    err: apiErr('invalid_input', '非法 mode：必须是 projection、live 或 auto'),
  }
}

/** 仅透出已知安全的短原因标识，避免把底层异常堆栈、路径或凭证带入 feedMeta.reason。 */
export function extractHostFailureReason(raw: unknown, fallback: string): string {
  const pick = (candidate: unknown): string | null => {
    if (typeof candidate !== 'string') return null
    const clean = candidate.trim().toLowerCase()
    if (!clean) return null
    if (SAFE_REASON_TOKENS.has(clean)) return clean
    return null
  }

  if (typeof raw === 'string') {
    return pick(raw) ?? fallback
  }
  if (isPlainObject(raw)) {
    const direct = pick(raw.reason) ?? pick(raw.failKind)
    if (direct) return direct
    if (isPlainObject(raw.error)) {
      const nested = pick(raw.error.kind)
      if (nested) return nested
    }
    const errStr = pick(raw.error)
    if (errStr) return errStr
    if (typeof raw.error === 'string' && /[\u4e00-\u9fff]/.test(raw.error)) {
      return redactReplayableSecrets(raw.error).slice(0, 120)
    }
  }
  return fallback
}

export function parseContainerProjectionReply(projRes: unknown): ParsedContainerProjection | null {
  if (!isPlainObject(projRes) || projRes.ok !== true || !isPlainObject(projRes.container)) {
    return null
  }
  const children = Array.isArray(projRes.tickets)
    ? projRes.tickets.filter((item): item is Record<string, unknown> => isPlainObject(item))
    : []
  const stats = isPlainObject(projRes.stats) ? projRes.stats : undefined
  const totalCount = stats && typeof stats.total === 'number' && Number.isFinite(stats.total)
    ? stats.total
    : children.length
  return {
    map: {
      ...projRes.container,
      ...(stats ? { stats } : {}),
    },
    children,
    ...(stats ? { stats } : {}),
    totalCount,
    loadedCount: children.length,
  }
}

export function buildLiveFeedMeta(subRes: Record<string, unknown>, childrenCount: number): TicketsMapFeedMeta {
  const stats = isPlainObject(subRes.stats) ? subRes.stats : undefined
  const loadedCount = typeof subRes.loadedCount === 'number' && Number.isFinite(subRes.loadedCount)
    ? subRes.loadedCount
    : (typeof subRes.fetched === 'number' && Number.isFinite(subRes.fetched) ? subRes.fetched : childrenCount)
  const totalCount = typeof subRes.totalCount === 'number' && Number.isFinite(subRes.totalCount)
    ? subRes.totalCount
    : (typeof subRes.total === 'number' && Number.isFinite(subRes.total) ? subRes.total : childrenCount)
  const truncated = subRes.truncated === true || subRes.capped === true
  const missing = typeof subRes.missing === 'number' && Number.isFinite(subRes.missing) && subRes.missing > 0
    ? subRes.missing
    : 0
  const partial = subRes.partial === true || truncated || missing > 0 || totalCount > loadedCount
  const reason = typeof subRes.reason === 'string' && subRes.reason.trim()
    ? extractHostFailureReason(subRes.reason, 'partial')
    : (subRes.capped === true ? 'capped' : (missing > 0 ? 'missing-sub-issues' : undefined))

  return {
    source: 'live',
    partial,
    truncated,
    totalCount,
    loadedCount,
    ...(stats ? { stats } : {}),
    ...(typeof subRes.stale === 'boolean' ? { stale: subRes.stale } : {}),
    fetchedAt: Date.now(),
    ...(reason ? { reason } : {}),
  }
}

export async function readFullTicketViaDeck(
  assembly: SidecarAssembly,
  canonicalRoot: string,
  key: string,
  effortId: string | undefined,
  includeComments = true,
): Promise<{ ok: true; ticket: Record<string, unknown>; bodyDigest?: string } | { ok: false; err: ApiErr }> {
  const execRes = await assembly.deckTools.exec(
    'deck_issue_get',
    {
      key,
      body: 'full',
      ...(effortId ? { effort: effortId } : {}),
      ...(includeComments ? {} : { includeComments: false }),
    },
    { cwd: canonicalRoot },
  )
  if (execRes.status !== 'ok' && execRes.status !== 'partial') {
    return {
      ok: false,
      err: mapHostErrorToApiErr(execRes, '读取工单详情失败'),
    }
  }
  const execRawData = (execRes as { data?: unknown }).data
  const data = isPlainObject(execRawData) ? execRawData : {}
  const ticket = normalizeTicketFromDeckData(data)
  const bodyDigest = typeof ticket.bodyDigest === 'string'
    ? ticket.bodyDigest
    : (isPlainObject(data.body) && typeof data.body.digest === 'string' ? data.body.digest : undefined)
  return { ok: true, ticket, bodyDigest }
}

/**
 * 写操作成功落盘后立即强制刷新对应工作区快照，使 SQLite 开放集核销与 merge_version
 * 同步收敛；同时尽力读回最新版本号供调用方附带在 meta.rev 中，吞掉次生刷新异常，绝不掩盖写成功回包。
 */
export async function refreshSnapshotAfterWrite(
  assembly: SidecarAssembly,
  canonicalRoot: string,
): Promise<number | undefined> {
  let latestRev: number | undefined
  if (typeof assembly.snapshotOps?.handleRefresh === 'function') {
    try {
      const refreshRes = (await assembly.snapshotOps.handleRefresh({
        cwd: canonicalRoot,
        force: true,
        reason: 'write',
      })) as Record<string, unknown> | null
      if (refreshRes && typeof refreshRes.version === 'number' && Number.isFinite(refreshRes.version) && refreshRes.version >= 0) {
        latestRev = Math.floor(refreshRes.version)
      }
    } catch {
      // 次生刷新失败不影响写操作本身的成功语义
    }
  }

  if (latestRev === undefined && typeof assembly.snapshotOps?.handleSnapshotVersion === 'function') {
    try {
      const verRes = (await assembly.snapshotOps.handleSnapshotVersion({
        cwd: canonicalRoot,
      })) as Record<string, unknown> | null
      if (verRes && typeof verRes.version === 'number' && Number.isFinite(verRes.version) && verRes.version >= 0) {
        latestRev = Math.floor(verRes.version)
      }
    } catch {
      // 版本补读失败不影响写操作成功回包
    }
  }

  return latestRev
}

export async function readMapFallbackFromSnapshot(
  assembly: SidecarAssembly,
  canonicalRoot: string,
  keyValue: string,
  effortId: string | undefined,
): Promise<{ children: Record<string, unknown>[]; matchedMap: Record<string, unknown> | null }> {
  const snapRes = (await assembly.snapshotOps.handleSnapshot({
    cwd: canonicalRoot,
  })) as Record<string, unknown> | null

  const snapBody = snapRes && snapRes.ok === true
    ? (isPlainObject(snapRes.snapshot) ? snapRes.snapshot : snapRes)
    : null

  const children: Record<string, unknown>[] = []
  let matchedMap: Record<string, unknown> | null = null
  if (snapBody) {
    const maps = Array.isArray(snapBody.maps) ? snapBody.maps : []
    const foundMap = maps.find((m) => {
      if (!isPlainObject(m)) return false
      if (String(m.key ?? m.number ?? '') !== keyValue) return false
      if (effortId && typeof m.effortId === 'string' && m.effortId !== effortId) return false
      return true
    })
    if (isPlainObject(foundMap)) {
      matchedMap = foundMap
    }
    if (matchedMap && Array.isArray(matchedMap.tickets) && matchedMap.tickets.length > 0) {
      for (const row of matchedMap.tickets) {
        if (isPlainObject(row)) children.push(row)
      }
    } else {
      const issues = Array.isArray(snapBody.issues) ? snapBody.issues : []
      for (const iss of issues) {
        if (!isPlainObject(iss)) continue
        if (effortId && typeof iss.effortId === 'string' && iss.effortId !== effortId) continue
        const pk = iss.parentKey !== undefined && iss.parentKey !== null ? String(iss.parentKey) : ''
        if (pk === keyValue && String(iss.key ?? '') !== keyValue) {
          children.push(iss)
        }
      }
    }
  }
  return { children, matchedMap }
}
