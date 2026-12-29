// src/server/services/tickets-service.ts —— 域 4：工单详情、创建、修改、评论、地图投影、交接与工作路线服务。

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
  type TicketsMapDetailRequest,
  type TicketsPatchData,
  type TicketsPatchRequest,
  type TicketsWorkRouteData,
  type TicketsWorkRouteRequest,
} from '../../shared/api-contract/index.js'
import type { SidecarAssembly } from '../assembly.js'
import {
  isPlainObject,
  mapHostErrorToApiErr,
  requireExistingWorkspaceCwd,
  safeUnexpectedError,
  validateSafeSegment,
  validateSafeText,
} from './shared.js'
import { executeTicketsHandover } from './tickets-handover.js'
import {
  assertMdWriteSandbox,
  buildLiveFeedMeta,
  extractHostFailureReason,
  parseContainerProjectionReply,
  parseMapDetailMode,
  readFullTicketViaDeck,
  readMapFallbackFromSnapshot,
  refreshSnapshotAfterWrite,
  VALID_CREATE_KINDS,
  validateLabelArray,
  validateOptionalScope,
  type ParsedContainerProjection,
} from './tickets-helpers.js'
import { executeTicketsComments, executeTicketsPatch } from './tickets-mutations.js'

export interface TicketsService {
  detail(req: TicketsDetailRequest): Promise<ApiResult<TicketsDetailData>>
  create(req: TicketsCreateRequest): Promise<ApiResult<TicketsCreateData>>
  patch(req: TicketsPatchRequest): Promise<ApiResult<TicketsPatchData>>
  comments(req: TicketsCommentsRequest): Promise<ApiResult<TicketsCommentsData>>
  mapDetail(req: TicketsMapDetailRequest): Promise<ApiResult<TicketsMapDetailData>>
  handover(req: TicketsHandoverRequest): Promise<ApiResult<TicketsHandoverData>>
  workRoute(req: TicketsWorkRouteRequest): Promise<ApiResult<TicketsWorkRouteData>>
}

