/**
 * src/tracker/rooms/gitea/labels/assign.ts —— 给单张议题整集替换标签（契约操作 `setLabels`）。
 *
 * Gitea REST API 关键差异：
 *   `PUT /repos/{owner}/{repo}/issues/{index}/labels` 接收的是 `{ labels: number[] }`
 *   （标签数字 ID 数组），而不是标签名数组。因此本模块必须：
 *   1. 在传入 `expectedUpdatedAt` 时先读取当前议题核对更新时间（不匹配则直接返回 `conflict`）；
 *   2. 拉取仓库标签表建立「小写标签名 → 数字 ID」映射，已有标签按大小写不敏感直接复用其 ID；
 *   3. 对仓库里尚不存在的标签自动调用 `requestCreateLabel`（带 `#rrggbb` 色值，优先入参色→契约默认色→`#ededed`）
 *      补建并取得新 ID；
 *   4. 调用 `requestReplaceIssueLabels` 以 `number[]` 整集覆盖，并将更新后的 `Label[]` 归一到返回 `Issue` 中。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { ErrorKind } from '../../../contract/identity.js'
import type { BackendContext, OpContext } from '../../../contract/contexts.js'
import type { Issue, Label, RepositoryRef } from '../../../contract/entities.js'
import type { LabelInput, SetOpts } from '../../../contract/inputs.js'
import { TRACKER_ERROR_STAGE, type OpResult } from '../../../contract/results.js'
import { normalizeColor } from '../../../../shared/label-color/src/colors.js'
import { fail } from '../../../kernel/preflight.js'
import { failGitea } from '../errors.js'
import { normalizeIssue, normalizeLabels } from '../model/normalize.js'
import { repoRefOf } from '../model/repo-identity.js'
import { looksLikeRepoPath } from '../repo/identity.js'
import { requestCreateLabel, requestIssue, requestReplaceIssueLabels } from '../requests.js'
import { OUTBOUND_READ_TIMEOUT_MS, OUTBOUND_WRITE_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'
import { defaultCreateColorHex, errText, fetchRepoLabels, type GiteaRepoLabel } from './shared.js'

type RepoLike = Partial<RepositoryRef> | null | undefined
type CtxLike = Partial<OpContext> & Partial<BackendContext>

function parseJsonUnknown(text: unknown): unknown {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    return null
  }
}

function normalizeLabelInput(li: unknown): Label | null {
  if (typeof li === 'string') {
    const name = li.trim()
    if (!name) return null
    return { name, color: '' }
  }
  if (!li || typeof li !== 'object') return null
  const bag = li as Record<string, unknown>
  const name = typeof bag['name'] === 'string' ? bag['name'].trim() : ''
  if (!name) return null
  const color = typeof bag['color'] === 'string' ? bag['color'] : ''
  const out: Label = { name, color }
  if (typeof bag['description'] === 'string' && bag['description'].trim() !== '') {
    out.description = bag['description']
  }
  return out
}

/**
 * 将入参标签列表归一化并按小写名字去重（Gitea 标签匹配不区分大小写）。
 */
function normalizeLabelInputs(labels: unknown): Label[] {
  if (!Array.isArray(labels)) return []
  const out: Label[] = []
  const seen = new Set<string>()
  for (const li of labels) {
    const item = normalizeLabelInput(li)
    if (!item) continue
    const lower = item.name.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    out.push(item)
  }
  return out
}

/**
 * 整集替换一张 Gitea 议题的标签（契约操作 `setLabels`）。
 *
 * @param repo 目标 Gitea 仓库引用（要求 `refId` 为 `owner/repo`）
 * @param key 议题编号（index 字符串）
 * @param labels 目标标签全集（支持字符串或 `{ name, color?, description? }`，传空数组即清空）
 * @param opts 可选并发控制参数（给出 `expectedUpdatedAt` 时先做写前版本校验）
 * @param ctx 调用上下文
 */
