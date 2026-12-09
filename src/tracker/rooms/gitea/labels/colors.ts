/**
 * src/tracker/rooms/gitea/labels/colors.ts —— 批量设置 Gitea 仓库标签颜色（契约操作 `setLabelColors`）。
 *
 * 与 GitLab / GitHub 房的核心差异：
 *   - Gitea 修改标签必须传数字 `id`（`PATCH /repos/{owner}/{repo}/labels/{id}`），不能直接用标签名拼路径；
 *   - 因此先通过 `fetchRepoLabels` 拉取仓库现有标签建立「小写名 → 现有标签」映射：
 *     1. 仓库已有且色值一致（均为 6 位小写 hex）→ 幂等跳过，不发写请求，直接记入 `applied`；
 *     2. 仓库已有但色值不一致 → 调用 `requestUpdateLabel(ctx, refId, existing.id, { color: '#' + want })`；
 *     3. 仓库缺失该标签 → 调用 `requestCreateLabel(ctx, refId, { name, color: '#' + want })` 补建；
 *   - 每条改动严格记账到 `applied` 或 `failed` 之一，部分成功不回滚。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { OpContext } from '../../../contract/contexts.js'
import type { LabelColorChange, RepositoryRef } from '../../../contract/entities.js'
import type { ErrorKind } from '../../../contract/identity.js'
import {
  TRACKER_ERROR_STAGE,
  type LabelColorBatchResult,
  type OpResult,
  type TrackerError,
} from '../../../contract/results.js'
import { normalizeColor } from '../../../../shared/label-color/src/colors.js'
import { fail } from '../../../kernel/preflight.js'
import { classifyGiteaError, failGitea } from '../errors.js'
import { repoRefOf } from '../model/repo-identity.js'
import { looksLikeRepoPath } from '../repo/identity.js'
import { requestCreateLabel, requestUpdateLabel } from '../requests.js'
import { emitReadDegraded } from '../support/read-log.js'
import { OUTBOUND_WRITE_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'
import { PAGINATION } from '../../../contract/pagination.js'
import { fetchRepoLabels, withRawHint, type GiteaRepoLabel } from './shared.js'

/** 批量写标签颜色时的最大并发路数上限与默认值（取自契约共享表 `PAGINATION`）。 */
export const WRITE_CONCURRENCY_MAX = PAGINATION.gitlab.labelWriteConcurrencyMax
export const WRITE_CONCURRENCY_DEFAULT = PAGINATION.gitlab.labelWriteConcurrencyDefault

type ItemOutcome =
  | { ok: true; entry: { name: string; color: string } }
  | { ok: false; entry: { name: string; reason: TrackerError } }

/**
 * 校验整批入参形状；标签名在 Gitea 内大小写不敏感，同一批内出现重复名（忽略首尾空白与大小写）直接拒绝。
 */
function changesProblem(changes: unknown): string {
  if (!Array.isArray(changes)) {
    return '修改标签颜色需要一批「标签 → 新颜色」的改动，本次收到的内容不是这种格式'
  }
  const seen = new Set<string>()
  for (const ch of changes) {
    if (!ch || typeof ch !== 'object' || Array.isArray(ch)) {
      return '这一批改动中有一条不是「标签 → 新颜色」的格式'
    }
    const bag = ch as { name?: unknown; color?: unknown }
    if (typeof bag.name !== 'string' || !bag.name.trim()) {
      return '这一批改动中有一条未填写标签名'
    }
    if (typeof bag.color !== 'string' || !bag.color.trim()) {
      return '这一批改动中有一条未填写新颜色'
    }
    const key = bag.name.trim().toLowerCase()
    if (seen.has(key)) {
      return `同一批改动里「${bag.name.trim()}」出现了两次，一个标签在一批中只允许出现一次（Gitea 标签名不区分大小写）。请只保留其中一条，然后重试。`
    }
    seen.add(key)
  }
  return ''
}

