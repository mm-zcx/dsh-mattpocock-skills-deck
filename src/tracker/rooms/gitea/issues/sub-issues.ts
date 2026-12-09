/**
 * src/tracker/rooms/gitea/issues/sub-issues.ts —— 拉取指定探索地图下的全部子票（契约 `listSubIssues`）。
 *
 * 实现方式：
 *   - 翻页扫描仓库全部开启与关闭议题（`type=issues&state=all&limit=50&page=...`），过滤 Pull Request；
 *   - 仅依据正文文件头隐藏标记 `<!-- DSH-PARENT: N -->`（含过渡期 `Part of #N`）归属出的 `issue.parentKey === mapKey` 筛选；
 *   - 单页失败时同页重试一次，仍失败则整趟报错，绝不把「读不出」画成空地图；
 *   - 最多装入 1000 张子票，撞上限如实置 `capped: true` 并记录 `subIssues:truncated`。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { ErrorKind } from '../../../contract/identity.js'
import type { OpContext } from '../../../contract/contexts.js'
import type { Issue } from '../../../contract/entities.js'
import type { OpResult, SubIssueList } from '../../../contract/results.js'
import { fail } from '../../../kernel/preflight.js'
import { OUTBOUND_READ_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'
import { classifyGiteaError, failGitea } from '../errors.js'
import { isPullRequestItem, normalizeIssue } from '../model/normalize.js'
import { repoRefId } from '../model/repo-identity.js'
import { looksLikeRepoPath } from '../repo/identity.js'
import { requestIssuesList } from '../requests.js'
import { emitReadDegraded } from '../support/read-log.js'
import { GITEA_PAGE_LIMIT, GITEA_SUB_ISSUES_MAX, asBag, errMsg, parseJsonSafe } from './shared.js'
import type { CtxLike, RepoLike } from './shared.js'

function textOf(v: unknown): string {
  if (v === null || v === undefined) return ''
  return String(v)
}

/**
 * 列出归属于 `mapKey` 的全部子票，并如实报告 `total`、`fetched`、`capped`、`missing` 与 `dropped`。
 */
export async function listSubIssues(
  repo: RepoLike,
  mapKey: unknown,
  opts: Record<string, never> | undefined,
  ctx: CtxLike | null | undefined,
): Promise<OpResult<SubIssueList>> {
  void opts
  const t0 = Date.now()
  const logCtx = ctx as OpContext | null | undefined
  const classifyCtx = ctx || undefined
  const id = repoRefId(repo)
  const key = textOf(mapKey).trim()

  if (!looksLikeRepoPath(id) || !key) {
    emitReadDegraded(logCtx, 'subIssues', 'subIssues:repo-ref', Date.now() - t0)
    return fail(
      ERROR_KIND.NOTFOUND as ErrorKind,
      `子票取数：repo.refId 或地图编号缺失、形状不对（repo=${id || '空'}，地图=${key || '空'}）`,
      '',
    )
  }

  try {
    const items: Issue[] = []
    let dropped = 0
    let capped = false
    let lastStdout = ''
    let page = 1

    for (;;) {
      const query = `type=issues&state=all&limit=${GITEA_PAGE_LIMIT}&page=${page}`
      let res = await requestIssuesList(ctx || {}, id, query, { timeout: OUTBOUND_READ_TIMEOUT_MS })
      if (res.code !== 0) {
        res = await requestIssuesList(ctx || {}, id, query, { timeout: OUTBOUND_READ_TIMEOUT_MS })
      }
      lastStdout = res.stdout

      if (res.code !== 0) {
        const verdict = classifyGiteaError(res, classifyCtx)
        const notfound = verdict.kind === (ERROR_KIND.NOTFOUND as ErrorKind)
        emitReadDegraded(logCtx, 'subIssues', notfound ? 'subIssues:notfound' : 'subIssues:page-fail', Date.now() - t0)
        return failGitea(
          res,
          notfound ? `子票取数：地图 #${key} 没找到（或没有权限看它）` : `子票取数：列表第 ${page} 页没取回来`,
          res,
          classifyCtx,
        )
      }

      const parsed = parseJsonSafe(res.stdout)
      if (!Array.isArray(parsed)) {
        emitReadDegraded(logCtx, 'subIssues', 'subIssues:json', Date.now() - t0)
        return fail(ERROR_KIND.PARSE as ErrorKind, `子票取数：列表第 ${page} 页回包不是合法数组`, res.stdout)
      }
      if (parsed.length === 0) break

      const rawCount = parsed.length
      for (const row of parsed) {
        if (isPullRequestItem(row)) continue
        const bag = asBag(row)
        if (!bag || !textOf(bag['number'] ?? bag['index']).trim()) {
          dropped += 1
          continue
        }
        try {
          const issue = normalizeIssue(bag)
          if (issue.parentKey === key) {
            if (items.length >= GITEA_SUB_ISSUES_MAX) {
              capped = true
              break
            }
            items.push(issue)
          }
        } catch {
          dropped += 1
        }
      }

      if (capped) break
      if (rawCount < GITEA_PAGE_LIMIT) break
      page += 1
    }

    if (dropped > 0 && items.length === 0) {
      emitReadDegraded(logCtx, 'subIssues', 'subIssues:shape', Date.now() - t0)
      return fail(
        ERROR_KIND.PARSE as ErrorKind,
        `子票取数：地图 #${key} 的候选行一行都没能算进去（${dropped} 行缺编号或形状不对）`,
        lastStdout,
      )
    }

    const fetched = items.length
    if (capped) emitReadDegraded(logCtx, 'subIssues', 'subIssues:truncated', Date.now() - t0)
    return {
      ok: true,
      data: {
        items,
        total: fetched,
        fetched,
        capped,
        missing: 0,
        dropped,
      },
    }
  } catch (e: unknown) {
    emitReadDegraded(logCtx, 'subIssues', 'subIssues:transport', Date.now() - t0)
    return failGitea(e, `子票取数：${errMsg(e).slice(0, 200)}`, e, classifyCtx)
  }
}

export default { listSubIssues }
