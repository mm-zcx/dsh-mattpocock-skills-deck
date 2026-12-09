/**
 * src/tracker/rooms/gitea/queries.ts —— Gitea REST API 路径与查询串拼装（纯函数）。
 *
 * `tea api` 会自动在当前登录实例的 `/api/v1/` 下拼接传入路径，因此本文件统一输出
 * 相对 `/api/v1/` 的干净路径（例如 `repos/owner/repo/issues`、`user`、`version`）。
 *
 * 约定：
 *   - 仓库坐标 `owner/repo` 拆成两段分别做 `encodeURIComponent`，保留中间的斜杠，
 *     避免把 `/` 编码成 `%2F` 导致 Gitea 路由返回 404（这与 GitLab 把整段编码不同）。
 *   - 查询串仅在非空时附带 `?`，避免无条件请求多出尾随问号。
 */

/** 把 `owner/repo` 解析并逐段编码为 `owner/repo` 路径片段。 */
function encodeOwnerRepo(refId: string): string {
  const trimmed = String(refId || '').trim()
  const idx = trimmed.indexOf('/')
  if (idx <= 0 || idx === trimmed.length - 1) {
    return encodeURIComponent(trimmed)
  }
  const owner = trimmed.slice(0, idx)
  const repo = trimmed.slice(idx + 1)
  return `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
}

/** 单个仓库根路径：`repos/{owner}/{repo}`。 */
export function repoPath(refId: string): string {
  return `repos/${encodeOwnerRepo(refId)}`
}

/** 仓库议题列表路径：`repos/{owner}/{repo}/issues[?query]`。 */
export function issuesPath(refId: string, query = ''): string {
  const base = `${repoPath(refId)}/issues`
  return query ? `${base}?${query}` : base
}

/** 单张议题路径：`repos/{owner}/{repo}/issues/{index}`。 */
export function issuePath(refId: string, index: string | number): string {
  return `${repoPath(refId)}/issues/${encodeURIComponent(String(index))}`
}

/** 单张议题评论路径：`repos/{owner}/{repo}/issues/{index}/comments[?query]`。 */
export function commentsPath(refId: string, index: string | number, query = ''): string {
  const base = `${issuePath(refId, index)}/comments`
  return query ? `${base}?${query}` : base
}

/** 仓库标签列表/创建路径：`repos/{owner}/{repo}/labels[?query]`。 */
export function labelsPath(refId: string, query = ''): string {
  const base = `${repoPath(refId)}/labels`
  return query ? `${base}?${query}` : base
}

/** 单个仓库标签路径：`repos/{owner}/{repo}/labels/{id}`。 */
export function labelPath(refId: string, labelId: string | number): string {
  return `${repoPath(refId)}/labels/${encodeURIComponent(String(labelId))}`
}

/** 单张议题标签覆盖路径：`repos/{owner}/{repo}/issues/{index}/labels`。 */
export function issueLabelsPath(refId: string, index: string | number): string {
  return `${issuePath(refId, index)}/labels`
}

/** 单张议题原生阻塞依赖路径：`repos/{owner}/{repo}/issues/{index}/dependencies[?query]`。 */
export function dependenciesPath(refId: string, index: string | number, query = ''): string {
  const base = `${issuePath(refId, index)}/dependencies`
  return query ? `${base}?${query}` : base
}

/** 当前登录用户路径：`user`。 */
export function currentUserPath(): string {
  return 'user'
}

/** 服务器版本探活路径：`version`。 */
export function versionPath(): string {
  return 'version'
}

/** 个人名下新建仓库路径：`user/repos`。 */
export function userReposPath(): string {
  return 'user/repos'
}

/** 组织名下新建仓库路径：`orgs/{org}/repos`。 */
export function orgReposPath(org: string): string {
  return `orgs/${encodeURIComponent(String(org || '').trim())}/repos`
}

export default {
  repoPath,
  issuesPath,
  issuePath,
  commentsPath,
  labelsPath,
  labelPath,
  issueLabelsPath,
  dependenciesPath,
  currentUserPath,
  versionPath,
  userReposPath,
  orgReposPath,
}
