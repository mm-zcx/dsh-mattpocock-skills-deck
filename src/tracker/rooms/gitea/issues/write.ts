/**
 * src/tracker/rooms/gitea/issues/write.ts —— Gitea 议题写路径：`createIssue`、`updateIssue`、`closeIssue`、`reopenIssue`。
 *
 * 关键适配：
 *   1. `createIssue`：
 *      - 校验 `idempotencyKey` 并按锚先做近窗回查（命中直接复用旧票，绝不重复新建）；
 *      - 写入幂等锚与 `parentKey` 隐藏注释（`rewriteDescriptionWithHiddenParent`）；
 *      - 通过 `requestLabelsList` 将标签名解析为 Gitea 所需的数字 ID（缺失自动调用 `requestCreateLabel` 补建），
 *        并将 `assignees` 传为用户名字符串数组 `string[]`；
 *      - 单写路径策略：仅当确认 `tea` 进程未发出（退出码 127 或未找到可执行文件）时重试一次，
 *        超时/5xx/回包不全绝不二次发写。
 *   2. `updateIssue`：支持 `expectedUpdatedAt` 乐观并发校验（不匹配返回 `ERROR_KIND.CONFLICT`），空补丁回读不发写。
 *   3. `closeIssue` / `reopenIssue`：调用 `requestUpdateIssue` 传 `{ state: 'closed' | 'open' }`。
 */

