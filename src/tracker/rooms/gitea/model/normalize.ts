/**
 * src/tracker/rooms/gitea/model/normalize.ts —— Gitea 原始 REST 实体 → 契约标准实体归一。
 *
 * 与 Gitea `/api/v1/` 响应字段的对应关系：
 *   - 票号：`raw.number` → `Issue.key`（字符串，绝不产出冗余 `number` 字段）；
 *   - 正文：`raw.body` → `Issue.body`；
 *   - 链接：`raw.html_url`（网页端）优先，缺失时回退 `raw.url`；
 *   - 作者：`raw.user`（登录名 `login`、显示名 `full_name`、头像 `avatar_url`）；
 *   - 评论数：`raw.comments`（Gitea REST 直接提供数字）；
 *   - PR 识别：Gitea 的 `/issues` 列表在部分老版本可能混入 PR（`raw.pull_request != null`），
 *     提供 `isPullRequestItem` 供列表读路径统一过滤。
 */

import { STATE, ISSUE_TYPE } from '../../../contract/vocabulary.js'
import { markerKindInHeader } from '../../../../shared/issue-file/src/marker.js'
import type { Actor, IssueType, State } from '../../../contract/identity.js'
import type { Comment, Issue, IssueRef, Label, Milestone } from '../../../contract/entities.js'
import {
  parseHiddenBlockedBy,
  parseHiddenParent,
  parseLegacyPartOf,
  parseVisibleBlockedBy,
} from './description-markers.js'

type RawBag = Record<string, unknown>

function asBag(raw: unknown): RawBag | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw as RawBag
}

/** 判别一条 Gitea `/issues` 返回项是否为 Pull Request（用于防御性过滤）。 */
export function isPullRequestItem(raw: unknown): boolean {
  const bag = asBag(raw)
  if (!bag) return false
  return bag['pull_request'] !== null && bag['pull_request'] !== undefined
}

