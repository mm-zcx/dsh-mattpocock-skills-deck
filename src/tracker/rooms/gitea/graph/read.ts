/**
 * src/tracker/rooms/gitea/graph/read.ts —— Gitea 房间关系图谱的读路径：读取一张议题的阻塞依赖。
 *
 * 严格遵循 T1 请求边界与 T4 解耦约定：
 *   - 全部远端请求一律经 `../requests.js`（`requestIssueDependencies`、`requestIssue`），
 *     严禁 import `../issues/*` 或手拼 REST URL；
 *   - `getDependencies` 优先探测原生 `/dependencies` 端点，严格区分三态：
 *     1. `native`：端点返回非空依赖数组 → 直接采信并提取已知标题/状态；
 *     2. `nativeEmpty`：端点明确返回 `[]` → 原生能力可用且当前无阻塞，直接返回空集；
 *     3. `probeFailed`：端点不可用（如仓库关闭依赖功能返回 403/404/501 等）→
 *        通过 `requestIssue` 读取正文并走 `parseBlockedByFallback` 回退解析；
 *   - 对端状态缺失时按需查对端议题落实 `state`，查不到时保守记为 `open`（宁可少放行，不错放行）。
 */

import { ERROR_KIND, ISSUE_TYPE, STATE } from '../../../contract/vocabulary.js'
import type { BackendContext, OpContext } from '../../../contract/contexts.js'
import type { IssueRef, RepositoryRef } from '../../../contract/entities.js'
import type { ErrorKind, IssueType, State } from '../../../contract/identity.js'
import type { DepsOpts } from '../../../contract/inputs.js'
import { TRACKER_ERROR_STAGE, type DependenciesResult, type OpResult } from '../../../contract/results.js'
import { fail } from '../../../kernel/preflight.js'
import type { TeaRunResult } from '../client.js'
import { failGitea } from '../errors.js'
import { parseBlockedByFallback } from '../model/description-markers.js'
import { normalizeIssue } from '../model/normalize.js'
import { repoOwnerAndName, repoRefId } from '../model/repo-identity.js'
import { requestIssue, requestIssueDependencies } from '../requests.js'
import { OUTBOUND_READ_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'

/** 仓库引用只读 `refId` / `name`，避免把无关字段卷入图谱操作。 */
export type RepoLike = Partial<RepositoryRef> | null | undefined

/** 允许传入半份上下文或 `BackendContext`；缺执行器时由 `teaClient` 按退出码 127 如实返回。 */
export type CtxLike = Partial<OpContext> & Partial<BackendContext>

/** 远端 JSON 对象的宽松字典视图。 */
export type RawBag = Record<string, unknown>

/** 原生依赖探测的三态结果：绝不把「明确返回空数组 `[]`」与「端点报错不可用」混为一谈。 */
export type NativeDepsProbe =
  | { kind: 'native'; native: RawBag[] }
  | { kind: 'nativeEmpty'; native: [] }
  | { kind: 'probeFailed'; native: null; res: TeaRunResult | null }

/** 从原生依赖条目中提取到的对端已知信息（标题与状态）。 */
export interface BlockerKnown {
  title?: string
  state?: State
  type?: IssueType
}

/** 从未知异常中提取可读错误文案。 */
export function errMsg(err: unknown): string {
  if (err !== null && typeof err === 'object' && 'message' in (err as Record<string, unknown>)) {
    const m = (err as Record<string, unknown>)['message']
    if (typeof m === 'string' && m) return m
  }
  return String(err)
}

/** 将 JSON 文本解析为普通对象（排除数组与 null）；解析失败返回 `null`。 */
export function parseJsonObject(text: unknown): RawBag | null {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (!trimmed) return null
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as RawBag
    }
    return null
  } catch {
    return null
  }
}

/** 从 Gitea 原始议题或依赖条目中读取阻塞方编号（优先 `number` → `index` → `key`）。 */
export function blockerKeyOf(item: RawBag | null | undefined): string {
  if (!item) return ''
  if (item['number'] != null && String(item['number']).trim() !== '') {
    return String(item['number']).trim()
  }
  if (item['index'] != null && String(item['index']).trim() !== '') {
    return String(item['index']).trim()
  }
  if (item['key'] != null && String(item['key']).trim() !== '') {
    return String(item['key']).trim()
  }
  return ''
}