import { checkIdempotencyKey } from '../../../../refresh/contract/idempotency-keys.js'
import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { ErrorKind } from '../../../contract/identity.js'
import type { Issue } from '../../../contract/entities.js'
import type { CloseOpts, CreateInput, UpdatePatch } from '../../../contract/inputs.js'
import { TRACKER_ERROR_STAGE, type OpResult } from '../../../contract/results.js'
import { fail } from '../../../kernel/preflight.js'
import { OUTBOUND_READ_TIMEOUT_MS, OUTBOUND_WRITE_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'
import type { TeaRunResult } from '../client.js'
import { failGitea } from '../errors.js'
import { rewriteDescriptionWithHiddenParent } from '../model/description-markers.js'
import { normalizeIssue } from '../model/normalize.js'
import { repoRefId } from '../model/repo-identity.js'
import { looksLikeRepoPath } from '../repo/identity.js'
import {
  requestCreateIssue,
  requestCreateLabel,
  requestLabelsList,
  requestUpdateIssue,
} from '../requests.js'
import { lookupByAnchor, withAnchor } from './idempotency.js'
import { fetchAugment, fetchRawIssue, getIssue } from './read.js'
import {
  GITEA_PAGE_LIMIT,
  GITEA_SAFE_SCAN_MAX_PAGES,
  asBag,
  collectAssigneeLogins,
  collectWantedLabels,
  errMsg,
  parseJsonSafe,
} from './shared.js'
import type { CtxLike, RawBag, RepoLike, WantedLabelSpec } from './shared.js'

/** 扩展补丁：允许调用方可选传入 `expectedUpdatedAt` 进行乐观并发校验。 */
export type GiteaUpdatePatch = UpdatePatch & { expectedUpdatedAt?: string }

const NEVER_STARTED_TEA_RE =
  /['"]?tea['"]?\s*(?:command not found|is not recognized)|command not found:\s*tea|tea not found|cannot find tea|spawn\s+(?:[^\s]*[\\/])?tea(?:\.exe|\.cmd|\.bat)?\s+(?:enoent|eacces|eperm)|platform unavailable|exec unavailable/i

function labelIdOf(raw: unknown): number | null {
  const bag = asBag(raw)
  if (!bag) return null
  const id = bag['id']
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return id
  if (typeof id === 'string' && /^\d+$/.test(id.trim())) {
    const num = Number(id.trim())
    if (Number.isSafeInteger(num) && num > 0) return num
  }
  return null
}

async function resolveLabelIds(
  ctx: CtxLike | undefined,
  refId: string,
  wanted: WantedLabelSpec[],
): Promise<{ ok: true; ids: number[] } | { ok: false; error: ReturnType<typeof fail>['error'] }> {
  if (wanted.length === 0) return { ok: true, ids: [] }

  const exactMap = new Map<string, number>()
  const lowerMap = new Map<string, number>()

  for (let page = 1; page <= GITEA_SAFE_SCAN_MAX_PAGES; page++) {
    const query = `limit=${GITEA_PAGE_LIMIT}&page=${page}`
    const res = await requestLabelsList(ctx || {}, refId, query, OUTBOUND_READ_TIMEOUT_MS)
    if (res.code !== 0) {
      return failGitea(res, res.stderr || res.stdout || 'create: 查询仓库标签列表失败', res, ctx)
    }
    const parsed = parseJsonSafe(res.stdout)
    if (!Array.isArray(parsed)) {
      return fail(ERROR_KIND.PARSE as ErrorKind, 'create: 仓库标签列表未返回数组', res.stdout)
    }
    for (const item of parsed) {
      const bag = asBag(item)
      if (!bag) continue
      const name = typeof bag['name'] === 'string' ? bag['name'].trim() : ''
      const id = labelIdOf(bag)
      if (!name || id === null) continue
      if (!exactMap.has(name)) exactMap.set(name, id)
      const lower = name.toLowerCase()
      if (!lowerMap.has(lower)) lowerMap.set(lower, id)
    }
    const allResolved = wanted.every((w) => exactMap.has(w.name) || lowerMap.has(w.name.toLowerCase()))
    if (allResolved || parsed.length < GITEA_PAGE_LIMIT) break
  }

  const ids: number[] = []
  const seenIds = new Set<number>()
  const pushId = (id: number): void => {
    if (!seenIds.has(id)) {
      seenIds.add(id)
      ids.push(id)
    }
  }

  for (const spec of wanted) {
    const existing = exactMap.get(spec.name) ?? lowerMap.get(spec.name.toLowerCase())
    if (existing !== undefined) {
      pushId(existing)
      continue
    }
    const createRes = await requestCreateLabel(
      ctx || {},
      refId,
      {
        name: spec.name,
        color: spec.color,
        ...(spec.description ? { description: spec.description } : {}),
      },
      OUTBOUND_WRITE_TIMEOUT_MS,
    )
    if (createRes.code !== 0) {
      return failGitea(createRes, createRes.stderr || createRes.stdout || `create: 补建标签 '${spec.name}' 失败`, createRes, ctx)
    }
    const createdRaw = parseJsonSafe(createRes.stdout)
    const createdId = labelIdOf(createdRaw)
    if (createdId === null) {
      return fail(ERROR_KIND.PARSE as ErrorKind, `create: 补建标签 '${spec.name}' 未返回数字 id`, createRes.stdout)
    }
    exactMap.set(spec.name, createdId)
    lowerMap.set(spec.name.toLowerCase(), createdId)
    pushId(createdId)
  }

  return { ok: true, ids }
}

function isTeaNeverStarted(res: TeaRunResult): boolean {
  if (res.code === 127) return true
  const text = `${res.stdout || ''} ${res.stderr || ''}`
  return NEVER_STARTED_TEA_RE.test(text)
}

function isCreatedIssueBag(raw: unknown): raw is RawBag {
  const bag = asBag(raw)
  if (!bag) return false
  const num = bag['number'] ?? bag['index']
  return num !== undefined && num !== null && String(num).trim() !== ''
}

/**
 * 在 Gitea 仓库中创建议题。
 * 支持幂等锚回查与写入、`parentKey` 隐藏归属注释、标签名→数字 ID 解析及缺失标签补建、指派人数组。
 */
export async function createIssue(
  ctx: CtxLike | null | undefined,
  repo: RepoLike,
  input: CreateInput,
  opCtx: CtxLike | null | undefined,
): Promise<OpResult<Issue>> {
  const effective = (opCtx || ctx) as CtxLike | undefined
  const id = repoRefId(repo)
  if (!looksLikeRepoPath(id)) {
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'create: repo.refId missing or invalid', '')
  }
  if (!input || typeof input.title !== 'string' || !input.title.trim()) {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'create: title required', '', TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }

  try {
    const wantKey =
      input.idempotencyKey === undefined || input.idempotencyKey === null
        ? null
        : (checkIdempotencyKey(input.idempotencyKey) as unknown as { ok: boolean; key: string; reason: string })
    if (wantKey && !wantKey.ok) {
      return fail(
        ERROR_KIND.PARSE as ErrorKind,
        'create: idempotencyKey 不能用：' + wantKey.reason,
        String(input.idempotencyKey),
        TRACKER_ERROR_STAGE.INPUT_REFUSED,
      )
    }
    const idemKey = wantKey ? wantKey.key : ''

    if (idemKey) {
      const found = await lookupByAnchor(repo, idemKey, effective)
      if (!found.ok) return found
      if (found.hit) return { ok: true, data: found.issue }
    }

    const payload: Record<string, unknown> = {
      title: input.title.trim(),
    }

    let description = withAnchor(typeof input.body === 'string' ? input.body : '', idemKey)
    if (input.parentKey !== undefined && input.parentKey !== null && String(input.parentKey).trim() !== '') {
      description = rewriteDescriptionWithHiddenParent(description, String(input.parentKey).trim())
    }
    if (description) payload['body'] = description

    const wantedLabels = collectWantedLabels(input.labels, input.type)
    if (wantedLabels.length > 0) {
      const resolved = await resolveLabelIds(effective, id, wantedLabels)
      if (!resolved.ok) return resolved
      if (resolved.ids.length > 0) payload['labels'] = resolved.ids
    }

    const assignees = collectAssigneeLogins(input.assignees)
    if (assignees.length > 0) {
      payload['assignees'] = assignees
    }

    // 单写路径策略：仅确认进程未起（code===127 等）时重发一次，避免超时或 5xx 造成重复建票。
    let writeRes = await requestCreateIssue(effective || {}, id, payload, OUTBOUND_WRITE_TIMEOUT_MS)
    if (writeRes.code !== 0 && isTeaNeverStarted(writeRes)) {
      writeRes = await requestCreateIssue(effective || {}, id, payload, OUTBOUND_WRITE_TIMEOUT_MS)
    }

    if (writeRes.code === 0) {
      const parsed = parseJsonSafe(writeRes.stdout)
      if (isCreatedIssueBag(parsed)) {
        if (typeof parsed['comments'] === 'number' && parsed['comments'] > 0) {
          await fetchAugment(effective, id, parsed)
        }
        return { ok: true, data: normalizeIssue(parsed) }
      }
      const advice = idemKey
        ? `请带同一个幂等键（${idemKey}）重试：重试会先按票面上的锚回查，找到就复用。`
        : '这次调用没带幂等键，重试前请先检查远端是否已建成。'
      return fail(
        ERROR_KIND.NETWORK as ErrorKind,
        `建票没有拿到确定的票面回包，它有可能已经落到远端 —— 本间房不会再发第二次写。${advice}`,
        writeRes,
      )
    }

    if (isTeaNeverStarted(writeRes)) {
      return fail(
        ERROR_KIND.ENV as ErrorKind,
        '建票没发出去：tea CLI 未就绪，请先安装或配置好 tea 后重试。',
        writeRes,
      )
    }

    const advice = idemKey
      ? `请带同一个幂等键（${idemKey}）重试。`
      : '建议补充幂等键后再试，避免重复建票。'
    return failGitea(
      writeRes,
      (writeRes.stderr || writeRes.stdout || 'create issue failed') + `（${advice}）`,
      writeRes,
      effective,
    )
  } catch (err: unknown) {
    return failGitea(err, errMsg(err), err, effective)
  }
}

/**
 * 关闭指定 Gitea 议题（`PATCH /repos/{owner}/{repo}/issues/{index}` 传 `{ state: 'closed' }`）。
 */
export async function closeIssue(
  ctx: CtxLike | null | undefined,
  repo: RepoLike,
  key: string,
  opts: CloseOpts | null | undefined,
  opCtx: CtxLike | null | undefined,
): Promise<OpResult<Issue>> {
  void opts
  const effective = (opCtx || ctx) as CtxLike | undefined
  const id = repoRefId(repo)
  if (!looksLikeRepoPath(id)) {
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'close: repo.refId missing or invalid', '')
  }
  const k = String(key ?? '').trim()
  if (!k) {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'close: key required', '', TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }

  try {
    const res = await requestUpdateIssue(effective || {}, id, k, { state: 'closed' }, OUTBOUND_WRITE_TIMEOUT_MS)
    if (res.code !== 0) {
      return failGitea(res, res.stderr || res.stdout || 'close failed', res, effective)
    }
    const raw = asBag(parseJsonSafe(res.stdout)) || { number: Number(k) || k, state: 'closed' }
    return { ok: true, data: normalizeIssue(raw) }
  } catch (err: unknown) {
    return failGitea(err, errMsg(err), err, effective)
  }
}