function writeConcurrency(ctx: OpContext): number {
  const bag = ctx as OpContext & { labelColorConcurrency?: unknown }
  const raw =
    ctx && typeof bag.labelColorConcurrency === 'number' ? bag.labelColorConcurrency : WRITE_CONCURRENCY_DEFAULT
  if (!Number.isFinite(raw) || raw < 1) return WRITE_CONCURRENCY_DEFAULT
  return Math.min(Math.floor(raw), WRITE_CONCURRENCY_MAX)
}

function reason(kind: ErrorKind, message: string, raw: unknown): TrackerError {
  return fail(kind, message, raw).error
}

function explainWriteFailure(err: unknown, ch: LabelColorChange, ctx: OpContext, actionLabel: string): TrackerError {
  const kind = classifyGiteaError(err, ctx).kind
  const hint = withRawHint('', err)
  if (kind === ERROR_KIND.AUTH) {
    return reason(
      kind,
      `Gitea 未通过登录校验或没有仓库写权限，因此无法${actionLabel}「${ch.name}」的颜色：请检查 tea 登录状态与仓库权限后重试。本次「${ch.name}」的颜色未改动。${hint}`,
      err,
    )
  }
  if (kind === ERROR_KIND.RATELIMIT) {
    return reason(
      kind,
      `Gitea 因请求过于频繁拒绝了这次请求，请稍后重新保存。本次「${ch.name}」的颜色未改动。${hint}`,
      err,
    )
  }
  if (kind === ERROR_KIND.NETWORK) {
    return reason(
      kind,
      `${actionLabel}「${ch.name}」的颜色时无法连接 Gitea（网络不可用或超时），无法确认这一条是否已生效，请核对后重试。${hint}`,
      err,
    )
  }
  if (kind === ERROR_KIND.PARSE) {
    return reason(
      kind,
      `Gitea 拒绝了「${ch.name}」的颜色请求（要求带前导 # 的六位十六进制，例如 #9d7cd8）。本次「${ch.name}」的颜色未改动。${hint}`,
      err,
    )
  }
  if (kind === ERROR_KIND.NOTFOUND) {
    return reason(
      kind,
      `Gitea 报告找不到仓库或标签「${ch.name}」，请核对仓库路径与账号权限后重试。本次「${ch.name}」的颜色未改动。${hint}`,
      err,
    )
  }
  if (kind === ERROR_KIND.ENV) {
    return reason(
      kind,
      `${actionLabel}「${ch.name}」的颜色时本机 tea 工具未能正常执行，无法确认是否已改动。请稍后重试。${hint}`,
      err,
    )
  }
  return reason(
    kind,
    `${actionLabel}「${ch.name}」的颜色时发生未能识别的错误，无法确认这一条是否已改动，请核对后重试。${hint}`,
    err,
  )
}

async function runWithLimit<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const lanes = Math.max(1, Math.min(limit, items.length))
  const runners: Promise<void>[] = []
  for (let i = 0; i < lanes; i++) {
    runners.push(
      (async () => {
        for (;;) {
          const idx = next
          next += 1
          if (idx >= items.length) return
          results[idx] = await worker(items[idx], idx)
        }
      })(),
    )
  }
  await Promise.all(runners)
  return results
}

