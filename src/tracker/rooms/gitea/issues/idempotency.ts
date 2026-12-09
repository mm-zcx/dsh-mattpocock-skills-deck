/**
 * src/tracker/rooms/gitea/issues/idempotency.ts —— Gitea 创建幂等锚写入与近窗回查。
 *
 * 契约约束：同一个 `idempotencyKey` 提交两次，远端最多只会建出一张票，且两次拿到同一个 `key`。
 * 唯一证据是票面正文 `body` 中的隐藏注释行 `<!-- DSH-IDEMPOTENCY-KEY: <key> -->`，
 * 命中判据统一复用 `src/refresh/contract/idempotency-keys.ts` 的 `matchAnchor`。
 *
 * 回查采用两条路：
 *   1. 快路：`GET /repos/{owner}/{repo}/issues?type=issues&state=open&q=<key>&limit=50&page=1`；
 *   2. 慢路：列出仓库最近打开的议题（最多翻两页共 100 张，检查近窗 `IDEMPOTENCY_LOOKBACK_MS` 内候选），
 *      不依赖服务端全文搜索索引，覆盖刚建成尚未来得及入索引的场景。
 * 只要慢路出错或扫满上限仍无法断定「确实未建」，一律返回 `ANCHOR_LOOKUP` 阶段失败，绝不冒险重复建票。
 */

