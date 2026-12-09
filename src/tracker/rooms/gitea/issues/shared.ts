/**
 * src/tracker/rooms/gitea/issues/shared.ts —— Gitea 票读写路径共用的分页常量、JSON 容错与 PR 过滤辅助。
 *
 * 约定：
 *   - Gitea REST `/repos/{owner}/{repo}/issues` 单页 `limit` 上限固定为 50（由契约 `PAGINATION` 统一取值，
 *     避免在房内散落裸数字导致与门禁 `verify-pagination-limits.ts` 冲突）；
 *   - 尽管请求显式携带了 `type=issues`，仍对返回的每页数组经过 `isPullRequestItem` 做一次防御性过滤，
 *     兼容老版本 Gitea 列表接口偶发混入 Pull Request 的情况。
 */

import type { BackendContext, OpContext } from '../../../contract/contexts.js'
import type { RepositoryRef } from '../../../contract/entities.js'
import type { ListFilter } from '../../../contract/inputs.js'
import { PAGINATION } from '../../../contract/pagination.js'
import type { TeaRunResult } from '../client.js'
import { isPullRequestItem } from '../model/normalize.js'

/** 仓库入参裁剪形状：读写操作仅需 `refId` 与兜底 `name`。 */
export type RepoLike = Partial<RepositoryRef> | null | undefined

/** 上下文入参裁剪形状：兼容仅传入 `OpContext` 或 `BackendContext` 任意一侧。 */
export type CtxLike = Partial<OpContext> & Partial<BackendContext>

/** 未经归一的 Gitea REST 原始 JSON 对象。 */
export type RawBag = Record<string, unknown>

/** Gitea REST 单页条数上限（50 条，借自契约默认页大小单源值）。 */
export const GITEA_PAGE_LIMIT = PAGINATION.github.limitDefault

/** 契约 `listPage` 缺省与封顶条数（与 GitHub / GitLab / Markdown 保持同口径）。 */
export const CONTRACT_PAGE_DEFAULT_LIMIT = PAGINATION.github.limitDefault
export const CONTRACT_PAGE_MAX_LIMIT = PAGINATION.github.limitMax

/** 全量列表安全翻页上限（10 页 × 50 = 500 条）与地图薄查封顶页数（10 页）。 */
export const GITEA_LIST_MAX_PAGES = PAGINATION.github.restMaxPages
export const GITEA_MAP_MAX_PAGES = PAGINATION.gitlab.mapListMaxPages

/** 单张地图子票硬上限（1000 张）与幂等锚慢路扫描上限（100 张）。 */
export const GITEA_SUB_ISSUES_MAX = PAGINATION.gitlab.subIssuesMax
export const GITEA_ANCHOR_SCAN_LIMIT = PAGINATION.gitlab.anchorLookupScanLimit

/** 将未知值收敛为非数组对象袋；不满足则返回 `null`。 */
export function asBag(value: unknown): RawBag | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as RawBag
}

/**
 * 容错解析 JSON；若 `-i` 输出在部分环境意外把 HTTP 响应头拼进 `stdout` 开头，
 * 则剥离首个空行之前的响应头后再尝试解析一次。
 */
export function parseJsonSafe(rawText: string): unknown {
  const trimmed = String(rawText || '').trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed) as unknown
  } catch {
    if (/^HTTP\/\d/i.test(trimmed)) {
      const splitIdx = trimmed.search(/\r?\n\r?\n/)
      if (splitIdx >= 0) {
        const bodyPart = trimmed.slice(splitIdx).trim()
        if (bodyPart) {
          try {
            return JSON.parse(bodyPart) as unknown
          } catch {
            return null
          }
        }
      }
    }
    return null
  }
}

/** 安全提取异常对象的可读消息。 */
export function errMsg(err: unknown): string {
  if (err !== null && typeof err === 'object' && 'message' in (err as Record<string, unknown>)) {
    const m = (err as Record<string, unknown>)['message']
    if (typeof m === 'string' && m) return m
  }
  return String(err)
}

/** 附带 `tea` 进程退出码与两路输出原文的异常对象，供 `failGitea` 统一归档。 */
export interface ApiError extends Error {
  stderr?: string
  stdout?: string
  code?: number
}

/** 构造携带原始 `tea` 进程输出的 `ApiError`。 */
export function toApiError(message: string, stderr: string, stdout: string, code: number): ApiError {
  const err = { message, stderr, stdout, code }
  return Object.assign(new Error(err.message), err) as ApiError
}

/** 将已发出的 `tea api` 请求收敛为解析后的 JSON；非零退出码时抛出携带原文的 `ApiError`。 */
export async function apiJson(request: Promise<TeaRunResult>, path: string): Promise<unknown> {
  const res = await request
  if (res.code !== 0) {
    throw toApiError(res.stderr || res.stdout || `api ${path} failed`, res.stderr, res.stdout, res.code)
  }
  return parseJsonSafe(res.stdout)
}

/**
 * 从 `-i` 响应头文本（优先 `stderr`，兜底 `stdout`）中解析 `X-Total-Count` 非负整数。
 * 缺失或非合法非负整数时返回 `null`。
 */
