/**
 * src/tracker/rooms/gitea/comments/write.ts —— Gitea 议题评论写入（`POST /repos/{owner}/{repo}/issues/{index}/comments`）。
 *
 * 严格遵循请求边界：通过根目录 `requests.ts` 的 `requestCreateComment` 发出请求，
 * 回包经 `normalizeComment` 归一为契约 `Comment` 形状（Gitea 评论作者字段为 `user`）。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { ErrorKind } from '../../../contract/identity.js'
import type { Comment } from '../../../contract/entities.js'
import { TRACKER_ERROR_STAGE, type OpResult } from '../../../contract/results.js'
import { fail } from '../../../kernel/preflight.js'
import { OUTBOUND_WRITE_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'
import { failGitea } from '../errors.js'
import { normalizeComment } from '../model/normalize.js'
import { repoRefId } from '../model/repo-identity.js'
import { looksLikeRepoPath } from '../repo/identity.js'
import { requestCreateComment } from '../requests.js'
import { errMsg, parseJsonSafe } from '../issues/shared.js'
import type { CtxLike, RepoLike } from '../issues/shared.js'

/**
 * 向指定 Gitea 议题发表一条评论；返回新建的 `Comment` 对象。
 *
 * @param ctx 工厂上下文（`opCtx` 缺失时顶上）
 * @param repo 目标仓库（`owner/repo`）
 * @param key 议题编号（`number` 字符串）
 * @param body 评论正文（非空）
 * @param opCtx 单次调用上下文（优先使用）
 */
export async function addComment(
  ctx: CtxLike | null | undefined,
  repo: RepoLike,
  key: string,
  body: string,
  opCtx: CtxLike | null | undefined,
): Promise<OpResult<Comment>> {
  const effective = (opCtx || ctx) as CtxLike | undefined
  const id = repoRefId(repo)
  if (!looksLikeRepoPath(id)) {
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'comment: repo.refId missing or invalid', '')
  }
  const k = String(key ?? '').trim()
  if (!k) {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'comment: key required', '', TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }
  if (typeof body !== 'string' || !body.trim()) {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'comment: body required', '', TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }

  try {
    const res = await requestCreateComment(effective || {}, id, k, body, OUTBOUND_WRITE_TIMEOUT_MS)
    if (res.code !== 0) {
      return failGitea(res, res.stderr || res.stdout || 'comment failed', res, effective)
    }

    const parsed = parseJsonSafe(res.stdout)
    const normalized = normalizeComment(parsed)
    const now = new Date().toISOString()
    const comment: Comment = normalized
      ? {
          id: normalized.id,
          author: normalized.author,
          authorAssociation: normalized.authorAssociation,
          body: normalized.body || body,
          createdAt: normalized.createdAt || now,
          updatedAt: normalized.updatedAt || now,
        }
      : {
          id: undefined,
          author: { login: '' },
          authorAssociation: '',
          body,
          createdAt: now,
          updatedAt: now,
        }
    return { ok: true, data: comment }
  } catch (err: unknown) {
    return failGitea(err, errMsg(err), err, effective)
  }
}

export default { addComment }
