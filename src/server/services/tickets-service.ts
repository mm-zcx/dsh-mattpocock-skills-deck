// src/server/services/tickets-service.ts —— 域 4：工单详情、创建、修改、评论、地图投影、交接与工作路线服务。

import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import {
  apiErr,
  apiOk,
  type ApiErr,
  type ApiResult,
  type TicketsCommentsData,
  type TicketsCommentsRequest,
  type TicketsCreateData,
  type TicketsCreateRequest,
  type TicketsDetailData,
  type TicketsDetailRequest,
  type TicketsHandoverData,
  type TicketsHandoverRequest,
  type TicketsMapDetailData,
  type TicketsMapDetailMode,
  type TicketsMapDetailRequest,
  type TicketsMapFeedMeta,
  type TicketsPatchData,
  type TicketsPatchRequest,
  type TicketsWorkRouteData,
  type TicketsWorkRouteRequest,
} from '../../shared/api-contract/index.js'
import type { SidecarAssembly } from '../assembly.js'
import {
  assertPathInsideRoot,
  isPlainObject,
  mapHostErrorToApiErr,
  requireExistingWorkspaceCwd,
  safeUnexpectedError,
  validateSafeSegment,
} from './shared.js'

const VALID_CREATE_KINDS = new Set([
  'map',
  'map-ticket',
  'spec',
  'spec-ticket',
  'bug',
  'issue',
])

export interface TicketsService {
  detail(req: TicketsDetailRequest): Promise<ApiResult<TicketsDetailData>>
  create(req: TicketsCreateRequest): Promise<ApiResult<TicketsCreateData>>
  patch(req: TicketsPatchRequest): Promise<ApiResult<TicketsPatchData>>
  comments(req: TicketsCommentsRequest): Promise<ApiResult<TicketsCommentsData>>
  mapDetail(req: TicketsMapDetailRequest): Promise<ApiResult<TicketsMapDetailData>>
  handover(req: TicketsHandoverRequest): Promise<ApiResult<TicketsHandoverData>>
  workRoute(req: TicketsWorkRouteRequest): Promise<ApiResult<TicketsWorkRouteData>>
}