export function parseTotalCountHeader(stdout: unknown, stderr?: unknown): number | null {
  const readFrom = (text: unknown): number | null => {
    if (typeof text !== 'string' || !text) return null
    for (const line of text.split(/\r?\n/)) {
      const at = line.indexOf(':')
      if (at <= 0) continue
      const key = line.slice(0, at).trim().toLowerCase()
      if (key !== 'x-total-count') continue
      const rawVal = line.slice(at + 1).trim()
      if (!/^\d+$/.test(rawVal)) return null
      const num = Number(rawVal)
      if (Number.isSafeInteger(num) && num >= 0) return num
      return null
    }
    return null
  }
  const fromErr = readFrom(stderr)
  if (fromErr !== null) return fromErr
  return readFrom(stdout)
}

/** 对 Gitea `/issues` 返回数组做防御性过滤，排除 Pull Request 与非对象项。 */
export function filterOutPullRequests(rows: unknown[]): RawBag[] {
  const out: RawBag[] = []
  for (const item of rows) {
    const bag = asBag(item)
    if (!bag) continue
    if (isPullRequestItem(bag)) continue
    out.push(bag)
  }
  return out
}

/** 规整标签筛选列表：去首尾空白、去重并保持原序（空数组表示不过滤）。 */
export function normalizeLabelsFilter(filter: Partial<ListFilter> | null | undefined): string[] {
  const labels = filter && Array.isArray(filter.labels) ? filter.labels : []
  const out: string[] = []
  for (const label of labels) {
    const name = typeof label === 'string' ? label.trim() : ''
    if (name && !out.includes(name)) out.push(name)
  }
  return out
}

/** 规整状态筛选为 Gitea `state` 参数：`open` / `closed` / `all`（缺省必须显式传 `all`）。 */
export function giteaStateParam(filter: Partial<ListFilter> | null | undefined): 'open' | 'closed' | 'all' {
  const state = filter && typeof filter.state === 'string' ? filter.state.trim().toLowerCase() : ''
  if (state === 'open') return 'open'
  if (state === 'closed') return 'closed'
  return 'all'
}

/** 校验并规整 `filter.since` 为 UTC ISO 时间串；非法或缺失返回空串（不设时间窗口）。 */
export function sinceParamOf(filter: Partial<ListFilter> | null | undefined): string {
  const raw = filter && typeof filter.since === 'string' ? filter.since.trim() : ''
  if (!raw) return ''
  const ms = Date.parse(raw)
  if (!Number.isFinite(ms)) return ''
  return new Date(ms).toISOString()
}

/** 回退列表计数与建票标签列表扫描的安全翻页上限（100 页，借自 `PAGINATION` 单源值）。 */
export const GITEA_SAFE_SCAN_MAX_PAGES = PAGINATION.gitlab.labelListMaxPages

const DEFAULT_CREATE_LABEL_COLOR = '#607d8b'

/** 建票标签补建时的规整规格。 */
export interface WantedLabelSpec {
  name: string
  color: string
  description?: string
}

/** 规整新标签色值为 Gitea 要求的 `#rrggbb` 格式。 */
export function normalizeCreateLabelColor(rawColor: unknown): string {
  if (typeof rawColor !== 'string') return DEFAULT_CREATE_LABEL_COLOR
  const cleaned = rawColor.trim().replace(/^#+/, '').toLowerCase()
  if (/^[0-9a-f]{6}$/.test(cleaned)) return '#' + cleaned
  return DEFAULT_CREATE_LABEL_COLOR
}

/** 从建票输入收集去重后的期望标签规格；`type === 'map'` 时自动补齐 `wayfinder:map`。 */
export function collectWantedLabels(
  labels: ReadonlyArray<string | { name: string; color?: string; description?: string }> | undefined,
  issueType: string | undefined,
): WantedLabelSpec[] {
  const out: WantedLabelSpec[] = []
  const seen = new Set<string>()
  const pushItem = (raw: string | { name: string; color?: string; description?: string }): void => {
    if (typeof raw === 'string') {
      const name = raw.trim()
      if (!name || seen.has(name)) return
      seen.add(name)
      out.push({ name, color: DEFAULT_CREATE_LABEL_COLOR })
      return
    }
    if (raw && typeof raw === 'object') {
      const name = typeof raw.name === 'string' ? raw.name.trim() : ''
      if (!name || seen.has(name)) return
      seen.add(name)
      const spec: WantedLabelSpec = { name, color: normalizeCreateLabelColor(raw.color) }
      if (typeof raw.description === 'string' && raw.description.trim()) {
        spec.description = raw.description.trim()
      }
      out.push(spec)
    }
  }
  if (Array.isArray(labels)) {
    for (const item of labels) pushItem(item)
  }
  if (issueType === 'map' && !seen.has('wayfinder:map')) {
    pushItem('wayfinder:map')
  }
  return out
}

/** 从指派人输入提取去重后的 Gitea 用户名数组 `string[]`。 */
export function collectAssigneeLogins(
  assignees: ReadonlyArray<string | { login: string }> | undefined,
): string[] {
  if (!Array.isArray(assignees)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of assignees) {
    const login =
      typeof item === 'string'
        ? item.trim()
        : item && typeof item === 'object' && typeof item.login === 'string'
          ? item.login.trim()
          : ''
    if (!login || seen.has(login)) continue
    seen.add(login)
    out.push(login)
  }
  return out
}

