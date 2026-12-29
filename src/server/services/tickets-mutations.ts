// src/server/services/tickets-mutations.ts —— 工单修改与评论写操作实现（保持 tickets-service.ts 精简可读）。

import {
  apiErr,
  apiOk,
  type ApiResult,
  type TicketsCommentsData,
  type TicketsCommentsRequest,
  type TicketsPatchData,
  type TicketsPatchRequest,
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
import {
  assertMdWriteSandbox,
  normalizeTicketFromDeckData,
  readFullTicketViaDeck,
  refreshSnapshotAfterWrite,
  validateLabelArray,
  validateOptionalScope,
} from './tickets-helpers.js'

function revMeta(rev: number | undefined): { rev: number } | undefined {
  return rev !== undefined ? { rev } : undefined
}

/** 处理工单属性修改、关闭与人类用户显式重开，并在成功后强制刷新快照透出 meta.rev。 */
export async function executeTicketsPatch(
  assembly: SidecarAssembly,
  req: TicketsPatchRequest,
): Promise<ApiResult<TicketsPatchData>> {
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
    let rev: number | undefined
    if (rawStatus === 'open' || patch.close === false) {
      const opened = (await assembly.hostAccess.openSession(cwdRes.canonicalRoot, {
        write: true,
        canWrite: true,
      })) as {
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

      const reopenRes = (await opened.call(async (session, opCtx) => {
        if (typeof session.reopen !== 'function') {
          return { ok: false, error: { kind: 'unsupported', message: '当前后端不支持重开工单' } }
        }
        return session.reopen(ref, keyCheck.value, opCtx)
      })) as { ok?: boolean } | null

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
    if (typeof patch.title === 'string') {
      const tCheck = validateSafeText(patch.title, 'title', { maxLen: 500, allowEmpty: true })
      if (!tCheck.ok) return tCheck.err
      deckArgs.title = tCheck.value
    }
    if (typeof patch.comment === 'string') {
      const cCheck = validateSafeText(patch.comment, 'comment', { maxLen: 64 * 1024, allowMultilineWhitespace: true, allowEmpty: true })
      if (!cCheck.ok) return cCheck.err
      deckArgs.comment = cCheck.value
    }
    if (Array.isArray(patch.addLabels)) {
      const lblCheck = validateLabelArray(patch.addLabels, 'addLabels')
      if (!lblCheck.ok) return lblCheck.err
      deckArgs.addLabels = lblCheck.value
    }
    if (Array.isArray(patch.removeLabels)) {
      const lblCheck = validateLabelArray(patch.removeLabels, 'removeLabels')
      if (!lblCheck.ok) return lblCheck.err
      deckArgs.removeLabels = lblCheck.value
    }
    if (Array.isArray(patch.labels) && !patch.addLabels && !patch.removeLabels) {
      const lblCheck = validateLabelArray(patch.labels, 'labels')
      if (!lblCheck.ok) return lblCheck.err
      deckArgs.addLabels = lblCheck.value
    }
    if (Array.isArray(patch.assignees)) deckArgs.assignees = patch.assignees
    if (isPlainObject(patch.progress)) deckArgs.progress = patch.progress
    if (isPlainObject(patch.originalWords)) deckArgs.originalWords = patch.originalWords
    if (rawStatus === 'closed' || patch.close === true) {
      deckArgs.close = true
      if (typeof patch.closeReason === 'string') {
        const crCheck = validateSafeText(patch.closeReason, 'closeReason', { maxLen: 4096, allowMultilineWhitespace: true, allowEmpty: true })
        if (!crCheck.ok) return crCheck.err
        deckArgs.closeReason = crCheck.value
      }
    }
    if (patch.resolveStatus === 'visible' || patch.resolveStatus === 'hidden') {
      deckArgs.resolveStatus = patch.resolveStatus
    }

    if (typeof patch.body === 'string') {
      const bCheck = validateSafeText(patch.body, 'body', { maxLen: 512 * 1024, allowMultilineWhitespace: true, allowEmpty: true })
      if (!bCheck.ok) return bCheck.err
      deckArgs.body = bCheck.value
      if (typeof patch.bodyDigest === 'string' && patch.bodyDigest.trim()) {
        deckArgs.bodyDigest = patch.bodyDigest.trim()
      } else {
        const latest = await readFullTicketViaDeck(assembly, cwdRes.canonicalRoot, keyCheck.value, effortId, false)
        if (latest.ok && latest.bodyDigest) deckArgs.bodyDigest = latest.bodyDigest
      }
    }

    const hasDeckMutations = Object.keys(deckArgs).some((k) => k !== 'key' && k !== 'effort')
    if (hasDeckMutations) {
      const patchRes = await assembly.deckTools.exec('deck_issue_patch', deckArgs, {
        cwd: cwdRes.canonicalRoot,
      })
      if (patchRes.status !== 'ok' && patchRes.status !== 'partial') {
        if (mutated) await refreshSnapshotAfterWrite(assembly, cwdRes.canonicalRoot)
        return mapHostErrorToApiErr(patchRes, '修改工单失败')
      }
      assembly.checks.markChainWrite()
      rev = await refreshSnapshotAfterWrite(assembly, cwdRes.canonicalRoot)

      const patchRawData = (patchRes as { data?: unknown }).data
      const data = isPlainObject(patchRawData) ? patchRawData : {}
      if (isPlainObject(data.ticket)) {
        return apiOk(
          { key: keyCheck.value, ticket: normalizeTicketFromDeckData(data) },
          revMeta(rev),
        )
      }
    } else if (mutated) {
      rev = await refreshSnapshotAfterWrite(assembly, cwdRes.canonicalRoot)
    }

    const refreshed = await readFullTicketViaDeck(assembly, cwdRes.canonicalRoot, keyCheck.value, effortId, true)
    if (refreshed.ok) {
      return apiOk({ key: keyCheck.value, ticket: refreshed.ticket }, revMeta(rev))
    }
    return apiOk({ key: keyCheck.value, ticket: { key: keyCheck.value } }, revMeta(rev))
  } catch (err) {
    return safeUnexpectedError(err, '修改工单失败')
  }
}

/** 处理工单评论列举与新增，新增后强制刷新快照并返回最新 meta.rev。 */
export async function executeTicketsComments(
  assembly: SidecarAssembly,
  req: TicketsCommentsRequest,
): Promise<ApiResult<TicketsCommentsData>> {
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
    let rev: number | undefined
    if (req.action === 'add') {
      const bodyCheck = validateSafeText(req.body, '评论正文（body）', { maxLen: 64 * 1024, allowMultilineWhitespace: true })
      if (!bodyCheck.ok) return bodyCheck.err

      if (/^\d+$/.test(keyCheck.value)) {
        const commentRes = (await assembly.ticketOps.handleCommentIssue({
          cwd: cwdRes.canonicalRoot,
          number: Number(keyCheck.value),
          body: req.body,
          ...(effortId ? { effortId } : {}),
        })) as Record<string, unknown> | null

        if (!commentRes || commentRes.ok !== true) {
          return mapHostErrorToApiErr(commentRes, '提交评论失败')
        }
        assembly.checks.markChainWrite()
      } else {
        const patchRes = await assembly.deckTools.exec(
          'deck_issue_patch',
          { key: keyCheck.value, comment: req.body, ...(effortId ? { effort: effortId } : {}) },
          { cwd: cwdRes.canonicalRoot },
        )
        if (patchRes.status !== 'ok' && patchRes.status !== 'partial') {
          return mapHostErrorToApiErr(patchRes, '提交评论失败')
        }
        assembly.checks.markChainWrite()
      }
      rev = await refreshSnapshotAfterWrite(assembly, cwdRes.canonicalRoot)
    }

    if (/^\d+$/.test(keyCheck.value)) {
      const listRes = (await assembly.ticketOps.handleIssueComments({
        cwd: cwdRes.canonicalRoot,
        number: Number(keyCheck.value),
        after: 0,
        ...(effortId ? { effortId } : {}),
      })) as Record<string, unknown> | null

      if (listRes && listRes.ok === true && Array.isArray(listRes.nodes)) {
        return apiOk(
          { comments: listRes.nodes.filter((item): item is Record<string, unknown> => isPlainObject(item)) },
          revMeta(rev),
        )
      }
    }

    const full = await readFullTicketViaDeck(assembly, cwdRes.canonicalRoot, keyCheck.value, effortId, true)
    if (!full.ok) return full.err
    const commentsRaw = Array.isArray(full.ticket.comments) ? full.ticket.comments : []
    return apiOk(
      { comments: commentsRaw.filter((item): item is Record<string, unknown> => isPlainObject(item)) },
      revMeta(rev),
    )
  } catch (err) {
    return safeUnexpectedError(err, '处理工单评论失败')
  }
}