/** 提取原始议题上的最后更新时间字符串（同时兼容 `updated_at` 与 `updatedAt`）。 */
export function rawUpdatedAt(raw: unknown): string {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return ''
  const bag = raw as RawBag
  if (typeof bag['updated_at'] === 'string') return bag['updated_at']
  if (typeof bag['updatedAt'] === 'string') return bag['updatedAt']
  return ''
}

/** 提取原始议题正文（Gitea 主字段 `body`，兼容别名 `description`）。 */
export function rawBodyOf(raw: unknown): string {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return ''
  const bag = raw as RawBag
  if (typeof bag['body'] === 'string') return bag['body']
  if (typeof bag['description'] === 'string') return bag['description']
  return ''
}

/**
 * 通过 `requests.ts` 的 `requestIssue` 读取单张议题原始 JSON（供 `graph/*` 共享，不耦合 `../issues/*`）。
 * 成功返回 `{ ok: true, data }`；失败返回统一 `OpResult` 失败信封（由 `failGitea` 或 `PARSE` 构造）。
 */
export async function fetchRawIssue(
  ctx: CtxLike | null | undefined,
  refId: string,
  key: string,
): Promise<{ ok: true; data: RawBag } | { ok: false; errorResult: OpResult<never> }> {
  try {
    const res = await requestIssue(ctx || {}, refId, key, OUTBOUND_READ_TIMEOUT_MS)
    if (res.code !== 0) {
      return {
        ok: false,
        errorResult: failGitea(res, res.stderr || res.stdout || `读取议题 #${key} 失败`, res, ctx || undefined),
      }
    }
    const bag = parseJsonObject(res.stdout)
    if (!bag) {
      return {
        ok: false,
        errorResult: fail(ERROR_KIND.PARSE as ErrorKind, `议题 #${key} 回包不是有效的 JSON 对象`, res.stdout),
      }
    }
    return { ok: true, data: bag }
  } catch (err: unknown) {
    return {
      ok: false,
      errorResult: failGitea(err, errMsg(err), err, ctx || undefined),
    }
  }
}

/**
 * 探测 Gitea 原生依赖端点 `GET /repos/{owner}/{repo}/issues/{index}/dependencies`。
 *
 * 严格区分三种结果：
 *   - `native`：接口返回非空数组；
 *   - `nativeEmpty`：接口返回 `[]`（说明仓库启用了依赖功能且当前无阻塞）；
 *   - `probeFailed`：接口返回非零退出码（如 403/404/501 禁用依赖功能）或回包不是 JSON 数组。
 */
export async function tryNativeBlockedBy(
  ctx: CtxLike | null | undefined,
  refId: string,
  key: string,
): Promise<NativeDepsProbe> {
  try {
    const res = await requestIssueDependencies(ctx || {}, refId, key, '', OUTBOUND_READ_TIMEOUT_MS)
    if (res.code !== 0) {
      return { kind: 'probeFailed', native: null, res }
    }
    const parsed: unknown = JSON.parse(res.stdout) as unknown
    if (Array.isArray(parsed)) {
      const items = parsed.filter(
        (it): it is RawBag => it !== null && typeof it === 'object' && !Array.isArray(it),
      )
      if (items.length > 0) {
        return { kind: 'native', native: items }
      }
      if (parsed.length === 0) {
        return { kind: 'nativeEmpty', native: [] }
      }
    }
    return { kind: 'probeFailed', native: null, res }
  } catch {
    return { kind: 'probeFailed', native: null, res: null }
  }
}

/** 从原生依赖条目的数组中收集每个阻塞方的已知标题、状态与类型，避免不必要的二次查票。 */
export function knownMapFromNativeRows(rows: readonly RawBag[]): {
  keys: string[]
  known: Map<string, BlockerKnown>
} {
  const keys: string[] = []
  const seen = new Set<string>()
  const known = new Map<string, BlockerKnown>()
  for (const row of rows) {
    const kk = blockerKeyOf(row)
    if (!kk || seen.has(kk)) continue
    seen.add(kk)
    keys.push(kk)
    const title = typeof row['title'] === 'string' && row['title'] ? row['title'] : `#${kk}`
    const stRaw = typeof row['state'] === 'string' ? row['state'].trim().toLowerCase() : ''
    const state: State | undefined =
      stRaw === 'closed' || stRaw === 'close'
        ? (STATE.CLOSED as State)
        : stRaw === 'open' || stRaw === 'opened'
          ? (STATE.OPEN as State)
          : undefined
    const normalized = normalizeIssue(row)
    known.set(kk, state ? { title, state, type: normalized.type } : { title, type: normalized.type })
  }
  return { keys, known }
}

