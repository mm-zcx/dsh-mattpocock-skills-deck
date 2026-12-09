/**
 * src/tracker/rooms/gitea/graph/membership.ts —— Gitea 房间亲缘挂载（`setParent`）与指派（`setAssignees`）。
 *
 * 约定说明：
 *   - Gitea 原生无父子议题层级，父子归属以正文文件头隐藏注释 `<!-- DSH-PARENT: <父票号> -->` 为唯一真源；
 *     `setParent` 禁止自环（立即返回 `ERROR_KIND.CONFLICT`），经 `requestIssue` 读正文、
 *     `rewriteDescriptionWithHiddenParent` 幂等改写（传 `null` 拆掉、传父票号挂上并顺手清理旧 `Part of #N`）、
 *     `requestUpdateIssue` 写回后再次经 `requestIssue` 回读核对语义一致；
 *   - Gitea 原生支持在 `PATCH /repos/{owner}/{repo}/issues/{index}` 直接传入 `{ assignees: string[] }`
 *     （登录名数组），无需像 GitLab 那样先查用户 ID；`setAssignees` 写入后将更新结果归一为契约 `Issue`
 *     （含更新后的 `assignees: Actor[]` 列表）返回，严格对齐 `contract/operations.ts`。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { Issue } from '../../../contract/entities.js'
import type { ErrorKind } from '../../../contract/identity.js'
import type { AssigneeInput, SetOpts } from '../../../contract/inputs.js'
import { TRACKER_ERROR_STAGE, type OpResult } from '../../../contract/results.js'
import { fail } from '../../../kernel/preflight.js'
import { failGitea } from '../errors.js'
import { rewriteDescriptionWithHiddenParent } from '../model/description-markers.js'
import { normalizeIssue } from '../model/normalize.js'
import { repoOwnerAndName, repoRefId } from '../model/repo-identity.js'
import { requestUpdateIssue } from '../requests.js'
import {
  errMsg,
  fetchRawIssue,
  parseJsonObject,
  rawBodyOf,
  rawUpdatedAt,
  type CtxLike,
  type RawBag,
  type RepoLike,
} from './read.js'
import { OUTBOUND_WRITE_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'

/** 从 `AssigneeInput[]` 中提取去重且非空的登录名列表。 */
function extractAssigneeLogins(assignees: AssigneeInput[] | null | undefined): string[] {
  if (!Array.isArray(assignees)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of assignees as unknown[]) {
    let login = ''
    if (typeof item === 'string') {
      login = item.trim()
    } else if (item !== null && typeof item === 'object') {
      const bag = item as RawBag
      if (typeof bag['login'] === 'string') login = bag['login'].trim()
    }
    if (!login || seen.has(login)) continue
    seen.add(login)
    out.push(login)
  }
  return out
}

/**
 * 设置或解除议题的父地图归属（契约操作 `setParent`）。
 *
 * - `parentKey === null` 表示解除父归属（移除文件头 `<!-- DSH-PARENT: N -->` 及旧式 `Part of #N`）；
 * - `parentKey === key` 为自环，立即返回 `ERROR_KIND.CONFLICT` 且不发出任何写请求；
 * - 写入后经 `requestIssue` 回读核对 `issue.parentKey`，对不上则返回 `ERROR_KIND.CONFLICT`。
 */
