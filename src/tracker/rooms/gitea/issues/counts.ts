/**
 * src/tracker/rooms/gitea/issues/counts.ts —— Gitea 房间的工单计数实现（契约 `counts`）。
 *
 * 取数策略（最小出站优先 + 无头时诚实回退）：
 *   1. 无标签筛选时，调用 `requestIssuesHeadCount(ctx, id, 'open' | 'closed')`（`limit=1&page=1` + `-i`），
 *      优先从 `stderr`（兜底 `stdout`）解析 `X-Total-Count: <N>`；
 *   2. 带标签筛选时，`requestIssuesHeadCount` 不支持传 `labels`，改调 `requestIssuesList(..., { includeHeaders: true })`
 *      传 `type=issues&state=<open|closed>&labels=<...>&limit=1&page=1` 同样优先读 `X-Total-Count`；
 *   3. 当命令成功（`code === 0`）但响应头缺少 `X-Total-Count`（例如被反代剥离或测试桩未提供头）时，
 *      自动回退到常规分页列表拉取并经 `isPullRequestItem` 过滤后统计真实条数；
 *      若仍拿不全或传输/解析失败，一律整体失败，绝不猜测或捏造数字。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { ErrorKind } from '../../../contract/identity.js'
import type { OpContext } from '../../../contract/contexts.js'
import type { RepositoryRef } from '../../../contract/entities.js'
import type { ListFilter } from '../../../contract/inputs.js'
import type { Counts, OpResult } from '../../../contract/results.js'
import { fail } from '../../../kernel/preflight.js'
import { OUTBOUND_READ_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'
import { failGitea } from '../errors.js'
import { isPullRequestItem } from '../model/normalize.js'
import { repoRefId } from '../model/repo-identity.js'
import { looksLikeRepoPath } from '../repo/identity.js'
import { requestIssuesHeadCount, requestIssuesList } from '../requests.js'
import { emitReadDegraded } from '../support/read-log.js'
import {
  GITEA_PAGE_LIMIT,
  GITEA_SAFE_SCAN_MAX_PAGES,
  errMsg,
  normalizeLabelsFilter,
  parseJsonSafe,
  parseTotalCountHeader,
} from './shared.js'
import type { CtxLike } from './shared.js'

function narrowStateOf(filter: Partial<ListFilter> | null | undefined): 'open' | 'closed' | '' {
  const state = filter && typeof filter.state === 'string' ? filter.state.trim().toLowerCase() : ''
  return state === 'open' || state === 'closed' ? state : ''
}

type SingleCountOutcome =
  | { ok: true; count: number }
  | { ok: false; result: { ok: false; error: ReturnType<typeof fail>['error'] } }

async function fallbackListCount(
  ctx: CtxLike,
  id: string,
  state: 'open' | 'closed',
  labels: string[],
  t0: number,
): Promise<SingleCountOutcome> {
  let total = 0
  for (let page = 1; page <= GITEA_SAFE_SCAN_MAX_PAGES; page++) {
    const params = new URLSearchParams()
    params.set('type', 'issues')
    params.set('state', state)
    if (labels.length > 0) params.set('labels', labels.join(','))
    params.set('limit', String(GITEA_PAGE_LIMIT))
    params.set('page', String(page))
    const res = await requestIssuesList(ctx, id, params.toString(), { timeout: OUTBOUND_READ_TIMEOUT_MS })
    if (res.code !== 0) {
      emitReadDegraded(ctx as OpContext | null | undefined, 'counts', 'counts:transport', Date.now() - t0)
      return {
        ok: false,
        result: failGitea(res, res.stderr || res.stdout || `counts: 回退列表查询 ${state} 失败`, res, ctx),
      }
    }
    const parsed = parseJsonSafe(res.stdout)
    if (!Array.isArray(parsed)) {
      emitReadDegraded(ctx as OpContext | null | undefined, 'counts', 'counts:shape', Date.now() - t0)
      return {
        ok: false,
        result: fail(ERROR_KIND.PARSE as ErrorKind, `counts: 回退列表查询 ${state} 未返回数组`, res.stdout),
      }
    }
    for (const item of parsed) {
      if (!isPullRequestItem(item)) total += 1
    }
    if (parsed.length < GITEA_PAGE_LIMIT) {
      return { ok: true, count: total }
    }
  }
  emitReadDegraded(ctx as OpContext | null | undefined, 'counts', 'counts:stat', Date.now() - t0)
  return {
    ok: false,
    result: fail(ERROR_KIND.PARSE as ErrorKind, `counts: 回退列表超出 ${GITEA_SAFE_SCAN_MAX_PAGES} 页上限且缺少 X-Total-Count，拒绝猜测总数`, ''),
  }
}

async function countOneState(
  ctx: CtxLike,
  id: string,
  state: 'open' | 'closed',
  labels: string[],
  t0: number,
): Promise<SingleCountOutcome> {
  const res =
    labels.length === 0
      ? await requestIssuesHeadCount(ctx, id, state, OUTBOUND_READ_TIMEOUT_MS)
      : await requestIssuesList(
          ctx,
          id,
          (() => {
            const p = new URLSearchParams()
            p.set('type', 'issues')
            p.set('state', state)
            p.set('labels', labels.join(','))
            p.set('limit', '1')
            p.set('page', '1')
            return p.toString()
          })(),
          { includeHeaders: true, timeout: OUTBOUND_READ_TIMEOUT_MS },
        )

  if (res.code !== 0) {
    emitReadDegraded(ctx as OpContext | null | undefined, 'counts', 'counts:transport', Date.now() - t0)
    return {
      ok: false,
      result: failGitea(res, res.stderr || res.stdout || `counts: 查询 ${state} 总数失败`, res, ctx),
    }
  }

  const headerCount = parseTotalCountHeader(res.stdout, res.stderr)
  if (headerCount !== null) {
    return { ok: true, count: headerCount }
  }

  // 响应头缺少 X-Total-Count 时退回分页拉取，避免把缺失头当成 0 或伪造数字。
  return fallbackListCount(ctx, id, state, labels, t0)
}

/**
 * 统计指定 Gitea 仓库内符合条件的工单数量（不含 Pull Request）。
 * 支持按 `filter.state` 收窄与按 `filter.labels` 筛选；任一状态取数失败即整体失败。
 */
export async function counts(
  repo: RepositoryRef,
  filter: ListFilter | undefined,
  ctx: OpContext,
): Promise<OpResult<Counts>> {
  const t0 = Date.now()
  const id = repoRefId(repo)
  if (!looksLikeRepoPath(id)) {
    emitReadDegraded(ctx, 'counts', 'counts:repo-ref', Date.now() - t0)
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, `counts: 仓库标识缺失或不像是「owner/repo」：${id}`, repo)
  }

  const narrow = narrowStateOf(filter)
  const labels = normalizeLabelsFilter(filter)

  try {
    let open = 0
    let closed = 0

    if (narrow !== 'closed') {
      const openOutcome = await countOneState(ctx, id, 'open', labels, t0)
      if (!openOutcome.ok) return openOutcome.result
      open = openOutcome.count
    }

    if (narrow !== 'open') {
      const closedOutcome = await countOneState(ctx, id, 'closed', labels, t0)
      if (!closedOutcome.ok) return closedOutcome.result
      closed = closedOutcome.count
    }

    return {
      ok: true,
      data: {
        open,
        closed,
        total: open + closed,
      },
    }
  } catch (e: unknown) {
    emitReadDegraded(ctx, 'counts', 'counts:transport', Date.now() - t0)
    return failGitea(e, errMsg(e), e, ctx)
  }
}

export default { counts }