/**
 * 逐张落实阻塞方议题的标题与状态：
 *   - 若原生响应里已明确给出 `state`，直接采用；
 *   - 否则经 `requestIssue` 查询对端议题；若对端不存在、无权限或网络失败，保守记为 `open`，
 *     确保未知阻断不会误放行下游任务。
 */
export async function resolveBlockerStates(
  ctx: CtxLike | null | undefined,
  refId: string,
  keys: readonly string[],
  known: Map<string, BlockerKnown>,
): Promise<IssueRef[]> {
  const out: IssueRef[] = []
  const seen = new Set<string>()
  for (const rawKey of keys) {
    const k = String(rawKey).trim()
    if (!k || seen.has(k)) continue
    seen.add(k)

    const hit = known.get(k)
    if (hit && hit.state) {
      out.push({
        key: k,
        title: hit.title || `#${k}`,
        state: hit.state,
        type: hit.type || (ISSUE_TYPE.ISSUE as IssueType),
      })
      continue
    }

    const fetched = await fetchRawIssue(ctx, refId, k)
    if (fetched.ok) {
      const normalized = normalizeIssue(fetched.data)
      out.push({
        key: k,
        title: normalized.title || (hit && hit.title) || `#${k}`,
        state: normalized.state,
        type: normalized.type,
      })
    } else {
      // 查询对端失败时保守记为 open，避免因临时故障或已删除票导致阻塞关系被误判为已解除。
      out.push({
        key: k,
        title: (hit && hit.title) || `#${k}`,
        state: STATE.OPEN as State,
        type: (hit && hit.type) || (ISSUE_TYPE.ISSUE as IssueType),
      })
    }
  }
  return out
}

/**
 * 读取指定议题的依赖关系（契约操作 `getDependencies`）。
 *
 * 读取顺序：
 *   1. 优先调用原生 `requestIssueDependencies`；
 *   2. 若返回 `native`，直接使用原生列表并按需补全状态；
 *   3. 若返回 `nativeEmpty`，说明原生端点启用且为空，直接返回 `blockedBy: []`；
 *   4. 若返回 `probeFailed`（例如仓库关闭了依赖功能），则调用 `requestIssue` 读取正文并走
 *      `parseBlockedByFallback` 回退解析，再逐张落实对端状态。
 */
export async function getDependencies(
  repo: RepoLike,
  key: string,
  opts: DepsOpts | null | undefined,
  ctx: CtxLike | null | undefined,
): Promise<DependenciesResult> {
  void opts
  const id = repoRefId(repo)
  if (!repoOwnerAndName(id)) {
    return fail(ERROR_KIND.NOTFOUND as ErrorKind, 'getDependencies: repo.refId 缺失或不像是「owner/repo」', '')
  }
  const k = String(key ?? '').trim()
  if (!k) {
    return fail(ERROR_KIND.PARSE as ErrorKind, 'getDependencies: key required', String(key ?? ''), TRACKER_ERROR_STAGE.INPUT_REFUSED)
  }

  try {
    const probe = await tryNativeBlockedBy(ctx, id, k)
    if (probe.kind === 'native') {
      const { keys, known } = knownMapFromNativeRows(probe.native)
      const blockedBy = await resolveBlockerStates(ctx, id, keys, known)
      return { ok: true, data: { blockedBy, blocking: [] } }
    }
    if (probe.kind === 'nativeEmpty') {
      return { ok: true, data: { blockedBy: [], blocking: [] } }
    }

    // 原生依赖端点不可用：回退读取议题正文并解析阻塞标记（机器表优先、可见行兜底）。
    const rawRes = await fetchRawIssue(ctx, id, k)
    if (!rawRes.ok) {
      return rawRes.errorResult
    }
    const parsedKeys = parseBlockedByFallback(rawBodyOf(rawRes.data))
    const blockedKeys = parsedKeys !== null ? parsedKeys : []
    const blockedBy = await resolveBlockerStates(ctx, id, blockedKeys, new Map())
    return { ok: true, data: { blockedBy, blocking: [] } }
  } catch (err: unknown) {
    return failGitea(err, errMsg(err), err, ctx || undefined)
  }
}

export default { getDependencies }
