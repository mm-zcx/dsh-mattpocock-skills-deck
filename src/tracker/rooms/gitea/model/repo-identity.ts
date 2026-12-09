/**
 * src/tracker/rooms/gitea/model/repo-identity.ts —— 从仓库引用或识别句柄提取 Gitea 仓库标识。
 *
 * 本文件只做纯字符串提取与形状判定，不 import 契约类型、不发请求、不记日志。
 * Gitea 的仓库标识固定为两段式 `owner/repo`（不支持 GitLab 那种多层嵌套分组）。
 */

type RepoRefLike = { refId?: unknown; name?: unknown } | null | undefined
type RepoHandleLike = { refId?: unknown; cwd?: unknown } | null | undefined

/** 拆出来的两段式 Gitea 仓库坐标。 */
export interface GiteaOwnerRepo {
  owner: string
  repo: string
}

/**
 * 取仓库标识：`refId` 优先，缺失时回退 `name`，均无时返回空串。
 * 保留原样不额外截断，调用方在发请求前可配合 `repoOwnerAndName` 做形状校验。
 */
export function repoRefId(repo: RepoRefLike): string {
  if (!repo) return ''
  if (typeof repo.refId === 'string' && repo.refId) return repo.refId
  if (typeof repo.name === 'string' && repo.name) return repo.name
  return ''
}

/**
 * 严格取修剪后的 `refId`（不回退 `name`），为空或包含空白字符时返回空串。
 * 适用于写标签、改色、发阻塞依赖等必须明确指向远端仓库的操作。
 */
export function repoRefOf(repo: { refId?: unknown } | null | undefined): string {
  const raw = repo && typeof repo.refId === 'string' ? repo.refId.trim() : ''
  if (!raw || /\s/.test(raw)) return ''
  return raw
}

/**
 * 把 `refId` 解析为严格的 Gitea 两段式 `{ owner, repo }`；形状不符返回 `null`。
 *
 * 合法示例：`mm-kzl/demo`、`my-org/backend.api`
 * 非法示例：`demo`（缺 owner）、`a/b/c`（超过两段）、`a /b`（含空白）、`/a/b`（首尾斜杠）
 */
export function repoOwnerAndName(repo: { refId?: unknown } | string | null | undefined): GiteaOwnerRepo | null {
  const raw = typeof repo === 'string'
    ? repo.trim()
    : (repo && typeof repo.refId === 'string' ? repo.refId.trim() : '')
  if (!raw || /\s/.test(raw)) return null
  if (raw.startsWith('/') || raw.endsWith('/')) return null
  const segs = raw.split('/')
  if (segs.length !== 2) return null
  const owner = segs[0]
  const name = segs[1]
  if (!owner || !name) return null
  return { owner, repo: name }
}

/**
 * 从识别句柄中取标识：`refId` 优先，缺失时回退 `cwd`，再缺返回空串。
 */
export function repoHandleId(handle: RepoHandleLike): string {
  if (!handle) return ''
  if (typeof handle.refId === 'string' && handle.refId) return handle.refId
  if (typeof handle.cwd === 'string' && handle.cwd) return handle.cwd
  return ''
}
