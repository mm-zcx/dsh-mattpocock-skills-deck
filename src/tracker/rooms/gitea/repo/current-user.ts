/**
 * src/tracker/rooms/gitea/repo/current-user.ts —— 读取当前登录 Gitea 账号（`GET /user`）。
 *
 * 与 GitLab 房保持统一入口纪律：
 *   - 入口先核对 `repo.refId` 是否为合法的 `owner/repo`；
 *   - 请求经根目录 `requests.ts` 的 `requestCurrentUser` 发出；
 *   - 任意失败先落 `read.degraded` 再返回 `failGitea` 统一失败信封。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { Actor, ErrorKind } from '../../../contract/identity.js'
import type { OpContext } from '../../../contract/contexts.js'
import type { RepositoryRef } from '../../../contract/entities.js'
import type { OpResult } from '../../../contract/results.js'
import { fail } from '../../../kernel/preflight.js'
import { failGitea } from '../errors.js'
import { emitReadDegraded } from '../support/read-log.js'
import { repoRefId } from '../model/repo-identity.js'
import { normalizeActor } from '../model/normalize.js'
import { looksLikeRepoPath } from './identity.js'
import { requestCurrentUser } from '../requests.js'
import { OUTBOUND_READ_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'

function errMsg(err: unknown): string {
  if (err !== null && typeof err === 'object' && 'message' in (err as Record<string, unknown>)) {
    const m = (err as Record<string, unknown>)['message']
    if (typeof m === 'string' && m) return m
  }
  return String(err)
}

function parseJsonObject(text: unknown): Record<string, unknown> | null {
  if (typeof text !== 'string') return null
  const t = text.trim()
  if (!t) return null
  try {
    const v = JSON.parse(t) as unknown
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
    return null
  } catch {
    return null
  }
}

/** 读取当前登录的 Gitea 用户信息（契约操作 `getCurrentUser`）。 */
export async function getCurrentUser(repo: RepositoryRef, ctx: OpContext): Promise<OpResult<Actor>> {
  const t0 = Date.now()
  const id = repoRefId(repo)
  if (!looksLikeRepoPath(id)) {
    emitReadDegraded(ctx, 'currentUser', 'currentUser:repo-ref', Date.now() - t0)
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'getCurrentUser: repo.refId 缺失或不像是「owner/repo」', '')
  }

  try {
    const res = await requestCurrentUser(ctx, OUTBOUND_READ_TIMEOUT_MS)
    if (res.code !== 0) {
      emitReadDegraded(ctx, 'currentUser', 'currentUser:transport', Date.now() - t0)
      return failGitea(res, res.stderr || res.stdout || 'getCurrentUser 读取当前 Gitea 用户失败', res, ctx)
    }

    const bag = parseJsonObject(res.stdout)
    if (!bag) {
      emitReadDegraded(ctx, 'currentUser', 'currentUser:json', Date.now() - t0)
      return fail(ERROR_KIND.PARSE as ErrorKind, 'getCurrentUser: 回包不是 JSON 对象', res.stdout)
    }

    const actor = normalizeActor(bag)
    if (!actor || !actor.login) {
      emitReadDegraded(ctx, 'currentUser', 'currentUser:shape', Date.now() - t0)
      return fail(ERROR_KIND.PARSE as ErrorKind, 'getCurrentUser: 回包里缺少 login / username', res.stdout)
    }

    return { ok: true, data: actor }
  } catch (err: unknown) {
    emitReadDegraded(ctx, 'currentUser', 'currentUser:transport', Date.now() - t0)
    return failGitea(err, errMsg(err), err, ctx)
  }
}

export default { getCurrentUser }
