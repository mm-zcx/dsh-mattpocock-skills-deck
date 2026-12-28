/**
 * src/tracker/rooms/gitea/preflight.ts —— Gitea 环境三关探活：装了 `tea`、登录有效、仓库可达。
 *
 * 严格遵循契约 G5：preflight 只检查运行环境，不预判业务能力；
 * 每一关失败都返回带 `raw` 原文的统一失败信封，便于界面展开诊断原文。
 */

import { ERROR_KIND } from '../../contract/vocabulary.js'
import type { ErrorKind } from '../../contract/identity.js'
import type { BackendContext, OpContext } from '../../contract/contexts.js'
import type { RepositoryRef } from '../../contract/entities.js'
import type { PreflightResult } from '../../contract/results.js'
import { fail, HINT_UNRECOGNIZED, preflightCacheKey, runPreflightCoalesced } from '../../kernel/preflight.js'
import { classifyGiteaError } from './errors.js'
import { repoRefId } from './model/repo-identity.js'
import { looksLikeRepoPath } from './repo/identity.js'
import { requestCurrentUser, requestRepoInfo } from './requests.js'
import { emitPreflightGatePass, emitReadDegraded } from './support/read-log.js'
import { OUTBOUND_PROBE_TIMEOUT_MS } from '../../../shared/time-config/src/values.js'

type PreflightHandle = Partial<OpContext> & Partial<BackendContext> & {
  refId?: string
  cwd?: string
  repository?: { refId?: string }
} & Partial<RepositoryRef>

type PreflightCtx = Partial<OpContext> & Partial<BackendContext>

function messageOf(e: unknown): string {
  return e !== null && typeof e === 'object' && 'message' in (e as Record<string, unknown>)
    ? String((e as Record<string, unknown>)['message'] || e)
    : String(e)
}

function asBag(v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  return v as Record<string, unknown>
}

/**
 * 第二关（登录探针）档位收敛：404 意味着主机地址或反代路径未按 Gitea API 响应，
 * 而不是「仓库不存在」，收敛成 `ENV` 以免界面把登录关误判成仓库关失败。
 */
function loginProbeKind(kind: ErrorKind): ErrorKind {
  return kind === (ERROR_KIND.NOTFOUND as ErrorKind) ? (ERROR_KIND.ENV as ErrorKind) : kind
}

/**
 * 三关探活入口：
 *   1. `resolveExecutable('tea')` 检查本机是否安装官方 `tea` CLI；
 *   2. `GET /user`（自动附带工作区匹配的 `--login`）核对登录凭据是否有效；
 *   3. 若传入合法 `owner/repo` 坐标，则请求 `GET /repos/{owner}/{repo}` 核对仓库可达性。
 */
export async function teaPreflight(
  handle: PreflightHandle | null | undefined,
  opCtx: PreflightCtx | null | undefined,
): Promise<PreflightResult> {
  const ctx = (opCtx || handle) as PreflightCtx | null | undefined
  const cwd =
    (handle && typeof handle.cwd === 'string' ? (handle.cwd as string) : undefined) ||
    (ctx && typeof ctx.cwd === 'string' ? (ctx.cwd as string) : undefined) ||
    undefined
  const hbag = (handle || {}) as Record<string, unknown>
  const repoBag = asBag(hbag['repository'])
  const refHint = String(
    (typeof hbag['refId'] === 'string' && hbag['refId']) ||
    (repoBag && typeof repoBag['refId'] === 'string' && repoBag['refId']) ||
    repoRefId(handle as { refId?: unknown; name?: unknown }) ||
    '',
  )
  const force = Boolean(hbag['force'] || ((opCtx as Record<string, unknown> | null | undefined)?.['force']))
  const scope = ctx && ctx.platform && typeof ctx.platform === 'object' ? ctx.platform : null
  if (cwd && scope) {
    return runPreflightCoalesced(
      preflightCacheKey('gitea', cwd, refHint),
      () => runTeaPreflightInner(handle, opCtx),
      { force, scope, layer: 'room' },
    )
  }
  return runTeaPreflightInner(handle, opCtx)
}

