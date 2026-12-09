/**
 * src/tracker/rooms/gitea/graph/write.ts —— Gitea 房间关系图谱的写路径：设置阻塞依赖（`setBlockedBy`）。
 *
 * 两条写入通路共用同一道环检门：
 *   1. 前置校验：自环先拦（`ERROR_KIND.CONFLICT`），校验 `expectedUpdatedAt`，随后构造包含原生边与
 *      正文标记的邻接图执行传递环检，成环立刻返回 `ERROR_KIND.CONFLICT` 且不落盘任何写请求；
 *   2. 上限通路（原生依赖 API 可用）：拆出 `{ owner, repo }`，计算当前阻塞集与目标集合的增删差集，
 *      逐条调用 `requestAddIssueDependency` / `requestRemoveIssueDependency`（请求体为
 *      `{ owner, repo, index: Number(blockerKey) }`），写后调用 `tryNativeBlockedBy` 回读核对；
 *   3. 回退通路（原生依赖端点不可用，如 403/404/501 或仓库关闭依赖功能）：若加边半途触发能力缺失且
 *      已加边可干净回滚，则透明回退到正文成对标记（`rewriteDescriptionWithBlockedPair` +
 *      `requestUpdateIssue`）并核对回显正文。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { Issue } from '../../../contract/entities.js'
import type { ErrorKind } from '../../../contract/identity.js'
import type { SetOpts } from '../../../contract/inputs.js'
import { TRACKER_ERROR_STAGE, type OpResult } from '../../../contract/results.js'
import { fail } from '../../../kernel/preflight.js'
import { failGitea } from '../errors.js'
import { parseBlockedByFallback, rewriteDescriptionWithBlockedPair } from '../model/description-markers.js'
import { normalizeIssue } from '../model/normalize.js'
import { repoOwnerAndName, repoRefId, type GiteaOwnerRepo } from '../model/repo-identity.js'
import {
  requestAddIssueDependency,
  requestRemoveIssueDependency,
  requestUpdateIssue,
} from '../requests.js'
import { buildBlockMap, hasCycle } from './cycle.js'
import {
  blockerKeyOf,
  errMsg,
  fetchRawIssue,
  knownMapFromNativeRows,
  parseJsonObject,
  rawBodyOf,
  rawUpdatedAt,
  resolveBlockerStates,
  tryNativeBlockedBy,
  type CtxLike,
  type RepoLike,
} from './read.js'
import { OUTBOUND_WRITE_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'

/**
 * 判别一次 `tea api` 失败是否属于「Gitea 原生依赖功能未开启或不支持」的能力缺失错误。
 * 诸如 403 / 404 / 501 或显式禁用/不支持提示允许滑入正文回退；500/超时等运行时故障必须如实失败。
 */
function isNativeCapabilityError(res: { code: number; stdout: string; stderr: string } | null | undefined): boolean {
  if (!res || res.code === 0) return false
  const text = `${String(res.stderr || '')}\n${String(res.stdout || '')}`.toLowerCase()
  return /(^|\D)(403|404|501)(\D|$)|not\s*implemented|not\s*supported|unsupported|not\s*available|dependenc(?:y|ies).*(?:disabled|not\s*enabled)|disabled/.test(
    text,
  )
}

type NativeWriteOutcome =
  | { ok: true }
  | { ok: false; fallback: boolean; message: string; raw: unknown }

/**
 * 原生依赖增删差集写入：先加后删。
 * 若在加边阶段遇到能力缺失错误，会先回滚本轮已加边并核对远端干净后再允许滑入正文回退；
 * 若已进入删边阶段或回滚未能清干净，则如实报错以防双源状态分裂。
 */
