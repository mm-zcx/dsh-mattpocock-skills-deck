/**
 * src/tracker/rooms/gitea/issues/pages.ts —— Gitea 按页取票实现（契约 `listPage`）。
 *
 * 分页与游标约定：
 *   - 游标为十进制正整数页码字符串（`"1"`、`"2"`…），缺省/空串按第一页处理；非法游标按 `listPage:cursor` 报错；
 *   - 单页条数受 Gitea REST `limit` 上限 50 约束（`Math.min(limit, 200, 50)`）；
 *   - 优先从本次 `-i` 响应头直接读取 `X-Total-Count` 作为 `total`，若响应头缺失则回退调用同房 `counts`；
 *   - 任一行无法归一或总数取不到时整体失败，绝不返回残缺页。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { ErrorKind } from '../../../contract/identity.js'
import type { OpContext } from '../../../contract/contexts.js'
import type { Issue, RepositoryRef } from '../../../contract/entities.js'
import type { ListFilter, PageOpts } from '../../../contract/inputs.js'
import type { OpResult, PageResult } from '../../../contract/results.js'
import { fail } from '../../../kernel/preflight.js'
import { OUTBOUND_READ_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'
import { failGitea } from '../errors.js'
import { isPullRequestItem, normalizeIssue } from '../model/normalize.js'
import { repoRefId } from '../model/repo-identity.js'
import { looksLikeRepoPath } from '../repo/identity.js'
import { requestIssuesList } from '../requests.js'
import { emitReadDegraded } from '../support/read-log.js'
import { counts } from './counts.js'
import {
  CONTRACT_PAGE_DEFAULT_LIMIT,
  CONTRACT_PAGE_MAX_LIMIT,
  GITEA_PAGE_LIMIT,
  asBag,
  errMsg,
  giteaStateParam,
  normalizeLabelsFilter,
  parseJsonSafe,
  parseTotalCountHeader,
  sinceParamOf,
} from './shared.js'

function limitOf(opts: Partial<PageOpts> | null | undefined): number {
  const limit = asBag(opts)?.['limit']
  if (typeof limit !== 'number' || !Number.isFinite(limit) || Math.floor(limit) !== limit || limit <= 0) {
    return CONTRACT_PAGE_DEFAULT_LIMIT
  }
  return Math.min(limit, CONTRACT_PAGE_MAX_LIMIT, GITEA_PAGE_LIMIT)
}

function cursorOf(opts: Partial<PageOpts> | null | undefined): string {
  const cursor = asBag(opts)?.['cursor']
  return typeof cursor === 'string' ? cursor.trim() : ''
}

function pageNumberOf(cursor: string): number | null {
  if (!/^[0-9]+$/.test(cursor)) return null
  const page = Number(cursor)
  return Number.isSafeInteger(page) && page >= 1 ? page : null
}

/**
 * 按页拉取 Gitea 议题列表，返回本页归一后的 `Issue[]`、下一页游标及同筛选口径总数。
 */
export async function listPage(
  repo: RepositoryRef,
  filter: ListFilter | undefined,
  opts: PageOpts | undefined,
  ctx: OpContext,
): Promise<OpResult<PageResult>> {
  const t0 = Date.now()
  const id = repoRefId(repo)
  if (!looksLikeRepoPath(id)) {
    emitReadDegraded(ctx, 'listPage', 'listPage:repo-ref', Date.now() - t0)
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, `listPage: 仓库标识缺失或不像是「owner/repo」：${id}`, repo)
  }

  const perPage = limitOf(opts)
  const cursor = cursorOf(opts)
  const page = cursor ? pageNumberOf(cursor) : 1
  if (page === null) {
    emitReadDegraded(ctx, 'listPage', 'listPage:cursor', Date.now() - t0)
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, `listPage: 游标已失效，请重新加载（${cursor.slice(0, 200)}）`, cursor)
  }

  const state = giteaStateParam(filter)
  const labels = normalizeLabelsFilter(filter)
  const since = sinceParamOf(filter)

  const params = new URLSearchParams()
  params.set('type', 'issues')
  params.set('state', state)
  if (labels.length > 0) params.set('labels', labels.join(','))
  if (since) params.set('since', since)
  params.set('page', String(page))
  params.set('limit', String(perPage))

  try {
    const res = await requestIssuesList(ctx, id, params.toString(), {
      includeHeaders: true,
      timeout: OUTBOUND_READ_TIMEOUT_MS,
    })
    if (res.code !== 0) {
      emitReadDegraded(ctx, 'listPage', 'listPage:transport', Date.now() - t0)
      return failGitea(res, res.stderr || res.stdout || 'listPage: 查询议题页失败', res, ctx)
    }

    const parsed = parseJsonSafe(res.stdout)
    if (parsed === null && res.stdout.trim() !== 'null') {
      emitReadDegraded(ctx, 'listPage', 'listPage:json', Date.now() - t0)
      return fail(ERROR_KIND.PARSE as ErrorKind, 'listPage: 回包不是合法 JSON', res)
    }
    if (!Array.isArray(parsed)) {
      emitReadDegraded(ctx, 'listPage', 'listPage:shape', Date.now() - t0)
      return fail(ERROR_KIND.PARSE as ErrorKind, 'listPage: 回包不是数组', res.stdout)
    }

    const rawCount = parsed.length
    const items: Issue[] = []
    for (const row of parsed) {
      if (isPullRequestItem(row)) continue
      const bag = asBag(row)
      if (!bag) {
        emitReadDegraded(ctx, 'listPage', 'listPage:shape', Date.now() - t0)
        return fail(ERROR_KIND.PARSE as ErrorKind, 'listPage: 存在非对象列表项', row)
      }
      try {
        items.push(normalizeIssue(bag))
      } catch (e: unknown) {
        emitReadDegraded(ctx, 'listPage', 'listPage:shape', Date.now() - t0)
        return fail(ERROR_KIND.PARSE as ErrorKind, `listPage: 有一行归一不成一张票 ${errMsg(e).slice(0, 200)}`, row)
      }
    }

    let total = parseTotalCountHeader(res.stdout, res.stderr)
    if (total === null) {
      const counted = await counts(repo, filter, ctx)
      if (!counted.ok) {
        emitReadDegraded(ctx, 'listPage', 'listPage:total', Date.now() - t0)
        return { ok: false, error: counted.error }
      }
      total = counted.data.total
    }

    const nextCursor = rawCount >= perPage ? String(page + 1) : null
    return {
      ok: true,
      data: {
        items,
        nextCursor,
        total,
      },
    }
  } catch (e: unknown) {
    emitReadDegraded(ctx, 'listPage', 'listPage:transport', Date.now() - t0)
    return failGitea(e, errMsg(e), e, ctx)
  }
}

export default { listPage }
