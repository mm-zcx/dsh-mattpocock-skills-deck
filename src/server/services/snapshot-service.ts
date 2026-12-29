// src/server/services/snapshot-service.ts —— 域 3：快照读取、增量变化、手动刷新与通知历史服务。

import * as crypto from 'node:crypto'

import {
  apiErr,
  apiOk,
  DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE,
  type ApiErr,
  type ApiResult,
  type NotificationsAckData,
  type NotificationsAckRequest,
  type NotificationsListData,
  type NotificationsListRequest,
  type SnapshotChangesData,
  type SnapshotChangesRequest,
  type SnapshotReadData,
  type SnapshotReadRequest,
  type SnapshotRefreshData,
  type SnapshotRefreshRequest,
} from '../../shared/api-contract/index.js'
import type { SidecarAssembly } from '../assembly.js'
import { humanizeErrorMessage } from './error-sanitize.js'
import {
  hasInvalidControlChars,
  isPlainObject,
  mapHostErrorToApiErr,
  requireExistingWorkspaceCwd,
  safeUnexpectedError,
} from './shared.js'

export interface SnapshotChangesContext {
  readonly backgroundPoll?: boolean
}

export interface SnapshotService {
  read(req: SnapshotReadRequest): Promise<ApiResult<SnapshotReadData>>
  changes(req: SnapshotChangesRequest, ctx?: SnapshotChangesContext): Promise<ApiResult<SnapshotChangesData>>
  refresh(req: SnapshotRefreshRequest): Promise<ApiResult<SnapshotRefreshData>>
  listNotifications(req: NotificationsListRequest): Promise<ApiResult<NotificationsListData>>
  ackNotifications(req: NotificationsAckRequest): Promise<ApiResult<NotificationsAckData>>
}

function computeSnapshotEtag(canonicalRoot: string, rev: number): string {
  const digest = crypto
    .createHash('sha256')
    .update(`${canonicalRoot}\0${rev}`)
    .digest('hex')
    .slice(0, 16)
  return `snap-${digest}`
}

function sqliteUnavailableError(assembly: SidecarAssembly): ApiErr {
  const safeReason = assembly.runtime.sqliteError
    ? humanizeErrorMessage(assembly.runtime.sqliteError, '当前运行环境缺少内置 SQLite 组件')
    : ''
  const errDetail = safeReason ? `（${safeReason}）` : ''
  return apiErr(
    'runtime_unavailable',
    `内置 SQLite（node:sqlite）不可用，无法执行本地工作区快照读写${errDetail}。`,
    {
      detail: {
        diagnosticCode: DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE,
        runtime: assembly.runtime,
      },
    },
  )
}

/** 优先采用响应自带的有效非负版本号；缺省时安全补查 SQLite 真版本号，避免把未知版本伪造成 0。 */
async function resolveSnapshotRev(
  assembly: SidecarAssembly,
  canonicalRoot: string,
  candidate: unknown,
  fallbackRev: number,
): Promise<number> {
  if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0) {
    return Math.floor(candidate)
  }
  if (typeof assembly.snapshotOps?.handleSnapshotVersion === 'function') {
    try {
      const verRes = (await assembly.snapshotOps.handleSnapshotVersion({
        cwd: canonicalRoot,
      })) as Record<string, unknown> | null
      if (verRes && typeof verRes.version === 'number' && Number.isFinite(verRes.version) && verRes.version >= 0) {
        return Math.floor(verRes.version)
      }
    } catch {
      // 版本补读失败时沿用安全兜底值
    }
  }
  return fallbackRev
}

function projectViewSnapshot(
  raw: Record<string, unknown>,
  view: SnapshotReadRequest['view'],
): Record<string, unknown> {
  if (!view || view === 'board') return raw
  if (view === 'maps') {
    return {
      maps: raw.maps ?? [],
      repository: raw.repository ?? null,
      selection: raw.selection ?? null,
      deck: raw.deck ?? null,
      version: raw.version ?? null,
    }
  }
  return {
    repository: raw.repository ?? null,
    selection: raw.selection ?? null,
    deck: raw.deck ?? null,
    refresh: raw.refresh ?? null,
    updatedAt: raw.updatedAt ?? null,
    version: raw.version ?? null,
  }
}

const MAX_ACK_IDS_CACHE = 2000