/**
 * 重开指定 Gitea 议题（`PATCH /repos/{owner}/{repo}/issues/{index}` 传 `{ state: 'open' }`）。
 */
export async function reopenIssue(
  ctx: CtxLike | null | undefined,
  repo: RepoLike,
  key: string,
  opCtx: CtxLike | null | undefined,
): Promise<OpResult<Issue>> {
  const effective = (opCtx || ctx) as CtxLike | undefined
  const id = repoRefId(repo)
  if (!looksLikeRepoPath(id)) {
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'reopen: repo.refId missing or invalid', '')
  }
  const k = String(key ?? '').trim()
  if (!k) {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'reopen: key required', '', TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }

  try {
    const res = await requestUpdateIssue(effective || {}, id, k, { state: 'open' }, OUTBOUND_WRITE_TIMEOUT_MS)
    if (res.code !== 0) {
      return failGitea(res, res.stderr || res.stdout || 'reopen failed', res, effective)
    }
    const raw = asBag(parseJsonSafe(res.stdout)) || { number: Number(k) || k, state: 'open' }
    return { ok: true, data: normalizeIssue(raw) }
  } catch (err: unknown) {
    return failGitea(err, errMsg(err), err, effective)
  }
}

/**
 * 更新指定 Gitea 议题字段；支持 `expectedUpdatedAt` 乐观并发校验。
 * 若实际更新字段为空，则不发写请求，直接回读当前议题。
 */