async function applyOne(
  ctx: OpContext,
  refId: string,
  ch: LabelColorChange,
  existingByLowerName: ReadonlyMap<string, GiteaRepoLabel>,
): Promise<ItemOutcome> {
  const want = normalizeColor(ch.color)
  if (!want) {
    return {
      ok: false,
      entry: {
        name: ch.name,
        reason: reason(
          ERROR_KIND.PARSE as ErrorKind,
          `「${ch.name}」的新颜色不正确：请改为不带井号的六位十六进制，例如 9d7cd8。`,
          '',
        ),
      },
    }
  }

  const key = ch.name.trim().toLowerCase()
  const existing = existingByLowerName.get(key)

  if (existing) {
    // 仓库已有该标签且归一化色值一致时幂等跳过，不发写请求，直接记入 applied。
    if (existing.color === want) {
      return { ok: true, entry: { name: ch.name, color: want } }
    }
    const res = await requestUpdateLabel(ctx, refId, existing.id, { color: '#' + want }, OUTBOUND_WRITE_TIMEOUT_MS)
    if (res.code === 0) {
      return { ok: true, entry: { name: ch.name, color: want } }
    }
    return { ok: false, entry: { name: ch.name, reason: explainWriteFailure(res, ch, ctx, '修改') } }
  }

  // 仓库缺少该标签时自动补建，并按契约返回目标 6 位小写 hex。
  const res = await requestCreateLabel(ctx, refId, { name: ch.name.trim(), color: '#' + want }, OUTBOUND_WRITE_TIMEOUT_MS)
  if (res.code === 0) {
    return { ok: true, entry: { name: ch.name, color: want } }
  }
  return { ok: false, entry: { name: ch.name, reason: explainWriteFailure(res, ch, ctx, '补建') } }
}

/**
 * 批量设置 Gitea 仓库标签颜色（契约操作 `setLabelColors`）。
 * 逐条记账到 `applied` 与 `failed`，任一条失败不中断也不回滚其余标签。
 */
export async function setLabelColors(
  repo: RepositoryRef,
  changes: LabelColorChange[],
  ctx: OpContext,
): Promise<OpResult<LabelColorBatchResult>> {
  const t0 = Date.now()
  try {
    const bad = changesProblem(changes)
    if (bad) return fail(ERROR_KIND.PARSE as ErrorKind, bad, changes, TRACKER_ERROR_STAGE.INPUT_REFUSED)

    const refId = repoRefOf(repo)
    if (!refId || !looksLikeRepoPath(refId)) {
      const raw = String((repo && repo.refId) || '')
      emitReadDegraded(ctx, 'labels', 'labels:repo-ref', Date.now() - t0)
      return fail(
        ERROR_KIND.NOTFOUND as ErrorKind,
        '修改标签颜色时未能确定这个工作区属于哪个 Gitea 仓库（形如 owner/repo）。请先在面板中选定对应的 Gitea 仓库，然后重试。',
        raw,
      )
    }

    if (changes.length === 0) {
      return { ok: true, data: { applied: [], failed: [] } }
    }

    const existingByLowerName = new Map<string, GiteaRepoLabel>()
    const hasValidColor = changes.some((ch) => normalizeColor(ch.color) !== null)
    if (hasValidColor) {
      const repoLabelsRes = await fetchRepoLabels(repo, ctx, { requireId: true })
      if (!repoLabelsRes.ok) return repoLabelsRes
      for (const item of repoLabelsRes.data) {
        const lower = item.name.trim().toLowerCase()
        if (!existingByLowerName.has(lower)) {
          existingByLowerName.set(lower, item)
        }
      }
    }

    const results = await runWithLimit(changes, writeConcurrency(ctx), async (ch) => {
      try {
        return await applyOne(ctx, refId, ch, existingByLowerName)
      } catch (e: unknown) {
        return {
          ok: false,
          entry: {
            name: ch.name,
            reason: reason(
              ERROR_KIND.ENV as ErrorKind,
              `修改「${ch.name}」的颜色时插件运行出错。这是插件运行环境的问题，同一批中的其它标签仍会继续处理。`,
              e,
            ),
          },
        } satisfies ItemOutcome
      }
    })

    const applied: { name: string; color: string }[] = []
    const failed: { name: string; reason: TrackerError }[] = []
    for (const r of results) {
      if (r.ok) applied.push(r.entry)
      else failed.push(r.entry)
    }
    return { ok: true, data: { applied, failed } }
  } catch (err: unknown) {
    return failGitea(
      err,
      '修改标签颜色时发生插件未能识别的错误。这是插件运行环境的问题，不是你的操作有误，请稍后重试。',
      err,
      ctx,
    )
  }
}

export default { setLabelColors }
