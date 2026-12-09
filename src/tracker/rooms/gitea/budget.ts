/**
 * src/tracker/rooms/gitea/budget.ts —— Gitea 房间的请求额度探测（`requests-only` 口径）。
 *
 * 自建 Gitea 实例默认不启用 HTTP 限流响应头，部分反代或托管实例会返回 `X-RateLimit-Limit` /
 * `X-RateLimit-Remaining` 或 `RateLimit-Limit` / `RateLimit-Remaining`。
 *
 * 诚实读数原则：
 *   - `code === 127`（未装 `tea`）→ `{ known: false, reason: 'not-measured' }`；
 *   - 命令失败或响应头不含限额数字 → `{ known: false, reason: 'unavailable' }`（绝不伪造 0）；
 *   - 响应头同时包含上限与剩余数字 → `{ known: true, kind: 'requests-only', requests: { limit, remaining } }`。
 */

import type { BudgetReading } from '../../contract/budget-model.js'
import type { OpContext } from '../../contract/contexts.js'
import type { OpResult } from '../../contract/results.js'
import { requestVersion } from './requests.js'
import { OUTBOUND_PROBE_TIMEOUT_MS } from '../../../shared/time-config/src/values.js'

/** 解析出的一条 Gitea 请求限额读数。 */
export interface GiteaRateLimit {
  limit: number
  remaining: number
}

function numOf(value: string | undefined): number | null {
  if (value === undefined) return null
  const n = Number(value.trim())
  return Number.isFinite(n) && n >= 0 ? n : null
}

function readHeader(text: string, names: readonly string[]): number | null {
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf(':')
    if (at <= 0) continue
    const key = line.slice(0, at).trim().toLowerCase()
    if (!names.includes(key)) continue
    return numOf(line.slice(at + 1))
  }
  return null
}

/**
 * 从 `tea api version -i` 的 `stderr`（响应头）与 `stdout` 中提取限额数字。
 * 任一字段缺失或非法均返回 `null`。
 */
export function parseGiteaRateLimit(stdout: unknown, stderr?: unknown): GiteaRateLimit | null {
  const err = String(stderr === null || stderr === undefined ? '' : stderr)
  const body = String(stdout === null || stdout === undefined ? '' : stdout)
  const limitNames = ['x-ratelimit-limit', 'ratelimit-limit'] as const
  const remainingNames = ['x-ratelimit-remaining', 'ratelimit-remaining'] as const

  let limit = readHeader(err, limitNames)
  let remaining = readHeader(err, remainingNames)
  if (limit === null) limit = readHeader(body, limitNames)
  if (remaining === null) remaining = readHeader(body, remainingNames)
  if (limit === null || remaining === null) return null
  return { limit, remaining }
}

/**
 * 读取一次 Gitea 请求额度；始终返回成功信封，永远不抛异常。
 */
export async function readGiteaBudget(ctx: OpContext): Promise<OpResult<BudgetReading>> {
  try {
    const r = await requestVersion(ctx, { includeHeaders: true, timeout: OUTBOUND_PROBE_TIMEOUT_MS })
    if (r.code === 127) {
      return { ok: true, data: { known: false, reason: 'not-measured' } }
    }
    if (r.code !== 0) {
      return { ok: true, data: { known: false, reason: 'unavailable' } }
    }
    const measured = parseGiteaRateLimit(r.stdout, r.stderr)
    if (!measured) {
      return { ok: true, data: { known: false, reason: 'unavailable' } }
    }
    return { ok: true, data: { known: true, kind: 'requests-only', requests: measured } }
  } catch {
    return { ok: true, data: { known: false, reason: 'unavailable' } }
  }
}

export default readGiteaBudget
