/**
 * src/tracker/rooms/gitea/issues/read.ts —— Gitea 议题读路径：`listIssues`、`getIssue` 与 `fetchRawIssue`。
 *
 * 协议要点：
 *   - 列表查询固定携带 `type=issues`、`state=open|closed|all`（缺省必须传 `all`）、`page`、`limit`（上限 50）；
 *   - 若 `filter.labels` 非空，则附带 `labels=<逗号分隔>`；
 *   - 每次返回的数组统一经 `isPullRequestItem` 做一次防御性过滤；
 *   - 单票详情按 `opts.comments` 决定是否拉取并翻页聚合 `/comments` 到 `raw.commentsList`。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { ErrorKind } from '../../../contract/identity.js'
import type { OpContext } from '../../../contract/contexts.js'
import type { Issue } from '../../../contract/entities.js'
import type { GetOpts, ListFilter } from '../../../contract/inputs.js'
import {
  LIST_TRUNCATED_REASON,
  TRACKER_ERROR_STAGE,
  type IssueListResult,
  type OpResult,
} from '../../../contract/results.js'
import { fail } from '../../../kernel/preflight.js'
import { OUTBOUND_READ_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'
import { failGitea } from '../errors.js'
import { isPullRequestItem, normalizeIssue } from '../model/normalize.js'
import { repoRefId } from '../model/repo-identity.js'
import { commentsPath } from '../queries.js'
import { looksLikeRepoPath } from '../repo/identity.js'
import { requestIssue, requestIssueComments, requestIssuesList } from '../requests.js'
import { emitReadDegraded } from '../support/read-log.js'
import {
  GITEA_LIST_MAX_PAGES,
  GITEA_PAGE_LIMIT,
  apiJson,
  asBag,
  errMsg,
  filterOutPullRequests,
  giteaStateParam,
  normalizeLabelsFilter,
  parseJsonSafe,
  sinceParamOf,
  toApiError,
} from './shared.js'
import type { CtxLike, RawBag, RepoLike } from './shared.js'

const COMMENTS_MAX = 200

/**
 * 按议题编号读取单张 Gitea 议题的原始 JSON 对象。
 * 供本文件 `getIssue`、同目录 `write.ts` 以及后续 `graph/` 模块复用；
 * 请求失败时抛出携带原始进程输出的 `ApiError`。
 */
export async function fetchRawIssue(
  opCtx: CtxLike | null | undefined,
  refId: string,
  key: string,
): Promise<RawBag | null> {
  const res = await requestIssue(opCtx || {}, refId, key, OUTBOUND_READ_TIMEOUT_MS)
  if (res.code !== 0) {
    throw toApiError(res.stderr || res.stdout || 'get issue failed', res.stderr, res.stdout, res.code)
  }
  const parsed = parseJsonSafe(res.stdout)
  return asBag(parsed)
}

function commentsWantOf(opts: GetOpts | null | undefined): number | null {
  const c = opts && opts.comments
  if (!c || typeof c.first !== 'number' || !Number.isFinite(c.first)) return null
  return Math.max(0, Math.min(COMMENTS_MAX, Math.floor(c.first)))
}

async function fetchCommentsPaginated(
  opCtx: CtxLike | null | undefined,
  refId: string,
  index: string | number,
  want: number,
): Promise<unknown[] | null> {
  const limit = Math.max(0, Math.min(COMMENTS_MAX, Math.floor(want)))
  const out: unknown[] = []
  if (limit === 0) return out
  let page = 1
  while (out.length < limit) {
    const perPage = Math.min(GITEA_PAGE_LIMIT, limit - out.length)
    const query = `page=${page}&limit=${perPage}`
    let rows: unknown
    try {
      rows = await apiJson(
        requestIssueComments(opCtx || {}, refId, index, query, OUTBOUND_READ_TIMEOUT_MS),
        commentsPath(refId, index, query),
      )
    } catch {
      return null
    }
    if (!Array.isArray(rows)) return null
    for (const row of rows) out.push(row)
    if (rows.length < perPage) break
    page += 1
  }
  return out.slice(0, limit)
}

/**
 * 为单张议题按需补齐评论列表（best-effort：评论拉取失败不阻塞主票面返回）。
 * 结果写入 `raw.commentsList`，保留 `raw.comments` 原有的数字评论总数以便 `normalizeIssue` 双取。
 */
export async function fetchAugment(
  opCtx: CtxLike | null | undefined,
  refId: string,
  raw: RawBag,
  commentsWant?: number | null,
): Promise<RawBag> {
  const idx = raw['number'] ?? raw['index']
  if (idx === undefined || idx === null) return raw
  const index = idx as string | number

  // first === 0：调用方明确只要总数不要正文，跳过 /comments 请求。
  if (commentsWant === 0) {
    return raw
  }

  if (commentsWant === undefined || commentsWant === null) {
    try {
      const comments = await apiJson(
        requestIssueComments(opCtx || {}, refId, index, '', OUTBOUND_READ_TIMEOUT_MS),
        commentsPath(refId, index),
      )
      if (Array.isArray(comments)) raw['commentsList'] = comments
    } catch {
      // 评论富化失败时仍返回主票面，避免详情页完全不可用。
    }
    return raw
  }

  const comments = await fetchCommentsPaginated(opCtx, refId, index, commentsWant)
  if (comments !== null) raw['commentsList'] = comments
  return raw
}

