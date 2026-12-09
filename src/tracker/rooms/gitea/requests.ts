/**
 * src/tracker/rooms/gitea/requests.ts —— Gitea 房间根目录唯一 REST 请求边界。
 *
 * 按 `docs/adr/20261105-gitlab-room-request-boundary.md` 的架构约定：
 * 房内所有 `tea api` 远端请求（URL 路径、HTTP 方法、请求体形状、是否附带响应头）
 * 一律在本文件以具名函数收口，业务模块（issues / comments / labels / graph / repo / project）
 * 只做参数校验、模型归一、业务编排与日志记录，不再散落手拼 REST 路径。
 */

import { teaClient } from './client.js'
import type { TeaCtx, TeaRunResult } from './client.js'
import {
  commentsPath,
  currentUserPath,
  dependenciesPath,
  issueLabelsPath,
  issuePath,
  issuesPath,
  labelPath,
  labelsPath,
  orgReposPath,
  repoPath,
  userReposPath,
  versionPath,
} from './queries.js'

/** `GET /user`：读取当前登录用户信息。 */
export function requestCurrentUser(ctx: TeaCtx, timeout?: number): Promise<TeaRunResult> {
  return teaClient(ctx).api(currentUserPath(), {}, { timeout })
}

/** `GET /version`（可选 `-i` 输出响应头）：用于探活与额度头探测。 */
export function requestVersion(ctx: TeaCtx, opts: { includeHeaders?: boolean; timeout?: number } = {}): Promise<TeaRunResult> {
  return teaClient(ctx).api(versionPath(), { includeHeaders: opts.includeHeaders }, { timeout: opts.timeout })
}

/** `GET /repos/{owner}/{repo}`：读取仓库元数据与 `permissions` 权限对象。 */
export function requestRepoInfo(ctx: TeaCtx, refId: string, timeout?: number): Promise<TeaRunResult> {
  return teaClient(ctx).api(repoPath(refId), {}, { timeout })
}

/** `GET /repos/{owner}/{repo}/issues?{query}`：按查询串拉取议题列表。 */
export function requestIssuesList(
  ctx: TeaCtx,
  refId: string,
  query: string,
  opts: { includeHeaders?: boolean; timeout?: number } = {},
): Promise<TeaRunResult> {
  return teaClient(ctx).api(issuesPath(refId, query), { includeHeaders: opts.includeHeaders }, { timeout: opts.timeout })
}

/** `GET /repos/{owner}/{repo}/issues?type=issues&state={state}&limit=1`（带 `-i`）：读 `X-Total-Count` 响应头。 */
export function requestIssuesHeadCount(
  ctx: TeaCtx,
  refId: string,
  state: 'open' | 'closed',
  timeout?: number,
): Promise<TeaRunResult> {
  const query = `type=issues&state=${state}&limit=1&page=1`
  return teaClient(ctx).api(issuesPath(refId, query), { includeHeaders: true }, { timeout })
}

/** `GET /repos/{owner}/{repo}/issues/{index}`：读取单张议题。 */
export function requestIssue(
  ctx: TeaCtx,
  refId: string,
  index: string | number,
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(issuePath(refId, index), {}, { timeout })
}

/** `GET /repos/{owner}/{repo}/issues/{index}/comments`：读取单张议题的评论列表。 */
export function requestIssueComments(
  ctx: TeaCtx,
  refId: string,
  index: string | number,
  query = '',
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(commentsPath(refId, index, query), {}, { timeout })
}

/** `POST /repos/{owner}/{repo}/issues`：新建议题。 */
export function requestCreateIssue(
  ctx: TeaCtx,
  refId: string,
  body: Record<string, unknown>,
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(issuesPath(refId), { method: 'POST', body }, { timeout })
}

/** `PATCH /repos/{owner}/{repo}/issues/{index}`：更新议题（标题、正文、状态、指派人等）。 */
export function requestUpdateIssue(
  ctx: TeaCtx,
  refId: string,
  index: string | number,
  body: Record<string, unknown>,
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(issuePath(refId, index), { method: 'PATCH', body }, { timeout })
}

/** `POST /repos/{owner}/{repo}/issues/{index}/comments`：发表评论。 */
export function requestCreateComment(
  ctx: TeaCtx,
  refId: string,
  index: string | number,
  body: string,
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(commentsPath(refId, index), { method: 'POST', body: { body } }, { timeout })
}

/** `GET /repos/{owner}/{repo}/labels?{query}`：读取仓库标签列表。 */
export function requestLabelsList(
  ctx: TeaCtx,
  refId: string,
  query = '',
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(labelsPath(refId, query), {}, { timeout })
}

/** `POST /repos/{owner}/{repo}/labels`：新建仓库标签（色值需带 `#rrggbb`）。 */
export function requestCreateLabel(
  ctx: TeaCtx,
  refId: string,
  body: { name: string; color: string; description?: string },
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(labelsPath(refId), { method: 'POST', body }, { timeout })
}

/** `PATCH /repos/{owner}/{repo}/labels/{id}`：更新仓库标签色值或说明。 */
export function requestUpdateLabel(
  ctx: TeaCtx,
  refId: string,
  labelId: string | number,
  body: { name?: string; color?: string; description?: string },
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(labelPath(refId, labelId), { method: 'PATCH', body }, { timeout })
}

/** `PUT /repos/{owner}/{repo}/issues/{index}/labels`：以 label ID 数组整集覆盖议题标签。 */
export function requestReplaceIssueLabels(
  ctx: TeaCtx,
  refId: string,
  index: string | number,
  labelIds: number[],
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(issueLabelsPath(refId, index), { method: 'PUT', body: { labels: labelIds } }, { timeout })
}

/** `GET /repos/{owner}/{repo}/issues/{index}/dependencies`：读取原生阻塞依赖列表。 */
export function requestIssueDependencies(
  ctx: TeaCtx,
  refId: string,
  index: string | number,
  query = '',
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(dependenciesPath(refId, index, query), {}, { timeout })
}

/** `POST /repos/{owner}/{repo}/issues/{index}/dependencies`：添加一条原生阻塞依赖（入参为 IssueMeta）。 */
export function requestAddIssueDependency(
  ctx: TeaCtx,
  refId: string,
  index: string | number,
  dependency: { owner: string; repo: string; index: number },
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(dependenciesPath(refId, index), { method: 'POST', body: dependency }, { timeout })
}

/** `DELETE /repos/{owner}/{repo}/issues/{index}/dependencies`：移除一条原生阻塞依赖（入参为 IssueMeta）。 */
export function requestRemoveIssueDependency(
  ctx: TeaCtx,
  refId: string,
  index: string | number,
  dependency: { owner: string; repo: string; index: number },
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(dependenciesPath(refId, index), { method: 'DELETE', body: dependency }, { timeout })
}

/** `POST /user/repos`：在当前登录用户名下新建 Gitea 仓库。 */
export function requestCreateUserRepo(
  ctx: TeaCtx,
  body: Record<string, unknown>,
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(userReposPath(), { method: 'POST', body }, { timeout })
}

/** `POST /orgs/{org}/repos`：在指定组织名下新建 Gitea 仓库。 */
export function requestCreateOrgRepo(
  ctx: TeaCtx,
  org: string,
  body: Record<string, unknown>,
  timeout?: number,
): Promise<TeaRunResult> {
  return teaClient(ctx).api(orgReposPath(org), { method: 'POST', body }, { timeout })
}