async function writeNativeBlockedBy(
  ctx: CtxLike | undefined,
  refId: string,
  ownerRepo: GiteaOwnerRepo,
  key: string,
  wanted: string[],
  currentKeys: string[],
): Promise<NativeWriteOutcome> {
  const added: string[] = []

  for (const w of wanted) {
    if (currentKeys.includes(w)) continue
    const depBody = { owner: ownerRepo.owner, repo: ownerRepo.repo, index: Number(w) }
    const res = await requestAddIssueDependency(ctx || {}, refId, key, depBody, OUTBOUND_WRITE_TIMEOUT_MS)
    if (res.code !== 0) {
      if (!isNativeCapabilityError(res)) {
        return {
          ok: false,
          fallback: false,
          message: `阻塞真写：添加原生依赖 #${w} 失败（已添加边保留现场，未自动回退）`,
          raw: res,
        }
      }

      // 能力缺失：尽力回滚本轮刚加上去的边，只有回读确认无残留才允许滑入正文回退。
      for (const a of added) {
        try {
          await requestRemoveIssueDependency(
            ctx || {},
            refId,
            key,
            { owner: ownerRepo.owner, repo: ownerRepo.repo, index: Number(a) },
            OUTBOUND_WRITE_TIMEOUT_MS,
          )
        } catch {
          // 回滚是否干净以下面的 tryNativeBlockedBy 回读结果为准。
        }
      }

      const verify = await tryNativeBlockedBy(ctx, refId, key)
      const verifyKeys = verify.kind === 'probeFailed' ? null : verify.native.map(blockerKeyOf).filter(Boolean)
      const leftovers =
        verifyKeys === null
          ? ['回读失败']
          : verifyKeys.filter((kk) => wanted.includes(kk) && !currentKeys.includes(kk))
      if (leftovers.length > 0) {
        return {
          ok: false,
          fallback: false,
          message: `阻塞真写：原生依赖加上后未能回滚干净（残留 ${leftovers.join(', ')}），拒绝写回正文`,
          raw: res,
        }
      }
      return { ok: false, fallback: true, message: '', raw: res }
    }
    added.push(w)
  }

  for (const cur of currentKeys) {
    if (wanted.includes(cur)) continue
    const curNum = Number(cur)
    if (!Number.isInteger(curNum) || curNum <= 0) {
      return {
        ok: false,
        fallback: false,
        message: `阻塞真写：既有原生依赖键 ${cur} 不是合法正整数编号，无法调用 DELETE`,
        raw: currentKeys,
      }
    }
    const depBody = { owner: ownerRepo.owner, repo: ownerRepo.repo, index: curNum }
    const res = await requestRemoveIssueDependency(ctx || {}, refId, key, depBody, OUTBOUND_WRITE_TIMEOUT_MS)
    if (res.code !== 0) {
      if (added.length === 0 && isNativeCapabilityError(res)) {
        // 本轮尚未添加任何新边，远端未被修改，可安全回退到正文模式。
        return { ok: false, fallback: true, message: '', raw: res }
      }
      return {
        ok: false,
        fallback: false,
        message: `阻塞真写：移除原生依赖 #${cur} 失败（远端可能处于中间态）`,
        raw: res,
      }
    }
  }

  return { ok: true }
}

/**
 * 覆盖设置指定议题的阻塞依赖集（契约操作 `setBlockedBy`）。
 *
 * 流程：
 *   1. 参数校验与自环拦截（`CONFLICT`）；
 *   2. 拉取当前议题并校验 `expectedUpdatedAt`（不匹配返回 `CONFLICT`）；
 *   3. 构造邻接表并执行传递环检（成环返回 `CONFLICT`）；
 *   4. 探测原生 `/dependencies` 端点：可用则走原生增删差集并回读核对，不可用则透明回退
 *      `rewriteDescriptionWithBlockedPair` + `requestUpdateIssue` 并核对回显。
 */