/**
 * 列出指定 Gitea 仓库中的议题（自动翻页并过滤 Pull Request）。
 * 撞到安全页上限（10 页 × 50 = 500 条）时如实置 `truncated: true` 并记录 `list:truncated`。
 */
export async function listIssues(
  ctx: CtxLike | null | undefined,
  repo: RepoLike,
  filter: ListFilter | null | undefined,
  opCtx: CtxLike | null | undefined,
): Promise<IssueListResult> {
  const startedAt = Date.now()
  const effective = (opCtx || ctx) as CtxLike | undefined
  const logCtx = effective as OpContext | null | undefined
  const id = repoRefId(repo)
  if (!looksLikeRepoPath(id)) {
    emitReadDegraded(logCtx, 'list', 'list:repo-ref', Date.now() - startedAt)
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'list: repo.refId missing or invalid', repo ?? '')
  }

  const state = giteaStateParam(filter)
  const labels = normalizeLabelsFilter(filter)
  const since = sinceParamOf(filter)

  const collected: RawBag[] = []
  let truncated = false

  try {
    for (let page = 1; page <= GITEA_LIST_MAX_PAGES; page++) {
      const params = new URLSearchParams()
      params.set('type', 'issues')
      params.set('state', state)
      if (labels.length > 0) params.set('labels', labels.join(','))
      if (since) params.set('since', since)
      params.set('page', String(page))
      params.set('limit', String(GITEA_PAGE_LIMIT))

      const res = await requestIssuesList(effective || {}, id, params.toString(), { timeout: OUTBOUND_READ_TIMEOUT_MS })
      if (res.code !== 0) {
        emitReadDegraded(logCtx, 'list', 'list:transport', Date.now() - startedAt)
        return failGitea(res, res.stderr || res.stdout || 'list failed', res, effective)
      }

      const parsed = parseJsonSafe(res.stdout)
      if (!Array.isArray(parsed)) {
        emitReadDegraded(logCtx, 'list', 'list:json', Date.now() - startedAt)
        return fail(ERROR_KIND.PARSE as ErrorKind, 'list returned non-array', res.stdout)
      }

      const rawCount = parsed.length
      for (const bag of filterOutPullRequests(parsed)) {
        collected.push(bag)
      }

      if (rawCount < GITEA_PAGE_LIMIT) break
      if (page === GITEA_LIST_MAX_PAGES) truncated = true
    }

    let rows = collected
    if (filter && Array.isArray(filter.keys) && filter.keys.length > 0) {
      const wantedKeys = new Set(filter.keys.map(String))
      rows = rows.filter((bag) => wantedKeys.has(String(bag['number'] ?? bag['key'] ?? '')))
    }

    let issues = rows.map((raw) => normalizeIssue(raw))
    if (filter && filter.type) {
      issues = issues.filter((it) => it.type === filter.type)
    }
    if (filter && 'parentKey' in filter && filter.parentKey !== undefined) {
      issues = issues.filter((it) => it.parentKey === filter.parentKey)
    }

    const out: IssueListResult = { ok: true, data: issues }
    if (truncated) {
      emitReadDegraded(logCtx, 'list', LIST_TRUNCATED_REASON, Date.now() - startedAt)
      out.truncated = true
    }
    return out
  } catch (err: unknown) {
    emitReadDegraded(logCtx, 'list', 'list:transport', Date.now() - startedAt)
    return failGitea(err, errMsg(err), err, effective)
  }
}

/**
 * 读取单张 Gitea 议题详情（含可选评论分页聚合与正文标记解析）。
 */
export async function getIssue(
  ctx: CtxLike | null | undefined,
  repo: RepoLike,
  key: string,
  opts: GetOpts | null | undefined,
  opCtx: CtxLike | null | undefined,
): Promise<OpResult<Issue>> {
  const startedAt = Date.now()
  const effective = (opCtx || ctx) as CtxLike | undefined
  const logCtx = effective as OpContext | null | undefined
  const id = repoRefId(repo)
  if (!looksLikeRepoPath(id)) {
    emitReadDegraded(logCtx, 'get', 'get:repo-ref', Date.now() - startedAt)
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'get: repo.refId missing or invalid', '')
  }
  const k = String(key ?? '').trim()
  if (!k) {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'get: key required', '', TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }

  try {
    const raw = await fetchRawIssue(effective, id, k)
    if (!raw) {
      emitReadDegraded(logCtx, 'get', 'get:shape', Date.now() - startedAt)
      return fail(ERROR_KIND.NOTFOUND as ErrorKind, `issue ${k} not found`, '')
    }
    if (isPullRequestItem(raw)) {
      emitReadDegraded(logCtx, 'get', 'get:shape', Date.now() - startedAt)
      return fail(ERROR_KIND.NOTFOUND as ErrorKind, `issue ${k} is a pull request, not an issue`, raw)
    }
    const want = commentsWantOf(opts)
    await fetchAugment(effective, id, raw, want)
    const issue = normalizeIssue(raw)
    return { ok: true, data: issue }
  } catch (err: unknown) {
    emitReadDegraded(logCtx, 'get', 'get:transport', Date.now() - startedAt)
    return failGitea(err, errMsg(err), err, effective)
  }
}