export async function updateIssue(
  ctx: CtxLike | null | undefined,
  repo: RepoLike,
  key: string,
  patch: GiteaUpdatePatch,
  opCtx: CtxLike | null | undefined,
): Promise<OpResult<Issue>> {
  const effective = (opCtx || ctx) as CtxLike | undefined
  const id = repoRefId(repo)
  if (!looksLikeRepoPath(id)) {
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'update: repo.refId missing or invalid', '')
  }
  const k = String(key ?? '').trim()
  if (!k) {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'update: key required', '', TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }
  if (!patch || typeof patch !== 'object') {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'update: patch required', '', TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }

  try {
    if (Array.isArray(patch.customFields) && patch.customFields.length > 0) {
      return fail(ERROR_KIND.UNSUPPORTED as ErrorKind, 'customFields not supported on gitea', JSON.stringify(patch.customFields))
    }

    const payload: Record<string, unknown> = {}
    if (typeof patch.title === 'string') payload['title'] = patch.title
    if (typeof patch.body === 'string') payload['body'] = patch.body
    if ('milestone' in patch) {
      if (patch.milestone === null) {
        payload['milestone'] = 0
      } else if (patch.milestone && typeof patch.milestone === 'object') {
        return fail(
          ERROR_KIND.UNSUPPORTED as ErrorKind,
          'update: milestone lookup not supported on gitea',
          JSON.stringify(patch.milestone),
        )
      }
    }

    // 乐观并发校验：若传入 expectedUpdatedAt，先读取远端最新版本比对，不匹配即返回 CONFLICT。
    if (typeof patch.expectedUpdatedAt === 'string' && patch.expectedUpdatedAt.trim() !== '') {
      const current = await fetchRawIssue(effective, id, k)
      if (!current) {
        return fail(ERROR_KIND.NOTFOUND as ErrorKind, `issue ${k} not found`, '')
      }
      const currentUpdatedAt = String(current['updated_at'] ?? current['updatedAt'] ?? '')
      if (currentUpdatedAt !== patch.expectedUpdatedAt) {
        return fail(
          ERROR_KIND.CONFLICT as ErrorKind,
          `conflict: expectedUpdatedAt mismatch (want ${patch.expectedUpdatedAt} got ${currentUpdatedAt})`,
          JSON.stringify(current),
        )
      }
    }

    if (Object.keys(payload).length === 0) {
      return getIssue(ctx, repo, k, {}, effective)
    }

    const res = await requestUpdateIssue(effective || {}, id, k, payload, OUTBOUND_WRITE_TIMEOUT_MS)
    if (res.code !== 0) {
      return failGitea(res, res.stderr || res.stdout || 'update failed', res, effective)
    }

    const raw = asBag(parseJsonSafe(res.stdout)) || Object.assign({ number: Number(k) || k }, payload)
    if (typeof raw['comments'] === 'number' && raw['comments'] > 0) {
      await fetchAugment(effective, id, raw)
    }
    return { ok: true, data: normalizeIssue(raw) }
  } catch (err: unknown) {
    return failGitea(err, errMsg(err), err, effective)
  }
}
