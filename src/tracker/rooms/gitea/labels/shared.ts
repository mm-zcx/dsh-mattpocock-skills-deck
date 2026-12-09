/**
 * src/tracker/rooms/gitea/labels/shared.ts —— Gitea 标签子树的共享模型、分页拉取与报错摘要工具。
 *
 * 为什么单独收口在这里：
 *   - `listLabels`、`setLabels`、`setLabelColors` 都需要读取仓库全部标签（`GET /repos/{owner}/{repo}/labels`），
 *     且 `setLabels` 与 `setLabelColors` 还需要每个标签在 Gitea 里的数字 `id` 来做覆盖与改色；
 *   - 把分页拉取、JSON 解析、形状校验、默认色计算与错误原文摘要集中在一处，避免三个文件各自抄一遍分页与报错逻辑。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import { CANONICAL_LABELS } from '../../../contract/canonical-labels.js'
import type { OpContext } from '../../../contract/contexts.js'
import type { RepositoryRef } from '../../../contract/entities.js'
import type { OpResult } from '../../../contract/results.js'
import { PAGINATION } from '../../../contract/pagination.js'
import { normalizeColor } from '../../../../shared/label-color/src/colors.js'
import { fail } from '../../../kernel/preflight.js'
import { failGitea } from '../errors.js'
import { repoRefOf } from '../model/repo-identity.js'
import { looksLikeRepoPath } from '../repo/identity.js'
import { requestLabelsList } from '../requests.js'
import { emitReadDegraded } from '../support/read-log.js'
import { OUTBOUND_READ_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'

/** Gitea 标签列表每页拉取条数（按 `limit=50` 分页查询，取自契约单源默认页大小）。 */
export const GITEA_LABEL_LIST_LIMIT = PAGINATION.github.limitDefault

/** 列表翻页安全上限，防止异常服务端持续返回满页导致无限请求循环。 */
export const GITEA_LABEL_LIST_MAX_PAGES = PAGINATION.gitlab.labelListMaxPages

/** 自动补建缺失标签且未指定合法颜色时的兜底十六进制色值（带 `#`）。 */
export const GITEA_DEFAULT_LABEL_COLOR = '#ededed'

/** Gitea 仓库标签在房间内部的完整表示（保留远端数字 `id` 供写操作使用）。 */
export interface GiteaRepoLabel {
  id: number
  name: string
  /** 不带 `#` 的 6 位小写十六进制；远端未配或非合法六位色值时为空串 `''`。 */
  color: string
  description?: string
}

/** 契约核心标签小写名称到标准 6 位小写十六进制色值的映射，供自动补建标签时优先复用契约默认色。 */
const CANONICAL_COLOR_BY_LOWER_NAME: ReadonlyMap<string, string> = new Map(
  CANONICAL_LABELS.map((item) => [item.name.toLowerCase(), normalizeColor(item.color) || 'ededed']),
)

/**
 * 将任意错误值提取为简短可读文本，供提示语摘要使用；绝不用 `[object Object]` 占位。
 */
export function errText(err: unknown): string {
  if (typeof err === 'string') return err
  if (err !== null && typeof err === 'object') {
    const bag = err as Record<string, unknown>
    if (typeof bag['message'] === 'string' && bag['message']) return String(bag['message'])
    if (typeof bag['stderr'] === 'string' && bag['stderr'].trim()) return String(bag['stderr'])
    if (typeof bag['stdout'] === 'string' && bag['stdout'].trim()) return String(bag['stdout'])
    try {
      const json = JSON.stringify(err)
      if (json && json !== '{}') return json
    } catch {
      // 对象存在循环引用时吞掉序列化异常，退回到兜底说明，避免遮蔽原始错误流程。
    }
    return '（原始输出无法转成文字）'
  }
  return String(err)
}

/**
 * 在对用户展示的中文提示后附加不超过 160 字的 `tea` 原始错误摘要。
 */
export function withRawHint(nativeMessage: string, err: unknown): string {
  const text = errText(err).trim().replace(/\s+/g, ' ')
  if (!text) return nativeMessage
  const hint = text.length > 160 ? text.slice(0, 160) + '…（已截断）' : text
  return nativeMessage + '（tea 返回的说明：' + hint + '）'
}

/**
 * 计算调用 `POST /repos/{owner}/{repo}/labels` 补建标签时要提交的 `#rrggbb` 色值。
 * 优先级：调用方显式传入的合法六位 hex > 契约核心标签默认色 > 兜底默认色 `#ededed`。
 */
export function defaultCreateColorHex(name: string, explicitColor?: string): string {
  const explicit = normalizeColor(explicitColor)
  if (explicit) return '#' + explicit
  const canonical = CANONICAL_COLOR_BY_LOWER_NAME.get(name.trim().toLowerCase())
  if (canonical) return '#' + canonical
  return GITEA_DEFAULT_LABEL_COLOR
}

/**
 * 将单条 Gitea `/labels` 响应项解析为内部 `GiteaRepoLabel`。
 * 当 `requireId` 为真时要求必须存在有效数字 `id`，否则视为响应形状不合法。
 */
