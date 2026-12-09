/**
 * src/tracker/rooms/gitea/repo/permissions.ts —— 读取当前账号在目标 Gitea 仓库的权限。
 *
 * Gitea `GET /repos/{owner}/{repo}` 返回 `permissions: { admin: boolean, push: boolean, pull: boolean }`：
 *   - `push`：`permissions.admin === true || permissions.push === true`；
 *   - `triage`：Gitea 的议题整理（改标签/指派/开关票）要求具备写权限（或管理员权限），
 *     对应 `permissions.admin === true || permissions.push === true`（如果未来实例提供 `triage: boolean` 字段则一并认可）。
 *   - 若回包缺少 `permissions` 或不含任何布尔权限字段，诚实返回 `PARSE` 失败，绝不猜测为 `false`。
 */

import { ERROR_KIND } from '../../../contract/vocabulary.js'
import type { ErrorKind } from '../../../contract/identity.js'
import type { OpContext } from '../../../contract/contexts.js'
import type { RepositoryRef } from '../../../contract/entities.js'
import type { OpResult, RepoPermissions } from '../../../contract/results.js'
import { fail } from '../../../kernel/preflight.js'
import { failGitea } from '../errors.js'
import { emitReadDegraded } from '../support/read-log.js'
import { repoRefId } from '../model/repo-identity.js'
import { looksLikeRepoPath } from './identity.js'
import { requestRepoInfo } from '../requests.js'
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

/** 读取当前账号对目标 Gitea 仓库的 `push` / `triage` 权限（契约操作 `getRepoPermissions`）。 */
export async function getRepoPermissions(repo: RepositoryRef, ctx: OpContext): Promise<OpResult<RepoPermissions>> {
  const t0 = Date.now()
  const id = repoRefId(repo)
  if (!looksLikeRepoPath(id)) {
    emitReadDegraded(ctx, 'permissions', 'permissions:repo-ref', Date.now() - t0)
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'getRepoPermissions: repo.refId 缺失或不像是「owner/repo」', '')
  }

  try {
    const res = await requestRepoInfo(ctx, id, OUTBOUND_READ_TIMEOUT_MS)
    if (res.code !== 0) {
      emitReadDegraded(ctx, 'permissions', 'permissions:transport', Date.now() - t0)
      return failGitea(res, res.stderr || res.stdout || 'getRepoPermissions 读取仓库权限失败', res, ctx)
    }

    const text = String(res.stdout || '').trim()
    if (!text || text === 'null') {
      emitReadDegraded(ctx, 'permissions', 'permissions:empty', Date.now() - t0)
      return fail(ERROR_KIND.PARSE as ErrorKind, 'getRepoPermissions: 回包为空，无法确认权限', res.stdout)
    }

    const bag = parseJsonObject(text)
    if (!bag) {
      emitReadDegraded(ctx, 'permissions', 'permissions:json', Date.now() - t0)
      return fail(ERROR_KIND.PARSE as ErrorKind, 'getRepoPermissions: 回包不是 JSON 对象', res.stdout)
    }

    const perms = bag['permissions']
    if (!perms || typeof perms !== 'object' || Array.isArray(perms)) {
      emitReadDegraded(ctx, 'permissions', 'permissions:no-fields', Date.now() - t0)
      return fail(ERROR_KIND.PARSE as ErrorKind, 'getRepoPermissions: 回包缺少 permissions 对象', text)
    }

    const p = perms as Record<string, unknown>
    const hasPush = typeof p['push'] === 'boolean'
    const hasAdmin = typeof p['admin'] === 'boolean'
    const hasPull = typeof p['pull'] === 'boolean'
    const hasTriage = typeof p['triage'] === 'boolean'
    if (!hasPush && !hasAdmin && !hasPull && !hasTriage) {
      emitReadDegraded(ctx, 'permissions', 'permissions:no-fields', Date.now() - t0)
      return fail(ERROR_KIND.PARSE as ErrorKind, 'getRepoPermissions: permissions 对象不含有效布尔权限位', text)
    }

    const push = p['admin'] === true || p['push'] === true
    const triage = push || p['triage'] === true
    return { ok: true, data: { push, triage } }
  } catch (err: unknown) {
    emitReadDegraded(ctx, 'permissions', 'permissions:transport', Date.now() - t0)
    return failGitea(err, errMsg(err), err, ctx)
  }
}

export default { getRepoPermissions }
