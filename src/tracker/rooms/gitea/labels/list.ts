/**
 * src/tracker/rooms/gitea/labels/list.ts —— 仓库标签清单（契约操作 `listLabels`）。
 *
 * 契约要求：
 *   - 分页拉取仓库全部标签（`page=...&limit=50`），任一页失败或超上限时整体失败，绝不返回残缺列表；
 *   - 每条只保留 `name`、`color`（不带 `#` 的 6 位小写十六进制；无色时为 `''`）与可选 `description`。
 */

import type { OpContext } from '../../../contract/contexts.js'
import type { LabelColor, RepositoryRef } from '../../../contract/entities.js'
import type { LabelListResult } from '../../../contract/results.js'
import {
  GITEA_LABEL_LIST_LIMIT,
  GITEA_LABEL_LIST_MAX_PAGES,
  fetchRepoLabels,
} from './shared.js'

/** 单页向 Gitea 请求的标签条数上限。 */
export const LABEL_LIST_PER_PAGE = GITEA_LABEL_LIST_LIMIT

/** 列标签允许翻页的最大次数，用于防止异常分页死循环。 */
export const LABEL_LIST_MAX_PAGES = GITEA_LABEL_LIST_MAX_PAGES

/**
 * 列出目标 Gitea 仓库的全部标签与颜色（契约操作 `listLabels`）。
 * 返回列表按契约剥离远端内部数字 `id`，只留 `name`、`color` 与可选 `description`。
 */
export async function listLabels(repo: RepositoryRef, ctx: OpContext): Promise<LabelListResult> {
  const res = await fetchRepoLabels(repo, ctx, { requireId: false })
  if (!res.ok) return res

  const labels: LabelColor[] = res.data.map((row) => {
    const item: LabelColor = { name: row.name, color: row.color }
    if (row.description) item.description = row.description
    return item
  })
  return { ok: true, data: labels }
}

export default { listLabels }