function parseRepoLabelItem(raw: unknown, requireId: boolean): GiteaRepoLabel | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const bag = raw as Record<string, unknown>
  const name = typeof bag['name'] === 'string' ? bag['name'] : ''
  if (!name || !name.trim()) return null

  let id = 0
  const rawId = bag['id']
  if (rawId !== undefined && rawId !== null && rawId !== '') {
    const parsedId = typeof rawId === 'number' ? rawId : Number(rawId)
    if (!Number.isFinite(parsedId) || !Number.isInteger(parsedId)) {
      if (requireId) return null
    } else {
      id = parsedId
    }
  } else if (requireId) {
    return null
  }

  const out: GiteaRepoLabel = {
    id,
    name,
    color: normalizeColor(bag['color']) || '',
  }
  if (typeof bag['description'] === 'string' && bag['description'].trim() !== '') {
    out.description = bag['description']
  }
  return out
}

/**
 * 分页拉取 Gitea 仓库全部标签清单（`page=...&limit=50`），任一页失败或形状异常即整体失败。
 * 供 `listLabels`、`setLabels` 与 `setLabelColors` 统一复用，确保不返回残缺列表。
 */
export async function fetchRepoLabels(
  repo: RepositoryRef | null | undefined,
  ctx: OpContext | null | undefined,
  opts: { requireId?: boolean } = {},
): Promise<OpResult<GiteaRepoLabel[]>> {
  const t0 = Date.now()
  const refId = repoRefOf(repo)
  if (!refId || !looksLikeRepoPath(refId)) {
    const raw = String((repo && repo.refId) || '')
    emitReadDegraded(ctx, 'labels', 'labels:repo-ref', Date.now() - t0)
    return fail(
      ERROR_KIND.NOTFOUND,
      '未能获取全部标签：这个工作区没有可用的 Gitea 仓库标识（形如 owner/repo），因此无法向 Gitea 查询标签。请先在面板中选定对应的 Gitea 仓库，然后重试。',
      raw,
    )
  }

  const requireId = opts.requireId !== false
  const all: GiteaRepoLabel[] = []
  let page = 1

  for (;;) {
    let res
    try {
      res = await requestLabelsList(ctx || {}, refId, `page=${page}&limit=${GITEA_LABEL_LIST_LIMIT}`, OUTBOUND_READ_TIMEOUT_MS)
    } catch (err: unknown) {
      emitReadDegraded(ctx, 'labels', 'labels:transport', Date.now() - t0)
      return failGitea(
        err,
        '未能获取全部标签：' + withRawHint('向 Gitea 查询标签时执行异常。请稍后重试。', err),
        err,
        ctx || undefined,
      )
    }

    if (res.code !== 0) {
      emitReadDegraded(ctx, 'labels', 'labels:transport', Date.now() - t0)
      return failGitea(
        res,
        '未能获取全部标签：' +
          withRawHint(
            '向 Gitea 查询标签时命令没有跑成。这是插件运行环境或网络连接的问题，不是你的操作有误。这次没有拿到任何标签，请稍后重试。',
            res.stderr || res.stdout || errText(res),
          ),
        res,
        ctx || undefined,
      )
    }

    const text = typeof res.stdout === 'string' ? res.stdout : ''
    let arr: unknown = null
    try {
      arr = JSON.parse(text) as unknown
    } catch {
      emitReadDegraded(ctx, 'labels', 'labels:json', Date.now() - t0)
      return fail(
        ERROR_KIND.ENV,
        '未能获取全部标签：插件没有读懂 Gitea 助手（tea）返回的内容。这是插件运行环境的问题，不是你的操作有误。请稍后重试。',
        text,
      )
    }

    if (!Array.isArray(arr)) {
      emitReadDegraded(ctx, 'labels', 'labels:shape', Date.now() - t0)
      return fail(
        ERROR_KIND.ENV,
        '未能获取全部标签：Gitea 返回的标签清单不是预期的数组格式。这是插件运行环境的问题，不是你的操作有误。请稍后重试。',
        text,
      )
    }

    const rows = arr as unknown[]
    for (const row of rows) {
      const item = parseRepoLabelItem(row, requireId)
      if (!item) {
        emitReadDegraded(ctx, 'labels', 'labels:shape', Date.now() - t0)
        return fail(
          ERROR_KIND.ENV,
          '未能获取全部标签：Gitea 返回的标签清单里存在缺少名称或数字 ID 的记录，插件无法确认这份清单是否完整。请稍后重试。',
          text,
        )
      }
      all.push(item)
    }

    // Gitea 单页返回条数小于请求 limit 即表示已经到达最后一页。
    if (rows.length < GITEA_LABEL_LIST_LIMIT) break

    if (page >= GITEA_LABEL_LIST_MAX_PAGES) {
      emitReadDegraded(ctx, 'labels', 'labels:partial', Date.now() - t0)
      return fail(
        ERROR_KIND.ENV,
        `未能获取全部标签：这个仓库的标签数量超过了插件一次能读取的上限（${GITEA_LABEL_LIST_MAX_PAGES * GITEA_LABEL_LIST_LIMIT} 条），无法确认是否读全。请先在 Gitea 仓库中清理不再使用的标签，然后重试。`,
        text,
      )
    }
    page += 1
  }

  return { ok: true, data: all }
}