function validateOptionalScope(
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

function assertMdWriteSandbox(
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

function extractBodyText(rawBody: unknown): string {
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

function normalizeTicketFromDeckData(data: Record<string, unknown>): Record<string, unknown> {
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

interface ParsedContainerProjection {
  map: Record<string, unknown>
  children: Record<string, unknown>[]
  stats?: Record<string, unknown>
  totalCount: number
  loadedCount: number
}

function parseMapDetailMode(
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

function extractHostFailureReason(raw: unknown, fallback: string): string {
  if (typeof raw === 'string' && raw.trim()) return raw.trim().slice(0, 200)
  if (isPlainObject(raw)) {
    if (typeof raw.reason === 'string' && raw.reason.trim()) return raw.reason.trim().slice(0, 200)
    if (isPlainObject(raw.error)) {
      if (typeof raw.error.kind === 'string' && raw.error.kind.trim()) return raw.error.kind.trim().slice(0, 200)
      if (typeof raw.error.message === 'string' && raw.error.message.trim()) return raw.error.message.trim().slice(0, 200)
    }
    if (typeof raw.error === 'string' && raw.error.trim()) return raw.error.trim().slice(0, 200)
    if (typeof raw.failKind === 'string' && raw.failKind.trim()) return raw.failKind.trim().slice(0, 200)
  }
  return fallback
}

function parseContainerProjectionReply(projRes: unknown): ParsedContainerProjection | null {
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

function buildLiveFeedMeta(subRes: Record<string, unknown>, childrenCount: number): TicketsMapFeedMeta {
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
    ? subRes.reason.trim()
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

export function createTicketsService(assembly: SidecarAssembly): TicketsService {
  async function readFullTicketViaDeck(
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
   * 同步收敛；吞掉次生刷新异常，绝不掩盖已经成功提交的业务写操作回包。
   */
  async function refreshSnapshotAfterWrite(canonicalRoot: string): Promise<void> {
    if (typeof assembly.snapshotOps?.handleRefresh !== 'function') return
    try {
      await assembly.snapshotOps.handleRefresh({
        cwd: canonicalRoot,
        force: true,
        reason: 'write',
      })
    } catch {
      // 次生刷新失败不影响写操作本身的成功语义
    }
  }

  return {
    async detail(req: TicketsDetailRequest): Promise<ApiResult<TicketsDetailData>> {
      if (!isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }
      const cwdRes = await requireExistingWorkspaceCwd(req.cwd, assembly)
      if (!cwdRes.ok) return cwdRes.err

      const keyCheck = validateSafeSegment(req.key, 'key', { allowDotInName: false })
      if (!keyCheck.ok) return keyCheck.err

      const scopeCheck = validateOptionalScope(req)
      if (!scopeCheck.ok) return scopeCheck.err

      const sandboxCheck = assertMdWriteSandbox(cwdRes.canonicalRoot, scopeCheck)
      if (!sandboxCheck.ok) return sandboxCheck.err

      const effortId = scopeCheck.effort ?? scopeCheck.feature

      try {
        const deckAttempt = await readFullTicketViaDeck(
          cwdRes.canonicalRoot,
          keyCheck.value,
          effortId,
          req.includeComments !== false,
        )
        if (deckAttempt.ok) {
          return apiOk({ ticket: deckAttempt.ticket })
        }

        if (/^\d+$/.test(keyCheck.value)) {
          const detailRes = await assembly.ticketOps.handleIssueDetail({
            cwd: cwdRes.canonicalRoot,
            number: Number(keyCheck.value),
            ...(effortId ? { effortId } : {}),
          }) as Record<string, unknown> | null

          if (detailRes && detailRes.ok === true && isPlainObject(detailRes.issue)) {
            return apiOk({ ticket: detailRes.issue })
          }
          if (detailRes && detailRes.ok === false) {
            return mapHostErrorToApiErr(detailRes, '读取工单详情失败')
          }
        }

        return deckAttempt.err
      } catch (err) {
        return safeUnexpectedError(err, '读取工单详情失败')
      }
    },

    async create(req: TicketsCreateRequest): Promise<ApiResult<TicketsCreateData>> {
      if (!isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }
      const cwdRes = await requireExistingWorkspaceCwd(req.cwd, assembly)
      if (!cwdRes.ok) return cwdRes.err

      if (typeof req.kind !== 'string' || !VALID_CREATE_KINDS.has(req.kind)) {
        return apiErr(
          'invalid_input',
          '非法工单类型（kind）：必须是 map、map-ticket、spec、spec-ticket、bug 或 issue 之一',
        )
      }

      if (typeof req.title !== 'string' || req.title.trim().length === 0) {
        return apiErr('invalid_input', '工单标题（title）不能为空')
      }

      const scopeCheck = validateOptionalScope(req)
      if (!scopeCheck.ok) return scopeCheck.err

      let parentKey: string | undefined
      if (req.parentKey !== undefined && req.parentKey !== null && String(req.parentKey).trim() !== '') {
        const parentCheck = validateSafeSegment(req.parentKey, 'parentKey')
        if (!parentCheck.ok) return parentCheck.err
        parentKey = parentCheck.value
      }

      if (Array.isArray(req.blockedBy)) {
        for (const item of req.blockedBy) {
          const blockerCheck = validateSafeSegment(item, 'blockedBy')
          if (!blockerCheck.ok) return blockerCheck.err
        }
      }

      const sandboxCheck = assertMdWriteSandbox(cwdRes.canonicalRoot, scopeCheck)
      if (!sandboxCheck.ok) return sandboxCheck.err

      const effortId = scopeCheck.effort ?? scopeCheck.feature

      try {
        const execArgs: Record<string, unknown> = {
          kind: req.kind,
          title: req.title.trim(),
          body: typeof req.body === 'string' ? req.body : '',
          ...(parentKey ? { parentKey } : {}),
          ...(effortId ? { effort: effortId } : {}),
          ...(typeof req.label === 'string' && req.label.trim() ? { label: req.label.trim() } : {}),
          ...(Array.isArray(req.labels) ? { labels: req.labels } : {}),
          ...(Array.isArray(req.blockedBy) ? { blockedBy: req.blockedBy } : {}),
        }

        const execRes = await assembly.deckTools.exec('deck_issue_create', execArgs, {
          cwd: cwdRes.canonicalRoot,
        })
        if (execRes.status !== 'ok' && execRes.status !== 'partial') {
          return mapHostErrorToApiErr(execRes, '创建工单失败')
        }

        assembly.checks.markChainWrite()
        await refreshSnapshotAfterWrite(cwdRes.canonicalRoot)
        const createRawData = (execRes as { data?: unknown }).data
        const data = isPlainObject(createRawData) ? createRawData : {}
        const ticket = isPlainObject(data.ticket) ? data.ticket : data
        const key = String(ticket.key ?? ticket.number ?? data.key ?? '').trim()

        return apiOk({
          key,
          ticket: {
            ...ticket,
            ...(key ? { key } : {}),
          },
        })
      } catch (err) {
        return safeUnexpectedError(err, '创建工单失败')
      }
    },

    async patch(req: TicketsPatchRequest): Promise<ApiResult<TicketsPatchData>> {
      if (!isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }
      const cwdRes = await requireExistingWorkspaceCwd(req.cwd, assembly)
      if (!cwdRes.ok) return cwdRes.err

      const keyCheck = validateSafeSegment(req.key, 'key')
      if (!keyCheck.ok) return keyCheck.err

      const scopeCheck = validateOptionalScope(req)
      if (!scopeCheck.ok) return scopeCheck.err

      if (!isPlainObject(req.patch)) {
        return apiErr('invalid_input', 'patch 必须是普通键值对象')
      }

      const sandboxCheck = assertMdWriteSandbox(cwdRes.canonicalRoot, scopeCheck)
      if (!sandboxCheck.ok) return sandboxCheck.err

      const effortId = scopeCheck.effort ?? scopeCheck.feature
      const patch = { ...req.patch }
      const rawStatus = typeof patch.status === 'string'
        ? patch.status.toLowerCase()
        : (typeof patch.state === 'string' ? patch.state.toLowerCase() : '')

      try {
        let mutated = false
        // Web 端人类用户显式重开：直通可写会话 reopen，不走 AI 禁止重开限制
        if (rawStatus === 'open' || patch.close === false) {
          const opened = await assembly.hostAccess.openSession(cwdRes.canonicalRoot, {
            write: true,
            canWrite: true,
          }) as {
            ok?: boolean
            reason?: string
            repoRef?: Record<string, unknown>
            call?: (fn: (session: Record<string, unknown>, opCtx: unknown) => Promise<unknown>) => Promise<unknown>
          } | null

          if (!opened || !opened.ok || typeof opened.call !== 'function') {
            return mapHostErrorToApiErr(opened ?? { reason: 'write-session-failed' }, '无法打开可写后端会话以重开工单')
          }

          const ref: Record<string, unknown> = { ...(opened.repoRef || {}) }
          if (effortId) ref.effortId = effortId

          const reopenRes = await opened.call(async (session, opCtx) => {
            if (typeof session.reopen !== 'function') {
              return { ok: false, error: { kind: 'unsupported', message: '当前后端不支持重开工单' } }
            }
            return session.reopen(ref, keyCheck.value, opCtx)
          }) as { ok?: boolean } | null

          if (!reopenRes || reopenRes.ok !== true) {
            return mapHostErrorToApiErr(reopenRes, '重开工单失败')
          }
          assembly.checks.markChainWrite()
          mutated = true
        }

        const deckArgs: Record<string, unknown> = {
          key: keyCheck.value,
          ...(effortId ? { effort: effortId } : {}),
        }

        if (typeof patch.title === 'string') deckArgs.title = patch.title
        if (typeof patch.comment === 'string') deckArgs.comment = patch.comment
        if (Array.isArray(patch.addLabels)) deckArgs.addLabels = patch.addLabels
        if (Array.isArray(patch.removeLabels)) deckArgs.removeLabels = patch.removeLabels
        if (Array.isArray(patch.labels) && !patch.addLabels && !patch.removeLabels) {
          deckArgs.addLabels = patch.labels
        }
        if (Array.isArray(patch.assignees)) deckArgs.assignees = patch.assignees
        if (isPlainObject(patch.progress)) deckArgs.progress = patch.progress
        if (isPlainObject(patch.originalWords)) deckArgs.originalWords = patch.originalWords
        if (rawStatus === 'closed' || patch.close === true) {
          deckArgs.close = true
          if (typeof patch.closeReason === 'string') deckArgs.closeReason = patch.closeReason
        }
        if (patch.resolveStatus === 'visible' || patch.resolveStatus === 'hidden') {
          deckArgs.resolveStatus = patch.resolveStatus
        }

        if (typeof patch.body === 'string') {
          deckArgs.body = patch.body
          if (typeof patch.bodyDigest === 'string' && patch.bodyDigest.trim()) {
            deckArgs.bodyDigest = patch.bodyDigest.trim()
          } else {
            const latest = await readFullTicketViaDeck(cwdRes.canonicalRoot, keyCheck.value, effortId, false)
            if (latest.ok && latest.bodyDigest) {
              deckArgs.bodyDigest = latest.bodyDigest
            }
          }
        }

        const hasDeckMutations = Object.keys(deckArgs).some(
          (k) => k !== 'key' && k !== 'effort',
        )

        if (hasDeckMutations) {
          const patchRes = await assembly.deckTools.exec('deck_issue_patch', deckArgs, {
            cwd: cwdRes.canonicalRoot,
          })
          if (patchRes.status !== 'ok' && patchRes.status !== 'partial') {
            if (mutated) await refreshSnapshotAfterWrite(cwdRes.canonicalRoot)
            return mapHostErrorToApiErr(patchRes, '修改工单失败')
          }
          assembly.checks.markChainWrite()
          await refreshSnapshotAfterWrite(cwdRes.canonicalRoot)

          const patchRawData = (patchRes as { data?: unknown }).data
          const data = isPlainObject(patchRawData) ? patchRawData : {}
          if (isPlainObject(data.ticket)) {
            return apiOk({
              key: keyCheck.value,
              ticket: normalizeTicketFromDeckData(data),
            })
          }
        } else if (mutated) {
          await refreshSnapshotAfterWrite(cwdRes.canonicalRoot)
        }

        const refreshed = await readFullTicketViaDeck(cwdRes.canonicalRoot, keyCheck.value, effortId, true)
        if (refreshed.ok) {
          return apiOk({ key: keyCheck.value, ticket: refreshed.ticket })
        }

        return apiOk({ key: keyCheck.value, ticket: { key: keyCheck.value } })
      } catch (err) {
        return safeUnexpectedError(err, '修改工单失败')
      }
    },

    async comments(req: TicketsCommentsRequest): Promise<ApiResult<TicketsCommentsData>> {
      if (!isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }
      const cwdRes = await requireExistingWorkspaceCwd(req.cwd, assembly)
      if (!cwdRes.ok) return cwdRes.err

      const keyCheck = validateSafeSegment(req.key, 'key')
      if (!keyCheck.ok) return keyCheck.err

      const scopeCheck = validateOptionalScope(req)
      if (!scopeCheck.ok) return scopeCheck.err

      if (req.action !== 'list' && req.action !== 'add') {
        return apiErr('invalid_input', 'comments.action 必须是 list 或 add')
      }

      const sandboxCheck = assertMdWriteSandbox(cwdRes.canonicalRoot, scopeCheck)
      if (!sandboxCheck.ok) return sandboxCheck.err

      const effortId = scopeCheck.effort ?? scopeCheck.feature

      try {
        if (req.action === 'add') {
          if (typeof req.body !== 'string' || req.body.trim().length === 0) {
            return apiErr('invalid_input', '发表评论时 body 不能为空')
          }

          if (/^\d+$/.test(keyCheck.value)) {
            const commentRes = await assembly.ticketOps.handleCommentIssue({
              cwd: cwdRes.canonicalRoot,
              number: Number(keyCheck.value),
              body: req.body,
              ...(effortId ? { effortId } : {}),
            }) as Record<string, unknown> | null

            if (!commentRes || commentRes.ok !== true) {
              return mapHostErrorToApiErr(commentRes, '提交评论失败')
            }
            assembly.checks.markChainWrite()
          } else {
            const patchRes = await assembly.deckTools.exec(
              'deck_issue_patch',
              {
                key: keyCheck.value,
                comment: req.body,
                ...(effortId ? { effort: effortId } : {}),
              },
              { cwd: cwdRes.canonicalRoot },
            )
            if (patchRes.status !== 'ok' && patchRes.status !== 'partial') {
              return mapHostErrorToApiErr(patchRes, '提交评论失败')
            }
            assembly.checks.markChainWrite()
          }
          await refreshSnapshotAfterWrite(cwdRes.canonicalRoot)
        }

        if (/^\d+$/.test(keyCheck.value)) {
          const listRes = await assembly.ticketOps.handleIssueComments({
            cwd: cwdRes.canonicalRoot,
            number: Number(keyCheck.value),
            after: 0,
            ...(effortId ? { effortId } : {}),
          }) as Record<string, unknown> | null

          if (listRes && listRes.ok === true && Array.isArray(listRes.nodes)) {
            return apiOk({
              comments: listRes.nodes.filter((item): item is Record<string, unknown> => isPlainObject(item)),
            })
          }
          if (listRes && listRes.ok === false && req.action === 'list') {
            // 回落至 deck_issue_get 读取详情评论
          }
        }

        const full = await readFullTicketViaDeck(cwdRes.canonicalRoot, keyCheck.value, effortId, true)
        if (!full.ok) return full.err
        const commentsRaw = Array.isArray(full.ticket.comments) ? full.ticket.comments : []
        return apiOk({
          comments: commentsRaw.filter((item): item is Record<string, unknown> => isPlainObject(item)),
        })
      } catch (err) {
        return safeUnexpectedError(err, '处理工单评论失败')
      }
    },

    async mapDetail(req: TicketsMapDetailRequest): Promise<ApiResult<TicketsMapDetailData>> {
      if (!isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }
      const cwdRes = await requireExistingWorkspaceCwd(req.cwd, assembly)
      if (!cwdRes.ok) return cwdRes.err

      const keyCheck = validateSafeSegment(req.key, 'key')
      if (!keyCheck.ok) return keyCheck.err

      const scopeCheck = validateOptionalScope(req)
      if (!scopeCheck.ok) return scopeCheck.err

      const modeCheck = parseMapDetailMode(req.mode)
      if (!modeCheck.ok) return modeCheck.err

      const sandboxCheck = assertMdWriteSandbox(cwdRes.canonicalRoot, scopeCheck)
      if (!sandboxCheck.ok) return sandboxCheck.err

      const effortId = scopeCheck.effort ?? scopeCheck.feature
      const mode = modeCheck.mode

      try {
        // 1. projection / auto 模式先尝试读取本地 SQLite 容器投影，避免阻塞远端请求
        let projection: ParsedContainerProjection | null = null
        let projectionReason: string | undefined

        if (mode === 'projection' || mode === 'auto') {
          try {
            const projRes = await assembly.snapshotOps.handleContainerProjection({
              cwd: cwdRes.canonicalRoot,
              key: keyCheck.value,
              ...(effortId ? { effortId } : {}),
            })
            projection = parseContainerProjectionReply(projRes)
            if (!projection) {
              projectionReason = extractHostFailureReason(projRes, 'projection-miss')
            }
          } catch (projErr) {
            projectionReason = projErr instanceof Error ? projErr.message : 'projection-error'
          }

          if (mode === 'projection' && projection) {
            return apiOk({
              map: projection.map,
              children: projection.children,
              feedMeta: {
                source: 'projection',
                partial: false,
                truncated: false,
                totalCount: projection.totalCount,
                loadedCount: projection.loadedCount,
                ...(projection.stats ? { stats: projection.stats } : {}),
                fetchedAt: Date.now(),
              },
            })
          }
        }

        // 2. live 模式或 auto 模式拉取地图完整本体与最新实时子票
        let mapTicketRes: { ok: true; ticket: Record<string, unknown>; bodyDigest?: string } | { ok: false; err: ApiErr } | null = null
        let liveReason: string | undefined

        if (mode === 'live' || mode === 'auto') {
          const [ticketAttempt, subAttempt] = await Promise.all([
            readFullTicketViaDeck(cwdRes.canonicalRoot, keyCheck.value, effortId, false).catch((err) => ({
              ok: false as const,
              err: safeUnexpectedError(err, '读取地图详情失败') as ApiErr,
            })),
            assembly.ticketOps
              .handleMapTickets({
                cwd: cwdRes.canonicalRoot,
                key: keyCheck.value,
                ...(effortId ? { effortId } : {}),
              })
              .catch((err) => ({
                ok: false,
                error: err instanceof Error ? err.message : 'live-fetch-error',
              })),
          ])

          mapTicketRes = ticketAttempt
          const subRes = isPlainObject(subAttempt) ? subAttempt : null

          if (subRes && subRes.ok === true && Array.isArray(subRes.items)) {
            const children = subRes.items.filter((item): item is Record<string, unknown> => isPlainObject(item))
            const feedMeta = buildLiveFeedMeta(subRes, children.length)
            const mapBase: Record<string, unknown> = mapTicketRes.ok
              ? mapTicketRes.ticket
              : (projection ? projection.map : { key: keyCheck.value })

            return apiOk({
              map: {
                ...mapBase,
                ...(feedMeta.stats ? { stats: feedMeta.stats } : {}),
              },
              children,
              feedMeta,
            })
          }

          liveReason = extractHostFailureReason(subRes, 'live-fetch-failed')

          // 实时拉取失败但先前容器投影命中时，优雅降级返回投影结果并标记 partial
          if (projection) {
            const degradedMap = mapTicketRes.ok
              ? {
                  ...projection.map,
                  ...mapTicketRes.ticket,
                  ...(projection.stats ? { stats: projection.stats } : {}),
                }
              : projection.map

            return apiOk({
              map: degradedMap,
              children: projection.children,
              feedMeta: {
                source: 'projection',
                partial: true,
                truncated: false,
                totalCount: projection.totalCount,
                loadedCount: projection.loadedCount,
                ...(projection.stats ? { stats: projection.stats } : {}),
                stale: true,
                fetchedAt: Date.now(),
                reason: liveReason,
              },
            })
          }
        }

        // 3. 若投影与实时通道均未命中（或部分后端未实现 listSubIssues），回落 handleSnapshot 聚合
        const snapRes = await assembly.snapshotOps.handleSnapshot({
          cwd: cwdRes.canonicalRoot,
        }) as Record<string, unknown> | null

        const snapBody = snapRes && snapRes.ok === true
          ? (isPlainObject(snapRes.snapshot) ? snapRes.snapshot : snapRes)
          : null

        const children: Record<string, unknown>[] = []
        let matchedMap: Record<string, unknown> | null = null
        if (snapBody) {
          const maps = Array.isArray(snapBody.maps) ? snapBody.maps : []
          const foundMap = maps.find((m) => {
            if (!isPlainObject(m)) return false
            if (String(m.key ?? m.number ?? '') !== keyCheck.value) return false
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
              if (pk === keyCheck.value && String(iss.key ?? '') !== keyCheck.value) {
                children.push(iss)
              }
            }
          }
        }

        const hasTicket = Boolean(mapTicketRes && mapTicketRes.ok)
        if (!hasTicket && !matchedMap && children.length === 0) {
          if (mapTicketRes && !mapTicketRes.ok) {
            return mapTicketRes.err
          }
          return apiErr('workspace_not_found', `未找到地图投影或快照数据：${keyCheck.value}`)
        }

        const fallbackStats = matchedMap && isPlainObject(matchedMap.stats) ? matchedMap.stats : undefined
        const mapObj: Record<string, unknown> = {
          key: keyCheck.value,
          ...(matchedMap ?? {}),
          ...(mapTicketRes && mapTicketRes.ok ? mapTicketRes.ticket : {}),
          ...(fallbackStats ? { stats: fallbackStats } : {}),
        }

        return apiOk({
          map: mapObj,
          children,
          feedMeta: {
            source: 'snapshot-fallback',
            partial: true,
            truncated: false,
            totalCount: children.length,
            loadedCount: children.length,
            ...(fallbackStats ? { stats: fallbackStats } : {}),
            fetchedAt: Date.now(),
            reason: liveReason || projectionReason || 'snapshot-fallback',
          },
        })
      } catch (err) {
        return safeUnexpectedError(err, '读取地图详情失败')
      }
    },

    async handover(req: TicketsHandoverRequest): Promise<ApiResult<TicketsHandoverData>> {
      if (!isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }
      const cwdRes = await requireExistingWorkspaceCwd(req.cwd, assembly)
      if (!cwdRes.ok) return cwdRes.err

      const keyCheck = validateSafeSegment(req.key, 'key')
      if (!keyCheck.ok) return keyCheck.err

      const scopeCheck = validateOptionalScope(req)
      if (!scopeCheck.ok) return scopeCheck.err

      if (req.action !== 'read' && req.action !== 'write') {
        return apiErr('invalid_input', 'handover.action 必须是 read 或 write')
      }

      const handoffDirCheck = assertPathInsideRoot(
        cwdRes.canonicalRoot,
        path.join(cwdRes.canonicalRoot, '.scratch', 'handoff'),
      )
      if (!handoffDirCheck.ok) return handoffDirCheck.err

      try {
        if (req.action === 'read') {
          const latest = await assembly.ticketOps.handleHandoffLatest({
            cwd: cwdRes.canonicalRoot,
          }) as { ok?: boolean; file?: { name?: string; mtime?: number } | string | null } | null

          if (!latest || latest.ok !== true) {
            return mapHostErrorToApiErr(latest, '读取交接文档失败')
          }

          if (!latest.file) {
            return apiOk({ handover: null })
          }

          const fileName = typeof latest.file === 'string'
            ? latest.file
            : String(latest.file.name || '')
          const safeFile = validateSafeSegment(fileName, 'handoffFile', { allowDotInName: false })
          if (!safeFile.ok) {
            return apiOk({ handover: { key: keyCheck.value, name: fileName } })
          }

          const absFileCheck = assertPathInsideRoot(
            handoffDirCheck.resolved,
            path.join(handoffDirCheck.resolved, safeFile.value),
          )
          if (!absFileCheck.ok) return absFileCheck.err

          let content = ''
          try {
            content = await fsp.readFile(absFileCheck.resolved, 'utf8')
          } catch {
            content = ''
          }

          return apiOk({
            handover: {
              key: keyCheck.value,
              name: safeFile.value,
              mtime: typeof latest.file === 'object' ? latest.file.mtime ?? null : null,
              content,
            },
          })
        }

        if (typeof req.note !== 'string' || req.note.trim().length === 0) {
          return apiErr('invalid_input', '写入交接记录时 note 不能为空')
        }

        const safeSlug = keyCheck.value.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 40) || 'ticket'
        const fileName = `${Date.now()}-${safeSlug}.md`
        const targetCheck = assertPathInsideRoot(
          handoffDirCheck.resolved,
          path.join(handoffDirCheck.resolved, fileName),
        )
        if (!targetCheck.ok) return targetCheck.err

        await fsp.mkdir(handoffDirCheck.resolved, { recursive: true })
        await fsp.writeFile(targetCheck.resolved, req.note, 'utf8')

        return apiOk({
          handover: {
            key: keyCheck.value,
            name: fileName,
            mtime: Date.now(),
            content: req.note,
          },
        })
      } catch (err) {
        return safeUnexpectedError(err, '处理工单交接记录失败')
      }
    },

    async workRoute(req: TicketsWorkRouteRequest): Promise<ApiResult<TicketsWorkRouteData>> {
      if (req !== undefined && !isPlainObject(req)) {
        return apiErr('invalid_input', '请求体必须是 JSON 对象')
      }
      const includeStale = req?.includeStale === true

      let targetCwd: string | undefined
      if (typeof req?.cwd === 'string' && req.cwd.trim().length > 0) {
        const cwdRes = await requireExistingWorkspaceCwd(req.cwd, assembly)
        if (!cwdRes.ok) return cwdRes.err
        targetCwd = cwdRes.canonicalRoot
      }

      try {
        const raw = await assembly.ticketOps.readWorkRouteTable({
          ...(targetCwd ? { cwd: targetCwd } : {}),
          sessionId: 'sidecar-web',
        }) as Record<string, unknown> | null

        const entriesRaw = Array.isArray(raw?.items)
          ? raw.items
          : (Array.isArray(raw?.entries) ? raw.entries : (Array.isArray(raw?.routes) ? raw.routes : []))

        const routes = entriesRaw.filter((item): item is Record<string, unknown> => {
          if (!isPlainObject(item)) return false
          if (!includeStale && item.stale === true) return false
          return true
        })

        return apiOk({ routes })
      } catch (err) {
        return safeUnexpectedError(err, '读取在办工作路线失败')
      }
    },
  }
}