/** 规整标签色值：统一去掉前导 `#` 并转小写（如 `#609926` → `609926`），与 GitHub 契约一致。 */
export function normalizeColorHex(rawColor: unknown): string {
  if (typeof rawColor !== 'string') return ''
  const trimmed = rawColor.trim().replace(/^#+/, '')
  return trimmed.toLowerCase()
}

/** 将单个 Gitea 标签对象或字符串归一为契约 `Label`。 */
export function normalizeLabel(rawLabel: unknown): Label | null {
  if (typeof rawLabel === 'string') {
    const name = rawLabel.trim()
    if (!name) return null
    return { name, color: '' }
  }
  const bag = asBag(rawLabel)
  if (!bag) return null
  const name = typeof bag['name'] === 'string' ? (bag['name'] as string).trim() : ''
  if (!name) return null
  const out: Label = {
    name,
    color: normalizeColorHex(bag['color']),
  }
  if (typeof bag['description'] === 'string' && (bag['description'] as string).trim() !== '') {
    out.description = bag['description'] as string
  }
  return out
}

/** 归一标签数组；Gitea 原生支持标签，无标签时恒返回空数组 `[]`。 */
export function normalizeLabels(raw: unknown): Label[] {
  let nodes: unknown = null
  const bag = asBag(raw)
  if (bag && Array.isArray(bag['labels'])) nodes = bag['labels']
  else if (Array.isArray(raw)) nodes = raw
  else return []
  const out: Label[] = []
  for (const item of nodes as unknown[]) {
    const label = normalizeLabel(item)
    if (label) out.push(label)
  }
  return out
}

/** 将 Gitea 用户对象归一为契约 `Actor`。 */
export function normalizeActor(rawUser: unknown): Actor | null {
  const bag = asBag(rawUser)
  if (!bag) return null
  const login =
    typeof bag['login'] === 'string' && bag['login'].trim()
      ? (bag['login'] as string).trim()
      : typeof bag['username'] === 'string' && bag['username'].trim()
        ? (bag['username'] as string).trim()
        : ''
  if (!login) return null
  const out: Actor = { login }
  const displayName =
    typeof bag['full_name'] === 'string' && bag['full_name'].trim()
      ? (bag['full_name'] as string).trim()
      : typeof bag['name'] === 'string' && bag['name'].trim()
        ? (bag['name'] as string).trim()
        : ''
  if (displayName) out.name = displayName
  if (typeof bag['avatar_url'] === 'string' && bag['avatar_url'].trim()) {
    out.avatarUrl = (bag['avatar_url'] as string).trim()
  }
  const userType = typeof bag['type'] === 'string' ? bag['type'].toLowerCase() : ''
  if (userType === 'bot' || bag['is_bot'] === true) {
    out.kind = 'bot'
  } else if (typeof bag['kind'] === 'string' && bag['kind']) {
    out.kind = bag['kind'] as string
  }
  return out
}

/** 归一指派人列表（兼容 `assignees` 数组与历史单字段 `assignee`）。 */
export function normalizeAssignees(raw: unknown): Actor[] {
  const bag = asBag(raw)
  if (!bag) return []
  const arr = Array.isArray(bag['assignees'])
    ? (bag['assignees'] as unknown[])
    : bag['assignee']
      ? [bag['assignee']]
      : []
  const out: Actor[] = []
  const seen = new Set<string>()
  for (const item of arr) {
    const actor = normalizeActor(item)
    if (!actor || seen.has(actor.login)) continue
    seen.add(actor.login)
    out.push(actor)
  }
  return out
}

/** 归一里程碑对象；不存在时返回 `undefined`（契约 MISSING）。 */
export function normalizeMilestone(rawMile: unknown): Milestone | undefined {
  const bag = asBag(rawMile)
  if (!bag) return undefined
  const title = typeof bag['title'] === 'string' ? (bag['title'] as string).trim() : ''
  if (!title) return undefined
  const out: Milestone = { name: title }
  if (typeof bag['description'] === 'string' && bag['description'].trim() !== '') {
    out.description = bag['description'] as string
  }
  const stateRaw = bag['state'] ? String(bag['state']).toLowerCase() : ''
  if (stateRaw === 'closed' || stateRaw === 'close') out.state = 'closed'
  else if (stateRaw === 'open' || stateRaw === 'opened' || stateRaw === 'active') out.state = 'open'
  const due = bag['due_on'] ?? bag['dueOn'] ?? null
  if (due != null) out.dueOn = String(due)
  else if ('due_on' in bag || 'dueOn' in bag) out.dueOn = null
  return out
}

/** 归一单条评论对象。 */
export function normalizeComment(rawComment: unknown): Comment | null {
  const bag = asBag(rawComment)
  if (!bag) return null
  const body = typeof bag['body'] === 'string' ? (bag['body'] as string) : ''
  const author = normalizeActor(bag['user'] || bag['author']) || { login: '' }
  return {
    id: bag['id'] != null ? String(bag['id']) : undefined,
    author,
    authorAssociation: typeof bag['authorAssociation'] === 'string' ? (bag['authorAssociation'] as string) : '',
    body,
    createdAt:
      typeof bag['created_at'] === 'string'
        ? (bag['created_at'] as string)
        : typeof bag['createdAt'] === 'string'
          ? (bag['createdAt'] as string)
          : '',
    updatedAt:
      typeof bag['updated_at'] === 'string'
        ? (bag['updated_at'] as string)
        : typeof bag['updatedAt'] === 'string'
          ? (bag['updatedAt'] as string)
          : '',
  }
}

/** 归一评论列表（支持传入评论数组或带 `commentsList` / `comments` 数组字段的聚合对象）。 */
export function normalizeComments(raw: unknown): Comment[] {
  let list: unknown = null
  if (Array.isArray(raw)) {
    list = raw
  } else {
    const bag = asBag(raw)
    // 注意：Gitea 单票对象的 `comments` 字段通常是数字（评论总数），聚合后的数组放在 `commentsList` 或数组形式的 `comments` 中。
    if (bag && Array.isArray(bag['commentsList'])) list = bag['commentsList']
    else if (bag && Array.isArray(bag['comments'])) list = bag['comments']
  }
  if (!Array.isArray(list)) return []
  const out: Comment[] = []
  for (const item of list) {
    const comment = normalizeComment(item)
    if (comment) out.push(comment)
  }
  return out
}

function bodyOf(raw: unknown): string {
  const bag = asBag(raw)
  if (!bag) return ''
  if (typeof bag['body'] === 'string') return bag['body'] as string
  if (typeof bag['description'] === 'string') return bag['description'] as string
  return ''
}

function deriveKey(raw: unknown): string {
  const bag = asBag(raw)
  if (!bag) return '0'
  if (typeof bag['key'] === 'string' && bag['key']) return bag['key'] as string
  if (bag['number'] != null) return String(bag['number'])
  if (bag['index'] != null) return String(bag['index'])
  if (bag['id'] != null) return String(bag['id'])
  return '0'
}

function deriveState(raw: unknown): State {
  const bag = asBag(raw)
  const s = bag && bag['state'] != null ? String(bag['state']).toLowerCase() : 'open'
  if (s === 'closed' || s === 'close') return STATE.CLOSED as State
  return STATE.OPEN as State
}

function deriveType(raw: unknown): IssueType {
  // 判定顺序红线：正文文件头标记最前（规格标记） → 标签（wayfinder:map） → 普通票。
  if (markerKindInHeader(bodyOf(raw)) === 'spec') return ISSUE_TYPE.SPEC as IssueType
  const labels = normalizeLabels(raw)
  if (labels.some((l) => l.name === 'wayfinder:map')) return ISSUE_TYPE.MAP as IssueType
  const bag = asBag(raw)
  if (bag && (bag['isMap'] === true || bag['type'] === 'map')) return ISSUE_TYPE.MAP as IssueType
  return ISSUE_TYPE.ISSUE as IssueType
}

function deriveParentKey(raw: unknown): string | null {
  const bag = asBag(raw)
  const body = bodyOf(raw)
  const hidden = parseHiddenParent(body)
  if (hidden) return hidden
  const legacy = parseLegacyPartOf(body)
  if (legacy) return legacy
  if (bag && typeof bag['parentKey'] === 'string') return bag['parentKey'] as string
  return null
}

function deriveBlockedBy(raw: unknown): IssueRef[] {
  const bag = asBag(raw)
  const native = bag && (Array.isArray(bag['dependencies']) ? bag['dependencies'] : Array.isArray(bag['blockedBy']) ? bag['blockedBy'] : null)
  if (Array.isArray(native)) {
    if (native.length > 0) {
      const out: IssueRef[] = []
      const seen = new Set<string>()
      for (const item of native) {
        const b = asBag(item)
        const k = b && b['number'] != null ? String(b['number']) : b && b['key'] != null ? String(b['key']) : ''
        if (!k || seen.has(k)) continue
        seen.add(k)
        out.push({
          key: k,
          title: b && typeof b['title'] === 'string' ? (b['title'] as string) : '#' + k,
          state: b && String(b['state']).toLowerCase() === 'closed' ? (STATE.CLOSED as State) : (STATE.OPEN as State),
          type: ISSUE_TYPE.ISSUE as IssueType,
        })
      }
      return out
    }
    if (bag && ('dependencies' in bag || 'blockedBy' in bag)) return []
  }

  const body = bodyOf(raw)
  const hiddenTable = parseHiddenBlockedBy(body)
  if (hiddenTable !== null) {
    return hiddenTable.map((k) => ({
      key: String(k),
      title: '#' + String(k),
      state: STATE.OPEN as State,
      type: ISSUE_TYPE.ISSUE as IssueType,
    }))
  }
  const visible = parseVisibleBlockedBy(body)
  if (visible !== null) {
    return visible.map((r) => ({
      key: String(r.key),
      title: r.title,
      state: STATE.OPEN as State,
      type: ISSUE_TYPE.ISSUE as IssueType,
    }))
  }
  return []
}

/**
 * 将 Gitea REST 原始议题对象归一为契约标准 `Issue`。
 */
export function normalizeIssue(raw: unknown): Issue {
  const bag = asBag(raw)
  const key = deriveKey(raw)
  const type = deriveType(raw)
  const state = deriveState(raw)
  const labels = normalizeLabels(raw)
  const assignees = normalizeAssignees(raw)
  const comments = normalizeComments(raw)
  const blockedBy = deriveBlockedBy(raw)
  const parentKey = deriveParentKey(raw)

  const title = bag && typeof bag['title'] === 'string' ? (bag['title'] as string) : ''
  const body = bodyOf(raw)
  const url =
    bag && typeof bag['html_url'] === 'string' && bag['html_url']
      ? (bag['html_url'] as string)
      : bag && typeof bag['url'] === 'string'
        ? (bag['url'] as string)
        : ''
  const createdAt =
    bag && typeof bag['created_at'] === 'string'
      ? (bag['created_at'] as string)
      : bag && typeof bag['createdAt'] === 'string'
        ? (bag['createdAt'] as string)
        : ''
  const updatedAt =
    bag && typeof bag['updated_at'] === 'string'
      ? (bag['updated_at'] as string)
      : bag && typeof bag['updatedAt'] === 'string'
        ? (bag['updatedAt'] as string)
        : ''
  const closedAtRaw = bag ? (bag['closed_at'] != null ? bag['closed_at'] : bag['closedAt']) : undefined
  const closedAt = typeof closedAtRaw === 'string' ? closedAtRaw : null

  const issue: Issue = {
    key,
    effortId: '',
    type,
    title,
    state,
    body,
    url,
    createdAt,
    updatedAt,
    closedAt,
    parentKey,
    labels,
    assignees,
    comments,
    blockedBy,
    reason: bag && typeof bag['reason'] === 'string' ? (bag['reason'] as string) : '',
  }

  // Gitea 单票对象的 `comments` 字段为评论总数整数；仅当它是有效非负整数时填入 commentCount。
  const totalRaw =
    bag && typeof bag['comments'] === 'number'
      ? bag['comments']
      : bag && bag['commentCount'] != null
        ? bag['commentCount']
        : undefined
  const totalNum =
    typeof totalRaw === 'number'
      ? totalRaw
      : typeof totalRaw === 'string' && totalRaw.trim() !== ''
        ? Number(totalRaw)
        : NaN
  if (isFinite(totalNum) && totalNum >= 0) {
    issue.commentCount = Math.floor(totalNum)
  }

  const mileRaw = bag ? bag['milestone'] : undefined
  if (mileRaw && typeof mileRaw === 'object') {
    const m = normalizeMilestone(mileRaw)
    if (m) issue.milestone = m
  }

  const authorRaw = bag ? bag['user'] || bag['author'] : undefined
  if (authorRaw && typeof authorRaw === 'object') {
    const a = normalizeActor(authorRaw)
    if (a) issue.author = a
  }

  return issue
}

export default normalizeIssue