export async function setParent(
  repo: RepoLike,
  key: string,
  parentKey: string | null,
  opts: SetOpts | null | undefined,
  ctx: CtxLike | null | undefined,
): Promise<OpResult<Issue>> {
  const id = repoRefId(repo)
  if (!repoOwnerAndName(id)) {
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'setParent: repo.refId 缺失或不像是「owner/repo」', '')
  }

  const k = String(key ?? '').trim()
  if (!k) {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'setParent: key required', String(key ?? ''), TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }

  let want: string | null = null
  if (parentKey !== null) {
    const pk = String(parentKey).trim()
    if (!pk) {
      return fail(
        ERROR_KIND.PARSE as ErrorKind,
        'setParent: parentKey required',
        String(parentKey),
        TRACKER_ERROR_STAGE.INPUT_REFUSED,
      )
    }
    // 自环先判：子票不能挂载到自己身上。
    if (pk === k) {
      return fail(
        ERROR_KIND.CONFLICT as ErrorKind,
        'conflict: self-parent',
        JSON.stringify({ key: k, parentKey: pk }),
        TRACKER_ERROR_STAGE.INPUT_REFUSED,
      )
    }
    want = pk
  }

  try {
    const curRes = await fetchRawIssue(ctx, id, k)
    if (!curRes.ok) {
      return curRes.errorResult
    }
    const curRaw = curRes.data

    if (opts && typeof opts.expectedUpdatedAt === 'string' && opts.expectedUpdatedAt !== '') {
      const curUpdated = rawUpdatedAt(curRaw)
      if (curUpdated !== opts.expectedUpdatedAt) {
        return fail(
          ERROR_KIND.CONFLICT as ErrorKind,
          `conflict: expectedUpdatedAt mismatch (want ${opts.expectedUpdatedAt} got ${curUpdated})`,
          JSON.stringify(curRaw),
        )
      }
    }

    const oldBody = rawBodyOf(curRaw)
    const newBody = rewriteDescriptionWithHiddenParent(oldBody, want)

    if (newBody === oldBody) {
      // 正文已完全符合目标归属状态：若归一语义亦吻合则无需额外 PATCH，直接返回。
      const currentIssue = normalizeIssue(curRaw)
      if (currentIssue.parentKey === want) {
        return { ok: true, data: currentIssue }
      }
    } else {
      const putRes = await requestUpdateIssue(ctx || {}, id, k, { body: newBody }, OUTBOUND_WRITE_TIMEOUT_MS)
      if (putRes.code !== 0) {
        return failGitea(putRes, putRes.stderr || putRes.stdout || 'setParent failed', putRes, ctx || undefined)
      }
    }

    // 写后经 requestIssue 回读核对：确保远端真正落盘了目标父票标记。
    const backRes = await fetchRawIssue(ctx, id, k)
    if (!backRes.ok) {
      return backRes.errorResult
    }
    const issue = normalizeIssue(backRes.data)
    if (issue.parentKey !== want) {
      return fail(
        ERROR_KIND.CONFLICT as ErrorKind,
        `conflict: parent write readback mismatch (want ${want === null ? '无' : '#' + want} got ${issue.parentKey === null ? '无' : '#' + issue.parentKey})`,
        JSON.stringify(backRes.data),
      )
    }

    return { ok: true, data: issue }
  } catch (err: unknown) {
    return failGitea(err, errMsg(err), err, ctx || undefined)
  }
}

/**
 * 覆盖设置指定议题的指派人列表（契约操作 `setAssignees`）。
 *
 * 经 `requestUpdateIssue` 发送 `PATCH /repos/{owner}/{repo}/issues/{index}`（请求体 `{ assignees: string[] }`），
 * 并将服务端返回（或回读）的议题对象归一为契约 `OpResult<Issue>` 返回。
 */
export async function setAssignees(
  repo: RepoLike,
  key: string,
  assignees: AssigneeInput[],
  opts: SetOpts | null | undefined,
  ctx: CtxLike | null | undefined,
): Promise<OpResult<Issue>> {
  const id = repoRefId(repo)
  if (!repoOwnerAndName(id)) {
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'setAssignees: repo.refId 缺失或不像是「owner/repo」', '')
  }

  const k = String(key ?? '').trim()
  if (!k) {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'setAssignees: key required', String(key ?? ''), TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }

  const wanted = extractAssigneeLogins(assignees)

  try {
    if (opts && typeof opts.expectedUpdatedAt === 'string' && opts.expectedUpdatedAt !== '') {
      const curRes = await fetchRawIssue(ctx, id, k)
      if (!curRes.ok) {
        return curRes.errorResult
      }
      const curUpdated = rawUpdatedAt(curRes.data)
      if (curUpdated !== opts.expectedUpdatedAt) {
        return fail(
          ERROR_KIND.CONFLICT as ErrorKind,
          `conflict: expectedUpdatedAt mismatch (want ${opts.expectedUpdatedAt} got ${curUpdated})`,
          JSON.stringify(curRes.data),
        )
      }
    }

    const putRes = await requestUpdateIssue(ctx || {}, id, k, { assignees: wanted }, OUTBOUND_WRITE_TIMEOUT_MS)
    if (putRes.code !== 0) {
      return failGitea(putRes, putRes.stderr || putRes.stdout || 'setAssignees failed', putRes, ctx || undefined)
    }

    let updatedRaw = parseJsonObject(putRes.stdout)
    if (!updatedRaw) {
      // 若 PATCH 回包未返回完整 JSON（如仅返回空体），回读一次单票以拿到最新指派列表。
      const backRes = await fetchRawIssue(ctx, id, k)
      if (!backRes.ok) {
        return backRes.errorResult
      }
      updatedRaw = backRes.data
    }

    const issue = normalizeIssue(updatedRaw)
    return { ok: true, data: issue }
  } catch (err: unknown) {
    return failGitea(err, errMsg(err), err, ctx || undefined)
  }
}

export default { setParent, setAssignees }