export async function setBlockedBy(
  repo: RepoLike,
  key: string,
  blockers: string[],
  opts: SetOpts | null | undefined,
  ctx: CtxLike | null | undefined,
): Promise<OpResult<Issue>> {
  const id = repoRefId(repo)
  const ownerRepo = repoOwnerAndName(id)
  if (!ownerRepo) {
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'setBlockedBy: repo.refId 缺失或不像是「owner/repo」', '')
  }

  const k = String(key ?? '').trim()
  if (!k) {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'setBlockedBy: key required', String(key ?? ''), TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }

  const wanted: string[] = Array.isArray(blockers)
    ? [...new Set(blockers.map((b) => String(b).trim()).filter(Boolean))]
    : []

  // 自环先判：入参自己阻塞自己直接拒绝，不发任何远端请求。
  if (wanted.includes(k)) {
    return fail(
      ERROR_KIND.CONFLICT as ErrorKind,
      `conflict: self-loop ${k}`,
      JSON.stringify({ key: k, blockers: wanted }),
      TRACKER_ERROR_STAGE.INPUT_REFUSED,
    )
  }

  try {
    const rawRes = await fetchRawIssue(ctx, id, k)
    if (!rawRes.ok) {
      return rawRes.errorResult
    }
    const raw = rawRes.data

    if (opts && typeof opts.expectedUpdatedAt === 'string' && opts.expectedUpdatedAt !== '') {
      const curUpdated = rawUpdatedAt(raw)
      if (curUpdated !== opts.expectedUpdatedAt) {
        return fail(
          ERROR_KIND.CONFLICT as ErrorKind,
          `conflict: expectedUpdatedAt mismatch (want ${opts.expectedUpdatedAt} got ${curUpdated})`,
          JSON.stringify(raw),
        )
      }
    }

    // 传递环检：在任何写请求发出前拦截成环。
    const blockMap = await buildBlockMap(ctx || undefined, id, wanted)
    if (hasCycle(blockMap, k, wanted)) {
      return fail(
        ERROR_KIND.CONFLICT as ErrorKind,
        'conflict: cycle detected',
        JSON.stringify({ key: k, wanted, observed: Array.from(blockMap.entries()) }),
        TRACKER_ERROR_STAGE.INPUT_REFUSED,
      )
    }

    const probe = await tryNativeBlockedBy(ctx, id, k)
    const oldBody = rawBodyOf(raw)
    // 若仓库启用原生端点但当前为空，且正文残留旧回退标记，清空时需要顺便清理正文两行。
    const cancelMustClearBodyPair =
      probe.kind === 'nativeEmpty' &&
      wanted.length === 0 &&
      rewriteDescriptionWithBlockedPair(oldBody, []) !== oldBody

    if (probe.kind !== 'probeFailed' && !cancelMustClearBodyPair) {
      for (const w of wanted) {
        const idx = Number(w)
        if (!Number.isInteger(idx) || idx <= 0) {
          return fail(
            ERROR_KIND.PARSE as ErrorKind,
            `setBlockedBy: invalid blocker key ${w}`,
            w,
            TRACKER_ERROR_STAGE.INPUT_REFUSED,
          )
        }
      }

      const currentKeys = probe.kind === 'native' ? probe.native.map(blockerKeyOf).filter(Boolean) : []
      const writeRes = await writeNativeBlockedBy(ctx || undefined, id, ownerRepo, k, wanted, currentKeys)
      if (!writeRes.ok && !writeRes.fallback) {
        return failGitea(writeRes.raw, `setBlockedBy: ${writeRes.message}`, writeRes.raw, ctx || undefined)
      }

      if (writeRes.ok) {
        // 写后回读核对：确认远端原生依赖集合与目标集合严格一致。
        const back = await tryNativeBlockedBy(ctx, id, k)
        if (back.kind === 'probeFailed') {
          return fail(
            ERROR_KIND.CONFLICT as ErrorKind,
            'conflict: native write readback failed (could not read back dependencies)',
            JSON.stringify({ key: k, wanted }),
          )
        }

        const { keys: backKeys, known: backKnown } =
          back.kind === 'native' ? knownMapFromNativeRows(back.native) : { keys: [] as string[], known: new Map() }
        const missing = wanted.filter((w) => !backKeys.includes(w))
        const extra = backKeys.filter((b) => !wanted.includes(b))
        if (missing.length > 0 || extra.length > 0) {
          return fail(
            ERROR_KIND.CONFLICT as ErrorKind,
            `conflict: native write readback mismatch (missing ${missing.join(', ') || '无'}, extra ${extra.join(', ') || '无'})`,
            JSON.stringify({ key: k, wanted, backKeys }),
          )
        }

        const refreshed = await fetchRawIssue(ctx, id, k)
        const issue = normalizeIssue(refreshed.ok ? refreshed.data : raw)
        issue.blockedBy = await resolveBlockerStates(ctx, id, wanted, backKnown)
        return { ok: true, data: issue }
      }
    }

    // 回退路径：原生端点不可用或安全回滚后，改写正文成对阻塞标记（可见行 + 隐藏机器表）。
    const newBody = rewriteDescriptionWithBlockedPair(oldBody, wanted)
    const putRes = await requestUpdateIssue(ctx || {}, id, k, { body: newBody }, OUTBOUND_WRITE_TIMEOUT_MS)
    if (putRes.code !== 0) {
      return failGitea(putRes, putRes.stderr || putRes.stdout || 'setBlockedBy failed', putRes, ctx || undefined)
    }

    let updatedRaw = parseJsonObject(putRes.stdout)
    if (!updatedRaw) {
      const readback = await fetchRawIssue(ctx, id, k)
      if (!readback.ok) {
        return fail(
          ERROR_KIND.PARSE as ErrorKind,
          'setBlockedBy: PATCH 成功但回包与回读均不是有效 JSON 对象',
          putRes.stdout,
        )
      }
      updatedRaw = readback.data
    }

    // 直接核对回显正文中的阻塞标记，避免服务端返回空 `dependencies: []` 掩盖正文回退真值。
    const written = parseBlockedByFallback(rawBodyOf(updatedRaw)) || []
    const lost = wanted.filter((w) => !written.includes(w))
    const extra = written.filter((w) => !wanted.includes(w))
    if (lost.length > 0 || extra.length > 0) {
      return fail(
        ERROR_KIND.CONFLICT as ErrorKind,
        `conflict: fallback write readback mismatch (missing ${lost.join(', ') || '无'}, extra ${extra.join(', ') || '无'})`,
        JSON.stringify({ key: k, wanted, written }),
      )
    }

    const issue = normalizeIssue(updatedRaw)
    issue.blockedBy = await resolveBlockerStates(ctx, id, written, new Map())
    return { ok: true, data: issue }
  } catch (err: unknown) {
    return failGitea(err, errMsg(err), err, ctx || undefined)
  }
}

export default { setBlockedBy }