async function runTeaPreflightInner(
  handle: PreflightHandle | null | undefined,
  opCtx: PreflightCtx | null | undefined,
): Promise<PreflightResult> {
  const ctx = (opCtx || handle) as PreflightCtx | null | undefined
  const platform = ctx && ctx.platform
  const exec = ctx && ctx.exec
  const cwd =
    (handle && typeof handle.cwd === 'string' ? (handle.cwd as string) : undefined) ||
    (ctx && typeof ctx.cwd === 'string' ? (ctx.cwd as string) : undefined) ||
    undefined
  const signal = ctx?.signal || undefined
  const logCtx = ctx as OpContext | null | undefined

  // 第 1 关：检查 `tea` 可执行文件
  const t1 = Date.now()
  if (!platform || typeof platform.resolveExecutable !== 'function') {
    emitReadDegraded(logCtx, 'preflight', 'preflight:tea', Date.now() - t1)
    return fail(ERROR_KIND.ENV as ErrorKind, 'platform unavailable', '')
  }
  const exe = await platform.resolveExecutable('tea')
  if (!exe) {
    emitReadDegraded(logCtx, 'preflight', 'preflight:tea', Date.now() - t1)
    return fail(ERROR_KIND.ENV as ErrorKind, 'tea not found', '')
  }
  if (!exec || typeof exec !== 'function') {
    emitReadDegraded(logCtx, 'preflight', 'preflight:tea', Date.now() - t1)
    return fail(ERROR_KIND.ENV as ErrorKind, 'exec unavailable', '')
  }
  emitPreflightGatePass(logCtx, 1, Date.now() - t1)

  const callCtx: PreflightCtx = Object.assign({}, ctx, { cwd, signal })

  // 第 2 关：调用 `GET /user` 验证登录有效
  const t2 = Date.now()
  try {
    const authRes = await requestCurrentUser(callCtx, OUTBOUND_PROBE_TIMEOUT_MS)
    if (authRes.code !== 0) {
      const out = String(authRes.stdout || '') + '\n' + String(authRes.stderr || '')
      const verdict = classifyGiteaError(authRes, ctx || undefined)
      const message = verdict.fallback ? HINT_UNRECOGNIZED : (out.trim().slice(0, 500) || 'tea api user failed')
      emitReadDegraded(logCtx, 'preflight', 'preflight:auth', Date.now() - t2)
      return fail(loginProbeKind(verdict.kind), message, out)
    }
  } catch (e: unknown) {
    const verdict = classifyGiteaError(e, ctx || undefined)
    const message = verdict.fallback ? HINT_UNRECOGNIZED : messageOf(e)
    emitReadDegraded(logCtx, 'preflight', 'preflight:auth', Date.now() - t2)
    return fail(loginProbeKind(verdict.kind), message, e)
  }
  emitPreflightGatePass(logCtx, 2, Date.now() - t2)

  // 第 3 关：若有明确 `owner/repo` 坐标，则验证仓库可达性
  const hbag = (handle || {}) as Record<string, unknown>
  const repoBag = asBag(hbag['repository'])
  const probeId =
    (typeof hbag['refId'] === 'string' && hbag['refId']) ||
    (repoBag && typeof repoBag['refId'] === 'string' && repoBag['refId']) ||
    repoRefId(handle as { refId?: unknown; name?: unknown })

  if (probeId && looksLikeRepoPath(probeId)) {
    const t3 = Date.now()
    try {
      const probe = await requestRepoInfo(callCtx, probeId, OUTBOUND_PROBE_TIMEOUT_MS)
      const out = String(probe.stdout || '') + '\n' + String(probe.stderr || '')
      if (probe.code !== 0) {
        const verdict = classifyGiteaError(probe, ctx || undefined)
        const message = verdict.fallback ? HINT_UNRECOGNIZED : (out.trim().slice(0, 500) || 'gitea repo probe failed')
        emitReadDegraded(logCtx, 'preflight', 'preflight:repo-view', Date.now() - t3)
        return fail(verdict.kind, message, out)
      }
      emitPreflightGatePass(logCtx, 3, Date.now() - t3)
    } catch (e: unknown) {
      emitReadDegraded(logCtx, 'preflight', 'preflight:api', Date.now() - t3)
      return fail(ERROR_KIND.NETWORK as ErrorKind, messageOf(e).slice(0, 500), e)
    }
  }

  return { ok: true }
}

export default teaPreflight