import {
  anchorLineFor,
  anchorUnsupported,
  describeAnchorFailure,
  isAnchorHit,
  matchAnchor,
  stripAnchorLines,
} from '../../../../refresh/contract/idempotency-keys.js'
import type { AnchorCandidate, AnchorMatch } from '../../../../refresh/contract/idempotency-keys.js'
import type { ErrorKind } from '../../../contract/identity.js'
import type { Issue } from '../../../contract/entities.js'
import { TRACKER_ERROR_STAGE } from '../../../contract/results.js'
import type { TrackerError } from '../../../contract/results.js'
import { ERROR_KIND } from '../../../contract/vocabulary.js'
import { IDEMPOTENCY_LOOKBACK_MS, OUTBOUND_READ_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'
import { classifyGiteaError, hintFor } from '../errors.js'
import type { GiteaVerdict } from '../errors.js'
import { isPullRequestItem, normalizeIssue } from '../model/normalize.js'
import { repoRefId } from '../model/repo-identity.js'
import { looksLikeRepoPath } from '../repo/identity.js'
import { requestIssuesList } from '../requests.js'
import {
  GITEA_ANCHOR_SCAN_LIMIT,
  GITEA_PAGE_LIMIT,
  asBag,
  errMsg,
  parseJsonSafe,
} from './shared.js'
import type { CtxLike, RepoLike } from './shared.js'

/** 按锚回查的三态结论：未命中（可新建）、命中（复用旧票）、回查失败（绝不新建）。 */
export type LookupByAnchorResult =
  | { ok: true; hit: false; reason: string }
  | { ok: true; hit: true; issue: Issue }
  | { ok: false; error: TrackerError }

/**
 * 将幂等锚行写到正文开头；写入前先剥掉正文中已有的锚行，防止手写重复注释。
 * 不带 `key` 时原样返回正文。
 */
export function withAnchor(body: string, key: string | null | undefined): string {
  if (!key) return body
  return anchorLineFor(String(key)) + stripAnchorLines(body)
}

function parseIssueRows(text: string): Record<string, unknown>[] {
  const trimmed = String(text || '').trim()
  if (!trimmed) return []
  const parsed = parseJsonSafe(trimmed)
  if (!Array.isArray(parsed)) throw new Error('返回的不是一个列表')
  const out: Record<string, unknown>[] = []
  for (const item of parsed) {
    const bag = asBag(item)
    if (!bag || isPullRequestItem(bag)) continue
    out.push(bag)
  }
  return out
}

function toCandidate(raw: unknown): AnchorCandidate | null {
  const bag = asBag(raw)
  if (!bag || isPullRequestItem(bag)) return null
  const num = bag['number'] ?? bag['index']
  const key = num === undefined || num === null ? '' : String(num)
  if (!key) return null
  const body = typeof bag['body'] === 'string' ? bag['body'] : ''
  const out: AnchorCandidate = { key, body }
  if (bag['state'] === 'closed') out.state = 'closed'
  else if (bag['state']) out.state = 'open'
  return out
}

function createdAtMs(raw: unknown): number | null {
  const bag = asBag(raw)
  if (!bag) return null
  const v = bag['created_at'] ?? bag['createdAt']
  if (typeof v !== 'string' || !v) return null
  const ms = Date.parse(v)
  return Number.isFinite(ms) ? ms : null
}

function lookupFailure(
  verdict: GiteaVerdict | null | undefined,
  message: string,
  raw: string,
): { ok: false; error: TrackerError } {
  const native =
    '带锚创建的回查没能做成：' + String(message || '原因不明').slice(0, 500) + '。这一次没有建票。'
  return {
    ok: false,
    error: {
      kind: (verdict && verdict.kind) || (ERROR_KIND.UNSUPPORTED as ErrorKind),
      message: hintFor(verdict, native),
      raw: String(raw || ''),
      stage: TRACKER_ERROR_STAGE.ANCHOR_LOOKUP,
    },
  }
}

/**
 * 建票前按幂等锚回查 Gitea 仓库中是否已存在同锚的开启态议题。
 * 快路走 `?q=<key>` 关键词查询，慢路翻页扫描最近新建的开启态议题（覆盖近窗与搜索延迟）。
 */
export async function lookupByAnchor(
  repo: RepoLike,
  key: string,
  opCtx: CtxLike | null | undefined,
): Promise<LookupByAnchorResult> {
  const id = repoRefId(repo)
  if (!looksLikeRepoPath(id)) {
    return lookupFailure(
      { kind: ERROR_KIND.NOTFOUND as ErrorKind, fallback: false },
      '这个仓库的 refId 缺失或不像是「owner/repo」，回查无从做起',
      id,
    )
  }

  const refStr = repo && repo.refId ? String(repo.refId) : undefined

  // ① 快路：Gitea 议题列表 `q` 关键词搜索（限定 type=issues & state=open）
  let searchError: string | null = null
  try {
    const q = `type=issues&state=open&q=${encodeURIComponent(key)}&limit=${GITEA_PAGE_LIMIT}&page=1`
    const res = await requestIssuesList(opCtx || {}, id, q, { timeout: OUTBOUND_READ_TIMEOUT_MS })
    if (res.code !== 0) {
      searchError = res.stderr || res.stdout || '搜索接口报错'
    } else {
      const rows = parseIssueRows(res.stdout)
      const cands = rows.map(toCandidate).filter((x): x is AnchorCandidate => x !== null)
      const matched = matchAnchor(cands, refStr, key) as unknown as AnchorMatch
      if (isAnchorHit(matched)) {
        const found = rows.find((x) => String(x['number'] ?? x['index']) === String(matched.key)) || {}
        return { ok: true, hit: true, issue: normalizeIssue(found) }
      }
    }
  } catch (e: unknown) {
    searchError = errMsg(e)
  }

  // ② 慢路：按页扫描最近开启的议题（每页最多 50，最多扫 GITEA_ANCHOR_SCAN_LIMIT=100 条）
  let listError: string | null = null
  const nowMs = Date.now()
  const maxPages = Math.max(1, Math.ceil(GITEA_ANCHOR_SCAN_LIMIT / GITEA_PAGE_LIMIT))
  let scanned = 0
  let sawOlderThanLookback = false
  let lastPageFull = false

  try {
    for (let page = 1; page <= maxPages; page++) {
      const q = `type=issues&state=open&limit=${GITEA_PAGE_LIMIT}&page=${page}`
      const res = await requestIssuesList(opCtx || {}, id, q, { timeout: OUTBOUND_READ_TIMEOUT_MS })
      if (res.code !== 0) {
        listError = res.stderr || res.stdout || '列出议题时报错'
        break
      }
      const trimmed = String(res.stdout || '').trim()
      const parsed = trimmed ? parseJsonSafe(trimmed) : []
      if (!Array.isArray(parsed)) {
        throw new Error('返回的不是一个列表')
      }
      const rawCount = parsed.length
      for (const item of parsed) {
        scanned += 1
        const bag = asBag(item)
        if (!bag || isPullRequestItem(bag)) continue
        const cand = toCandidate(bag)
        if (cand) {
          const matched = matchAnchor([cand], refStr, key) as unknown as AnchorMatch
          if (isAnchorHit(matched)) {
            return { ok: true, hit: true, issue: normalizeIssue(bag) }
          }
        }
        const t = createdAtMs(bag)
        if (t !== null && t < nowMs - IDEMPOTENCY_LOOKBACK_MS) {
          sawOlderThanLookback = true
        }
      }
      lastPageFull = rawCount >= GITEA_PAGE_LIMIT
      if (!lastPageFull || scanned >= GITEA_ANCHOR_SCAN_LIMIT) break
    }
  } catch (e: unknown) {
    listError = errMsg(e)
  }

  if (searchError && listError) {
    const bothRaw = '搜索：' + searchError + '\n列表：' + listError
    return lookupFailure(
      classifyGiteaError({ message: listError }, opCtx ?? undefined),
      '搜索接口与列表接口都没跑通（搜索：' + searchError + '；列表：' + listError + '）',
      bothRaw,
    )
  }
  if (listError) {
    return lookupFailure(
      classifyGiteaError({ message: listError }, opCtx ?? undefined),
      '列表这条回查路没跑通（' + listError + '），而搜索接口没搜到不能算数',
      listError,
    )
  }
  // 扫满上限且所有候选都在回看窗口内（或无时间戳可确认已越过回看窗）时，诚实承认拿不准。
  if (lastPageFull && scanned >= GITEA_ANCHOR_SCAN_LIMIT && !sawOlderThanLookback) {
    return lookupFailure(
      { kind: ERROR_KIND.UNSUPPORTED as ErrorKind, fallback: false },
      '看完了最近 ' + scanned + ' 张开启议题还没找到这个锚，仓库近期建票更多，这次不敢断定「还没建过」',
      'scanned=' + scanned,
    )
  }

  const miss = matchAnchor([], refStr, key) as unknown as AnchorMatch
  return { ok: true, hit: false, reason: miss.reason }
}

/** 回查没做成时的统一说明文案。 */
export function describeLookupFailure(match: AnchorMatch | null | undefined): string {
  return describeAnchorFailure(match || anchorUnsupported('回查没有做成'))
}

export default { withAnchor, lookupByAnchor, describeLookupFailure }