export async function setLabels(
  repo: RepoLike,
  key: string,
  labels: LabelInput[] | undefined,
  opts: SetOpts | null | undefined,
  ctx: CtxLike | null | undefined,
): Promise<OpResult<Issue>> {
  const effective = (ctx || {}) as OpContext
  const id = repoRefOf(repo)
  if (!id || !looksLikeRepoPath(id)) {
    return fail(
      ERROR_KIND.NOTFOUND as ErrorKind,
      'setLabels: repo.refId 缺失或不像是「owner/repo」',
      String((repo && repo.refId) || ''),
    )
  }

  const k = String(key ?? '').trim()
  if (!k) {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'setLabels: key required', '', TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }

  const wanted = normalizeLabelInputs(labels)

  try {
    let preflightIssueRaw: Record<string, unknown> | null = null
    if (opts && typeof opts.expectedUpdatedAt === 'string' && opts.expectedUpdatedAt !== '') {
      const curRes = await requestIssue(effective, id, k, OUTBOUND_READ_TIMEOUT_MS)
      if (curRes.code !== 0) {
        return failGitea(
          curRes,
          curRes.stderr || curRes.stdout || 'setLabels: 读取当前议题核对更新时间失败',
          curRes,
          effective,
        )
      }
      const curParsed = parseJsonUnknown(curRes.stdout)
      if (!curParsed || typeof curParsed !== 'object' || Array.isArray(curParsed)) {
        return fail(
          ERROR_KIND.PARSE as ErrorKind,
          'setLabels: 校验更新时间时远端议题回包不是 JSON 对象',
          curRes.stdout,
        )
      }
      const curBag = curParsed as Record<string, unknown>
      const curUpdated =
        typeof curBag['updated_at'] === 'string'
          ? curBag['updated_at']
          : typeof curBag['updatedAt'] === 'string'
            ? curBag['updatedAt']
            : ''
      if (curUpdated !== opts.expectedUpdatedAt) {
        return fail(
          ERROR_KIND.CONFLICT as ErrorKind,
          `conflict: expectedUpdatedAt mismatch (want ${opts.expectedUpdatedAt} got ${curUpdated})`,
          curRes.stdout,
        )
      }
      preflightIssueRaw = curBag
    }

    const labelIds: number[] = []
    const resolvedLabels: Label[] = []

    if (wanted.length > 0) {
      const repoLabelsRes = await fetchRepoLabels(repo as RepositoryRef, effective, { requireId: true })
      if (!repoLabelsRes.ok) return repoLabelsRes

      const byLowerName = new Map<string, GiteaRepoLabel>()
      for (const existing of repoLabelsRes.data) {
        const lower = existing.name.trim().toLowerCase()
        if (!byLowerName.has(lower)) {
          byLowerName.set(lower, existing)
        }
      }

      const seenIds = new Set<number>()
      for (const w of wanted) {
        const lower = w.name.toLowerCase()
        let target = byLowerName.get(lower)

        if (!target) {
          // 仓库里尚不存在该标签时自动补建：Gitea 创建标签接口要求颜色带前导 `#`。
          const createColor = defaultCreateColorHex(w.name, w.color)
          const createBody: { name: string; color: string; description?: string } = {
            name: w.name,
            color: createColor,
          }
          if (w.description) createBody.description = w.description

          const createRes = await requestCreateLabel(effective, id, createBody, OUTBOUND_WRITE_TIMEOUT_MS)
          if (createRes.code !== 0) {
            return failGitea(
              createRes,
              createRes.stderr || createRes.stdout || `setLabels: 自动补建缺失标签「${w.name}」失败`,
              createRes,
              effective,
            )
          }

          const createdParsed = parseJsonUnknown(createRes.stdout)
          const createdBag =
            createdParsed && typeof createdParsed === 'object' && !Array.isArray(createdParsed)
              ? (createdParsed as Record<string, unknown>)
              : null
          const rawId = createdBag ? createdBag['id'] : undefined
          const createdId = rawId !== undefined && rawId !== null && rawId !== '' ? Number(rawId) : NaN
          if (!createdBag || !Number.isFinite(createdId) || !Number.isInteger(createdId)) {
            return fail(
              ERROR_KIND.PARSE as ErrorKind,
              `setLabels: 补建标签「${w.name}」成功但回包缺少有效数字 id`,
              createRes.stdout,
            )
          }

          const createdName =
            typeof createdBag['name'] === 'string' && createdBag['name'].trim() ? createdBag['name'].trim() : w.name
          const createdColor = normalizeColor(createdBag['color']) || normalizeColor(createColor) || ''
          target = {
            id: createdId,
            name: createdName,
            color: createdColor,
          }
          if (typeof createdBag['description'] === 'string' && createdBag['description'].trim() !== '') {
            target.description = createdBag['description']
          } else if (w.description) {
            target.description = w.description
          }
          byLowerName.set(lower, target)
          byLowerName.set(createdName.toLowerCase(), target)
        }

        if (!seenIds.has(target.id)) {
          seenIds.add(target.id)
          labelIds.push(target.id)
          const outLabel: Label = { name: target.name, color: target.color }
          if (target.description) outLabel.description = target.description
          resolvedLabels.push(outLabel)
        }
      }
    }

    const replaceRes = await requestReplaceIssueLabels(effective, id, k, labelIds, OUTBOUND_WRITE_TIMEOUT_MS)
    if (replaceRes.code !== 0) {
      return failGitea(
        replaceRes,
        replaceRes.stderr || replaceRes.stdout || `setLabels: 替换议题 #${k} 标签失败`,
        replaceRes,
        effective,
      )
    }

    const parsed = parseJsonUnknown(replaceRes.stdout)
    let finalLabels: Label[]
    let issueBase: unknown

    if (Array.isArray(parsed)) {
      // 标准 Gitea `PUT /issues/{index}/labels` 响应体为更新后的标签对象数组。
      finalLabels = normalizeLabels(parsed)
      issueBase = preflightIssueRaw
        ? Object.assign({}, preflightIssueRaw, { number: preflightIssueRaw['number'] ?? k })
        : { number: k }
    } else if (parsed && typeof parsed === 'object') {
      const parsedBag = parsed as Record<string, unknown>
      finalLabels = Array.isArray(parsedBag['labels']) ? normalizeLabels(parsedBag['labels']) : resolvedLabels
      issueBase = preflightIssueRaw ? Object.assign({}, preflightIssueRaw, parsedBag) : parsedBag
    } else {
      finalLabels = resolvedLabels
      issueBase = preflightIssueRaw
        ? Object.assign({}, preflightIssueRaw, { number: preflightIssueRaw['number'] ?? k })
        : { number: k }
    }

    const issue = normalizeIssue(issueBase)
    issue.labels = finalLabels
    return { ok: true, data: issue }
  } catch (err: unknown) {
    return failGitea(err, errText(err), err, effective)
  }
}

export default { setLabels }