export function createSnapshotService(assembly: SidecarAssembly): SnapshotService {
  const acknowledgedIds = new Set<string>()
  let ackAllTimestamp = 0

  function markAcknowledged(id: string): void {
    acknowledgedIds.add(id)
    while (acknowledgedIds.size > MAX_ACK_IDS_CACHE) {
      const oldest = acknowledgedIds.values().next().value
      if (oldest === undefined) break
      acknowledgedIds.delete(oldest)
    }
  }

  function notificationIdOf(item: Record<string, unknown>, idx: number): string {
    if (typeof item.id === 'string' && item.id) return item.id
    return `${String(item.at || item.ts || 0)}-${String(item.kind || item.event || idx)}`
  }

  return {
    async read(req: SnapshotReadRequest): Promise<ApiResult<SnapshotReadData>> {
      try {
        if (!assembly.runtime.sqliteAvailable) {
          return sqliteUnavailableError(assembly)
        }
        if (!isPlainObject(req)) {
          return apiErr('invalid_input', 'snapshot.read 请求体必须是 JSON 对象')
        }
        const cwdCheck = await requireExistingWorkspaceCwd(req.cwd, assembly)
        if (!cwdCheck.ok) return cwdCheck.err

        const raw = (await assembly.snapshotOps.handleSnapshot({
          cwd: cwdCheck.canonicalRoot,
        })) as Record<string, unknown> | null

        if (!raw || raw.ok === false) {
          return mapHostErrorToApiErr(raw, '读取工作区快照失败')
        }

        const selection = (raw.selection && typeof raw.selection === 'object' ? raw.selection : null) as Record<string, unknown> | null
        const repository = (raw.repository && typeof raw.repository === 'object' ? raw.repository : null) as Record<string, unknown> | null
        const backendId = (typeof selection?.backendId === 'string' && selection.backendId)
          ? selection.backendId
          : (typeof repository?.backend === 'string' && repository.backend ? repository.backend : null)
        const rev = await resolveSnapshotRev(assembly, cwdCheck.canonicalRoot, raw.version, 0)
        const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : null

        return apiOk(
          {
            cwd: cwdCheck.canonicalRoot,
            backendId,
            rev,
            snapshot: projectViewSnapshot(raw, req.view),
            updatedAt,
          },
          {
            rev,
            degraded: Boolean(raw.fallback),
          },
        )
      } catch (err) {
        return safeUnexpectedError(err, '读取快照失败')
      }
    },

    async changes(
      req: SnapshotChangesRequest,
      ctx?: SnapshotChangesContext,
    ): Promise<ApiResult<SnapshotChangesData>> {
      try {
        if (!assembly.runtime.sqliteAvailable) {
          return sqliteUnavailableError(assembly)
        }
        if (!isPlainObject(req)) {
          return apiErr('invalid_input', 'snapshot.changes 请求体必须是 JSON 对象')
        }
        const cwdCheck = await requireExistingWorkspaceCwd(req.cwd, assembly)
        if (!cwdCheck.ok) return cwdCheck.err

        if (typeof req.sinceRev !== 'number' || !Number.isFinite(req.sinceRev) || req.sinceRev < 0) {
          return apiErr('invalid_input', 'sinceRev 必须是非负数字')
        }
        if (req.etag !== undefined && (typeof req.etag !== 'string' || req.etag.length > 128 || hasInvalidControlChars(req.etag))) {
          return apiErr('invalid_input', 'etag 必须是合法字符串')
        }

        const sinceVersion = Math.floor(req.sinceRev)
        const res = (await assembly.snapshotOps.handleSnapshotChanges({
          cwd: cwdCheck.canonicalRoot,
          sinceVersion,
          ...(ctx?.backgroundPoll ? { backgroundPoll: true } : {}),
        })) as Record<string, unknown> | null

        if (!res || res.ok === false) {
          return mapHostErrorToApiErr(res, '查询快照增量变化失败')
        }

        const rev = await resolveSnapshotRev(assembly, cwdCheck.canonicalRoot, res.version, sinceVersion)
        const full = Boolean(res.full)
        const hasChangedItems = Array.isArray(res.changed) ? res.changed.length > 0 : Boolean(res.changed)
        const hasMissingItems = Array.isArray(res.missing) && res.missing.length > 0
        const hasRows = Array.isArray(res.rows) && res.rows.length > 0
        const revAdvanced = rev !== sinceVersion
        const changed = Boolean(full || hasChangedItems || hasMissingItems || hasRows || revAdvanced)
        const etag = computeSnapshotEtag(cwdCheck.canonicalRoot, rev)

        if (!changed && typeof req.etag === 'string' && req.etag === etag) {
          return apiOk(
            {
              cwd: cwdCheck.canonicalRoot,
              rev,
              changed: false,
              unchanged: true,
              etag,
            },
            { rev },
          )
        }

        const snapshot = full ? res : (changed ? res : undefined)

        return apiOk(
          {
            cwd: cwdCheck.canonicalRoot,
            rev,
            changed,
            etag,
            unchanged: !changed,
            full,
            ...(snapshot !== undefined ? { snapshot } : {}),
          },
          { rev },
        )
      } catch (err) {
        return safeUnexpectedError(err, '查询快照增量变更失败')
      }
    },

    async refresh(req: SnapshotRefreshRequest): Promise<ApiResult<SnapshotRefreshData>> {
      try {
        if (!assembly.runtime.sqliteAvailable) {
          return sqliteUnavailableError(assembly)
        }
        if (!isPlainObject(req)) {
          return apiErr('invalid_input', 'snapshot.refresh 请求体必须是 JSON 对象')
        }
        const cwdCheck = await requireExistingWorkspaceCwd(req.cwd, assembly)
        if (!cwdCheck.ok) return cwdCheck.err

        const rawReason = typeof req.reason === 'string' && req.reason.trim() ? req.reason.trim() : 'manual'
        if (rawReason.length > 64 || hasInvalidControlChars(rawReason)) {
          return apiErr('invalid_input', 'refresh.reason 含非法控制字符或超过长度上限')
        }

        const res = (await assembly.snapshotOps.handleRefresh({
          cwd: cwdCheck.canonicalRoot,
          force: req.force !== false,
          reason: rawReason,
        })) as Record<string, unknown> | null

        if (!res || res.ok === false) {
          return mapHostErrorToApiErr(res, '刷新工作区快照失败')
        }

        const rev = await resolveSnapshotRev(assembly, cwdCheck.canonicalRoot, res.version, 0)
        return apiOk(
          {
            cwd: cwdCheck.canonicalRoot,
            accepted: true,
            rev,
          },
          { rev },
        )
      } catch (err) {
        return safeUnexpectedError(err, '刷新工作区快照失败')
      }
    },

    async listNotifications(req: NotificationsListRequest): Promise<ApiResult<NotificationsListData>> {
      try {
        if (req !== undefined && !isPlainObject(req)) {
          return apiErr('invalid_input', 'notifications.list 请求体必须是 JSON 对象')
        }
        let targetCwd = ''
        if (req?.cwd !== undefined && req.cwd !== '') {
          const cwdCheck = await requireExistingWorkspaceCwd(req.cwd, assembly)
          if (!cwdCheck.ok) return cwdCheck.err
          targetCwd = cwdCheck.canonicalRoot
        }

        const raw = (await assembly.notifications.handleNotifications(
          targetCwd ? { cwd: targetCwd } : {},
        )) as { ok?: boolean; events?: Array<Record<string, unknown>> } | null

        const allEvents = Array.isArray(raw?.events) ? raw.events : []
        const limit = typeof req?.limit === 'number' && Number.isInteger(req.limit) && req.limit > 0
          ? Math.min(req.limit, 500)
          : allEvents.length

        const items = allEvents.slice(0, limit).map((item, idx) => {
          const id = notificationIdOf(item, idx)
          const at = typeof item.at === 'number' ? item.at : (typeof item.ts === 'number' ? item.ts : 0)
          const read = acknowledgedIds.has(id) || (ackAllTimestamp > 0 && at > 0 && at <= ackAllTimestamp)
          return {
            ...item,
            id,
            read,
          }
        })

        const unreadCount = items.reduce((sum, item) => sum + (item.read ? 0 : 1), 0)
        return apiOk({ items, unreadCount })
      } catch (err) {
        return safeUnexpectedError(err, '读取通知列表失败')
      }
    },

    async ackNotifications(req: NotificationsAckRequest): Promise<ApiResult<NotificationsAckData>> {
      try {
        if (req !== undefined && !isPlainObject(req)) {
          return apiErr('invalid_input', 'notifications.ack 请求体必须是 JSON 对象')
        }
        let targetCwd = ''
        if (req?.cwd !== undefined && req.cwd !== '') {
          const cwdCheck = await requireExistingWorkspaceCwd(req.cwd, assembly)
          if (!cwdCheck.ok) return cwdCheck.err
          targetCwd = cwdCheck.canonicalRoot
        }

        if (req?.all === true) {
          ackAllTimestamp = Date.now()
          const raw = (await assembly.notifications.handleNotifications(
            targetCwd ? { cwd: targetCwd } : {},
          )) as { events?: Array<Record<string, unknown>> } | null
          const events = Array.isArray(raw?.events) ? raw.events : []
          events.forEach((item, idx) => markAcknowledged(notificationIdOf(item, idx)))
          return apiOk({ acknowledged: events.length })
        }

        const ids = Array.isArray(req?.ids) ? req.ids.slice(0, 500) : []
        let count = 0
        for (const id of ids) {
          if (typeof id === 'string') {
            const clean = id.trim()
            if (clean && clean.length <= 256 && !hasInvalidControlChars(clean)) {
              markAcknowledged(clean)
              count += 1
            }
          }
        }
        return apiOk({ acknowledged: count })
      } catch (err) {
        return safeUnexpectedError(err, '确认通知已读失败')
      }
    },
  }
}