export function createTicketsService(assembly: SidecarAssembly): TicketsService {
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
          assembly,
          cwdRes.canonicalRoot,
          keyCheck.value,
          effortId,
          req.includeComments !== false,
        )
        if (deckAttempt.ok) {
          return apiOk({ ticket: deckAttempt.ticket })
        }

        if (/^\d+$/.test(keyCheck.value)) {
          const detailRes = (await assembly.ticketOps.handleIssueDetail({
            cwd: cwdRes.canonicalRoot,
            number: Number(keyCheck.value),
            ...(effortId ? { effortId } : {}),
          })) as Record<string, unknown> | null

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

      const titleCheck = validateSafeText(req.title, '工单标题（title）', { maxLen: 500 })
      if (!titleCheck.ok) return titleCheck.err
      if (typeof req.body === 'string') {
        const bodyCheck = validateSafeText(req.body, '工单正文（body）', { maxLen: 256 * 1024, allowMultilineWhitespace: true, allowEmpty: true })
        if (!bodyCheck.ok) return bodyCheck.err
      }
      if (typeof req.label === 'string' && req.label.trim()) {
        const labelCheck = validateSafeText(req.label, 'label', { maxLen: 100 })
        if (!labelCheck.ok) return labelCheck.err
      }
      let safeLabels: string[] | undefined
      if (req.labels !== undefined) {
        const labelsCheck = validateLabelArray(req.labels, 'labels')
        if (!labelsCheck.ok) return labelsCheck.err
        safeLabels = labelsCheck.value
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
          title: titleCheck.value.trim(),
          body: typeof req.body === 'string' ? req.body : '',
          ...(parentKey ? { parentKey } : {}),
          ...(effortId ? { effort: effortId } : {}),
          ...(typeof req.label === 'string' && req.label.trim() ? { label: req.label.trim() } : {}),
          ...(safeLabels ? { labels: safeLabels } : {}),
          ...(Array.isArray(req.blockedBy) ? { blockedBy: req.blockedBy } : {}),
        }

        const execRes = await assembly.deckTools.exec('deck_issue_create', execArgs, {
          cwd: cwdRes.canonicalRoot,
        })
        if (execRes.status !== 'ok' && execRes.status !== 'partial') {
          return mapHostErrorToApiErr(execRes, '创建工单失败')
        }

        assembly.checks.markChainWrite()
        const rev = await refreshSnapshotAfterWrite(assembly, cwdRes.canonicalRoot)
        const createRawData = (execRes as { data?: unknown }).data
        const data = isPlainObject(createRawData) ? createRawData : {}
        const ticket = isPlainObject(data.ticket) ? data.ticket : data
        const key = String(ticket.key ?? ticket.number ?? data.key ?? '').trim()

        return apiOk(
          { key, ticket: { ...ticket, ...(key ? { key } : {}) } },
          rev !== undefined ? { rev } : undefined,
        )
      } catch (err) {
        return safeUnexpectedError(err, '创建工单失败')
      }
    },

    async patch(req: TicketsPatchRequest): Promise<ApiResult<TicketsPatchData>> {
      return executeTicketsPatch(assembly, req)
    },

    async comments(req: TicketsCommentsRequest): Promise<ApiResult<TicketsCommentsData>> {
      return executeTicketsComments(assembly, req)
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
            if (!projection) projectionReason = extractHostFailureReason(projRes, 'projection-miss')
          } catch {
            projectionReason = 'projection-error'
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

        let mapTicketRes: { ok: true; ticket: Record<string, unknown>; bodyDigest?: string } | { ok: false; err: ApiErr } | null = null
        let liveReason: string | undefined

        if (mode === 'live' || mode === 'auto') {
          const [ticketAttempt, subAttempt] = await Promise.all([
            readFullTicketViaDeck(assembly, cwdRes.canonicalRoot, keyCheck.value, effortId, false).catch((err) => ({
              ok: false as const,
              err: safeUnexpectedError(err, '读取地图详情失败'),
            })),
            assembly.ticketOps
              .handleMapTickets({ cwd: cwdRes.canonicalRoot, key: keyCheck.value, ...(effortId ? { effortId } : {}) })
              .catch(() => ({ ok: false, reason: 'live-fetch-error' })),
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
              map: { ...mapBase, ...(feedMeta.stats ? { stats: feedMeta.stats } : {}) },
              children,
              feedMeta,
            })
          }

          liveReason = extractHostFailureReason(subRes, 'live-fetch-failed')
          if (projection) {
            const degradedMap = mapTicketRes.ok
              ? { ...projection.map, ...mapTicketRes.ticket, ...(projection.stats ? { stats: projection.stats } : {}) }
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

        const { children, matchedMap } = await readMapFallbackFromSnapshot(
          assembly,
          cwdRes.canonicalRoot,
          keyCheck.value,
          effortId,
        )
        const hasTicket = Boolean(mapTicketRes && mapTicketRes.ok)
        if (!hasTicket && !matchedMap && children.length === 0) {
          if (mapTicketRes && !mapTicketRes.ok) return mapTicketRes.err
          return apiErr('workspace_not_found', `未找到地图投影或快照数据：${keyCheck.value}`)
        }

        const fallbackStats = matchedMap && isPlainObject(matchedMap.stats) ? matchedMap.stats : undefined
        return apiOk({
          map: {
            key: keyCheck.value,
            ...(matchedMap ?? {}),
            ...(mapTicketRes && mapTicketRes.ok ? mapTicketRes.ticket : {}),
            ...(fallbackStats ? { stats: fallbackStats } : {}),
          },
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
      return executeTicketsHandover(assembly, req)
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
        const raw = (await assembly.ticketOps.readWorkRouteTable({
          ...(targetCwd ? { cwd: targetCwd } : {}),
          sessionId: 'sidecar-web',
        })) as Record<string, unknown> | null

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
