/**
 * src/tracker/rooms/gitea/issues/maps.ts —— Gitea 地图薄查（契约 `listMaps`）。
 *
 * 行为口径：
 *   - 向远端请求 `type=issues&state=all&labels=wayfinder:map&page=...&limit=50`（最多翻 10 页）；
 *   - 经 `isPullRequestItem` 过滤后，在内存中再按小写 `wayfinder:map` 标签做一次复核（与 GitHub / GitLab 同口径）；
 *   - 交出前按 `updatedAt` 倒序排列，缺时间沉底，同时间按抓取序稳定排序；
 *   - 单页失败整趟失败；撞到 10 页封顶仍有下一页时置 `truncated: true`。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { ErrorKind } from '../../../contract/identity.js'
import type { MapListResult, MapRow, OpResult } from '../../../contract/results.js'
import { fail } from '../../../kernel/preflight.js'
import { OUTBOUND_READ_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'
import { failGitea } from '../errors.js'
import { isPullRequestItem, normalizeIssue } from '../model/normalize.js'
import { repoRefId } from '../model/repo-identity.js'
import { looksLikeRepoPath } from '../repo/identity.js'
import { requestIssuesList } from '../requests.js'
import { GITEA_MAP_MAX_PAGES, GITEA_PAGE_LIMIT, errMsg, parseJsonSafe } from './shared.js'
import type { CtxLike, RepoLike } from './shared.js'

const MAP_LABEL = 'wayfinder:map'

function hasMapLabel(labels: unknown): boolean {
  if (!Array.isArray(labels)) return false
  return labels.some((item) => {
    const name = item !== null && typeof item === 'object' ? (item as { name?: unknown }).name : item
    return String(name || '').trim().toLowerCase() === MAP_LABEL
  })
}

/**
 * 一次拉取仓库中全部探索地图的薄行（`key` / `title` / `state` / `url`），按 `updatedAt` 倒序返回。
 */
export async function listMaps(
  repo: RepoLike,
  opCtx: CtxLike | null | undefined,
): Promise<OpResult<MapListResult>> {
  const id = repoRefId(repo)
  if (!looksLikeRepoPath(id)) {
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'listMaps: repo.refId missing or invalid', '')
  }

  const kept: Array<{ row: MapRow; updatedAt: string; seq: number }> = []
  let seq = 0
  let truncated = false

  try {
    for (let page = 1; page <= GITEA_MAP_MAX_PAGES; page++) {
      const params = new URLSearchParams()
      params.set('type', 'issues')
      params.set('state', 'all')
      params.set('labels', MAP_LABEL)
      params.set('page', String(page))
      params.set('limit', String(GITEA_PAGE_LIMIT))

      const res = await requestIssuesList(opCtx || {}, id, params.toString(), { timeout: OUTBOUND_READ_TIMEOUT_MS })
      if (res.code !== 0) {
        return failGitea(res, res.stderr || res.stdout || 'listMaps failed', res, opCtx ?? undefined)
      }

      const parsed = parseJsonSafe(res.stdout)
      if (!Array.isArray(parsed)) {
        return fail(ERROR_KIND.PARSE as ErrorKind, 'listMaps returned non-array', res.stdout)
      }

      const rawCount = parsed.length
      for (const raw of parsed) {
        if (isPullRequestItem(raw)) continue
        const issue = normalizeIssue(raw)
        if (issue.type !== 'map' && !hasMapLabel(issue.labels)) continue
        kept.push({
          row: {
            key: String(issue.key),
            title: issue.title,
            state: issue.state,
            url: issue.url,
          },
          updatedAt: typeof issue.updatedAt === 'string' ? issue.updatedAt : '',
          seq: seq++,
        })
      }

      if (rawCount < GITEA_PAGE_LIMIT) break
      if (page === GITEA_MAP_MAX_PAGES) truncated = true
    }
  } catch (err: unknown) {
    return failGitea(err, errMsg(err), err, opCtx ?? undefined)
  }

  kept.sort((a, b) => {
    if (a.updatedAt === b.updatedAt) return a.seq - b.seq
    if (!a.updatedAt) return 1
    if (!b.updatedAt) return -1
    return a.updatedAt < b.updatedAt ? 1 : -1
  })

  const rows = kept.map((k) => k.row)
  return {
    ok: true,
    data: {
      rows,
      total: rows.length,
      truncated,
    },
  }
}

export default { listMaps }
