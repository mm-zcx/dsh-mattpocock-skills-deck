/**
 * src/tracker/rooms/gitea/support/read-log.ts —— Gitea 房读路径降级与探活日志辅助。
 *
 * 复用全仓已登记的常驻日志事件（`read.degraded`、`preflight.gate`、`repo.resolve.tier`）与
 * 共享壳 `src/tracker/kernel/log-emit.ts`，不引入新事件名，且严禁记录凭证、仓库地址或报错原文。
 */

import type { OpContext } from '../../../contract/contexts.js'
import { LIST_TRUNCATED_REASON } from '../../../contract/results.js'
import { guardEmit, ms } from '../../../kernel/log-emit.js'

/** 本房读路径可能上报降级的操作名集合。 */
export const READ_DEGRADED_OPS = Object.freeze([
  'matches',
  'preflight',
  'list',
  'get',
  'counts',
  'listPage',
  'labels',
  'subIssues',
  'permissions',
  'currentUser',
  'repoKey',
] as const)

/** 读路径降级原因短枚举。 */
export const READ_DEGRADED_REASONS = Object.freeze([
  'matches:fs-unavailable',
  'matches:git-config',
  'matches:tracker-doc',
  'matches:tea-logins',
  'matches:unknown',
  'preflight:tea',
  'preflight:auth',
  'preflight:repo-view',
  'preflight:api',
  'list:repo-ref',
  'list:transport',
  'list:json',
  'list:shape',
  LIST_TRUNCATED_REASON,
  'get:repo-ref',
  'get:transport',
  'get:json',
  'get:shape',
  'counts:repo-ref',
  'counts:transport',
  'counts:json',
  'counts:shape',
  'counts:stat',
  'listPage:repo-ref',
  'listPage:transport',
  'listPage:json',
  'listPage:shape',
  'listPage:total',
  'listPage:cursor',
  'labels:repo-ref',
  'labels:transport',
  'labels:json',
  'labels:shape',
  'labels:partial',
  'subIssues:repo-ref',
  'subIssues:transport',
  'subIssues:json',
  'subIssues:shape',
  'subIssues:notfound',
  'subIssues:page-fail',
  'subIssues:truncated',
  'permissions:repo-ref',
  'permissions:transport',
  'permissions:json',
  'permissions:empty',
  'permissions:no-fields',
  'currentUser:repo-ref',
  'currentUser:transport',
  'currentUser:json',
  'currentUser:shape',
  'repoKey:notfound',
  'repoKey:unknown',
] as const)

/** 探测三关：1=tea 可执行，2=登录有效，3=仓库可达。 */
export const PREFLIGHT_GATES = Object.freeze([1, 2, 3] as const)

export const PREFLIGHT_GATE_REASONS = Object.freeze({
  1: 'preflight:tea',
  2: 'preflight:auth',
  3: 'preflight:repo-view',
} as const)

export function isPreflightGate(gate: unknown): boolean {
  return PREFLIGHT_GATES.indexOf(gate as 1) >= 0
}

/** 上报一条读路径降级日志（`read.degraded`）。 */
export function emitReadDegraded(
  ctx: OpContext | null | undefined,
  op: string,
  reason: string,
  latencyMs: unknown,
): void {
  guardEmit(ctx, (c) => {
    c.logEvent('warn', 'read.degraded', {
      op: String(op || ''),
      reason: String(reason || ''),
      latencyMs: ms(latencyMs),
      opId: String(c.opId || ''),
    })
  })
}

/** 上报一条预检门禁通过日志（`preflight.gate`）。 */
export function emitPreflightGatePass(
  ctx: OpContext | null | undefined,
  gate: number,
  latencyMs: unknown,
): void {
  guardEmit(
    ctx,
    (c) => {
      c.logEvent('warn', 'preflight.gate', {
        gate,
        reason: 'ok',
        latencyMs: ms(latencyMs),
        opId: String(c.opId || ''),
      })
    },
    () => isPreflightGate(gate),
  )
}

/** 上报仓库坐标三层识别命中层号（`repo.resolve.tier`）。 */
export function emitRepoTier(
  ctx: OpContext | null | undefined,
  tier: number,
  ok: boolean,
  startedAt: number,
): void {
  guardEmit(ctx, (c) => {
    c.logEvent('info', 'repo.resolve.tier', {
      tier,
      ok: ok === true,
      latencyMs: ms(Date.now() - startedAt),
    })
  })
}

export default {
  emitReadDegraded,
  emitPreflightGatePass,
  emitRepoTier,
  READ_DEGRADED_OPS,
  READ_DEGRADED_REASONS,
  PREFLIGHT_GATES,
  PREFLIGHT_GATE_REASONS,
}
