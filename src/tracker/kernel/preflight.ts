/**
 * src/tracker/kernel/preflight.ts — preflight 环境门禁共享辅助 + 失败结果的统一构造
 *
 * 这里是「前置检查」的通用骨架：约定错误分类与统一错误形状，供各后端 preflight 复用。
 * 第一性原理（#124 定版）：错误分类必须把「环境问题（缺工具/缺文件）」与「资源不存在（404）」
 * 分开 —— 缺工具是环境问题（ENV），不是资源不存在（NOTFOUND），二者不可混。
 *
 * ⚠️ 判据不在这里（地图 #1042 落地票 #1111 收口）：失败归哪一档只有一处真源，
 * 就是 `src/tracker/kernel/error-rules.ts` 里那张有序规则表（决策见
 * `docs/adr/20261014-error-classification-single-source.md`）。本文件只做两件事：
 *   1）`classifyError`：把「已经是规范档位的失败」原样透传，其余交给规则表判；
 *   2）`fail`：统一构造失败结果 `{ok:false, error:{kind, message, raw}}`，原文必填。
 * 各后端的专有错误码名与句式写成自己的**前置扩展表**挂上去（例：`rooms/github/support/errors.ts`），
 * 不许在这里或自己家里再抄一份通用词表 —— 抄了就会漂移，实测漂移过一次。
 *
 * ⚠️ detect 已删（#124/#125 定版）：身份识别 = `matches`(boolean) + `select`(仲裁) +
 * `describe`(出 ref)，不再有 detect op；本文件只保留 preflight 门禁的共享分类与结果构造。
 * `kind:'conflict'` 由后端显式产生（If-Match 不匹配 / setBlockedBy 自环成环），经下方透传分支放行，不做 regex 派生。
 */

import { ERROR_KIND } from '../contract/vocabulary.js'
import type { ErrorKind } from '../contract/identity.js'
import type { TrackerError, TrackerErrorStage } from '../contract/results.js'
import {
  HINT_UNRECOGNIZED,
  HINT_UNSUPPORTED,
  emitPassthrough,
  factsFromError,
  judgeFacts,
  judgeFactsDetailed,
  maskSecrets,
  rawText,
} from './error-rules.js'
import type { ClassifyCtx, Judged } from './error-rules.js'

export {
  COMMON_RULES,
  HINT_UNRECOGNIZED,
  HINT_UNSUPPORTED,
  RULE_LAYERS,
  matchRule,
  rawText,
  maskSecrets,
  factsFromError,
  judgeFacts,
  judgeFactsDetailed,
} from './error-rules.js'
export type { ErrorFacts, ErrorRule, Judged, RuleLayer, ClassifyCtx } from './error-rules.js'

/** ERROR_KIND 的取值集合（注意：常量键是枚举名 ENV/AUTH/…，值才是 'env'/'auth'/…，必须按值判断）。 */
const KIND_VALUES = new Set(Object.values(ERROR_KIND))

/** 判档上下文：只在调用方给得出 `logEvent` / `isEnabled` 时才会留 `error.normalize` 轨迹。 */
export type PreflightCtx = ClassifyCtx

/** 错误值里已经写好的规范档位：顶层 `kind` 优先，其次包裹里的 `error.kind`；都没有就是 null。 */
function carriedKind(err: unknown): ErrorKind | null {
  const e = (err && typeof err === 'object') ? err as Record<string, unknown> : null
  if (!e) return null
  if (KIND_VALUES.has(e.kind as ErrorKind)) return e.kind as ErrorKind
  const inner = e.error
  if (inner && typeof inner === 'object' && KIND_VALUES.has((inner as Record<string, unknown>).kind as ErrorKind)) {
    return (inner as Record<string, unknown>).kind as ErrorKind
  }
  return null
}

/**
 * 把原始错误分类成 ERROR_KIND（八档）。
 *
 * 两条路：已经是规范的 TrackerError（顶层 `kind` 或 `error.kind`）就原样透传、不重复判
 * （覆盖 `conflict` / `unsupported` 这两档 —— 它们由后端显式产生，不是从文本猜出来的）；
 * 其余一律交给 `error-rules.ts` 的规则表，用事实对象判。
 *
 * @param err 任意错误值：Error / 进程结果 / OpResult / 字符串
 * @param ctx 有它才可能留一条 `error.normalize`（调试开关在外层判）
 */
export function classifyError(err: unknown, ctx?: PreflightCtx): ErrorKind {
  const carried = carriedKind(err)
  if (carried) {
    emitPassthrough(ctx, carried)
    return carried
  }
  return judgeFacts(factsFromError(err), [], ctx)
}

/**
 * 与 `classifyError` 同一趟判定，但把「这条档位是谁给的」也交出来。
 *
 * 需要它的场合只有一处：调用方要按票面实现决定第 11 条挑 message —— 走到兜底层
 * （规则表一条都没认出来）时必须改用 `HINT_UNRECOGNIZED`，不能拿本家的上下文话术
 * 假装判出来了；`unsupported` 那一档用 `HINT_UNSUPPORTED`。其余情况 `fallback` 为 false，
 * 用本家自己的话术即可。
 */
export function verdictOf(err: unknown, ctx?: PreflightCtx): Judged {
  const carried = carriedKind(err)
  if (carried) {
    emitPassthrough(ctx, carried)
    return { kind: carried, layer: 'passthrough', fallback: false }
  }
  return judgeFactsDetailed(factsFromError(err), [], ctx)
}

/**
 * 构造一次统一失败结果（**返回**，不 throw）。
 *
 * 三段式的第三段是**原文**，必填：分类是启发式的、可能猜错，原文让人自己判断
 * （决策见 ADR 第 2 节第 4、5 条）。确实没有原文时给空串，但参数不能省 ——
 * TypeScript 侧靠编译器把漏填的地方全找出来。
 *
 * 第三段可以直接给「出了错的那个东西」（Error / 进程结果 / OpResult / 一段文本），
 * 本函数会按统一口径取原文：多路合并（stderr、message、stdout 都要）→ 遮蔽凭据 → 头尾截断。
 *
 * @param kind 八档之一
 * @param message 给人看的一句话（允许直接展示；不要把原文塞进来）
 * @param raw 原文，或任何含原文的错误值
 * @param stage 失败发生在链路哪一段（可选；取值见 TRACKER_ERROR_STAGE）。不传就不写这一格，
 *   形状与 #1171 之前完全一样。只有房间确实知道「下一步该改什么/重试为什么安全」时才传，
 *   别为了填满字段硬猜：填错比不填更糟，调用方会照着错的下一步去动。
 */
export function fail(kind: ErrorKind, message: string, raw: unknown, stage?: TrackerErrorStage): { ok: false; error: TrackerError } {
  const error: TrackerError = { kind, message, raw: rawText(raw) }
  if (stage) error.stage = stage
  return { ok: false, error }
}

export const PREFLIGHT = Object.freeze({ version: 1 })

/** 预检短时并发合并与成功结果短缓存的默认有效期（60 秒）：实测连续 `deck_issue_patch` 等操作每笔耗时 20–28 秒，10 秒会在下一笔开始前失效并重复触发三关预检（浪费 6–12 秒）；60 秒既能覆盖连续操作，又不会长期捂住新登录或网络变化。 */
export const DEFAULT_PREFLIGHT_COALESCE_TTL_MS = 60_000
/** 内存缓存最大工作区桶数：超过时先剔过期条目，仍超再删最旧项，防止长期驻留进程缓慢涨内存。 */
const MAX_PREFLIGHT_CACHE_ENTRIES = 64

type PreflightLikeResult = { ok?: boolean } | null | undefined
type CoalesceEntry = { value: PreflightLikeResult; at: number }
type InFlightEntry = Promise<PreflightLikeResult>
type CoalesceBucket = {
  passCache: Map<string, CoalesceEntry>
  inFlight: Map<string, InFlightEntry>
}

const defaultBucket: CoalesceBucket = {
  passCache: new Map<string, CoalesceEntry>(),
  inFlight: new Map<string, InFlightEntry>(),
}
const scopedBuckets = new WeakMap<object, CoalesceBucket>()

function bucketFor(scope?: object | null): CoalesceBucket {
  if (!scope || typeof scope !== 'object') return defaultBucket
  let bucket = scopedBuckets.get(scope)
  if (!bucket) {
    bucket = {
      passCache: new Map<string, CoalesceEntry>(),
      inFlight: new Map<string, InFlightEntry>(),
    }
    scopedBuckets.set(scope, bucket)
  }
  return bucket
}

/** 预检合并选项：强制重查时跳过缓存与旧的在途任务；测试可注入假时钟与短 TTL；scope 用于按平台实例隔离缓存。 */
export interface PreflightCoalesceOpts {
  /** 为 true 时跳过短缓存并直接发起新一轮探测（成功后仍刷新短缓存，供后续普通探测复用）。 */
  force?: boolean
  /** 成功结果的短缓存有效期（毫秒），缺省 60 秒。传 0 或负数表示只做并发合并、不做跨次缓存。 */
  ttlMs?: number
  /** 时钟旁路（毫秒），缺省 Date.now；仅测试或需要统一时钟的调用方传入。 */
  now?: () => number
  /** 可选隔离作用域（如宿主单例 `opCtx.platform`）：同一宿主内的多次调用共享一桶，独立测试夹具天然隔离。 */
  scope?: object | null
  /** 分层标识（caller / room）：外层调用方与内层房间入口使用不同键前缀，杜绝同一 Promise 自我等待死锁。 */
  layer?: 'caller' | 'room'
}

/**
 * 计算同一后端 + 同一工作区目录（+ 可选仓库标识 `refId`）的预检合并键。
 *
 * Windows 非 UNC 盘符路径（例如 `D:\Code\Repo` 与 `d:/code/repo`）统一斜杠并折叠小写，
 * 避免同一个工作区因盘符大小写或斜杠方向不同算出两个桶、白跑两轮 `preflight`；
 * UNC 路径（`//server/share/...`）与 POSIX 路径保持原有大小写语义；
 * `refId` 不为空时一并拼入键中，防止同一目录切换不同远端仓库时串缓存。
 */
export function preflightCacheKey(backendId: unknown, cwd: unknown, refId?: unknown): string {
  const b = String(backendId || '').trim().toLowerCase()
  const ref = String(refId || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\.git$/i, '')
    .toLowerCase()
  let raw = String(cwd || '').trim().replace(/\\/g, '/')
  if (!raw) return b + '|' + (ref ? '|' + ref : '')
  const isUnc = raw.startsWith('//')
  if (isUnc) {
    raw = '//' + raw.slice(2).replace(/^\/+/, '').replace(/\/+/g, '/')
  } else {
    raw = raw.replace(/\/+/g, '/')
  }
  while (raw.length > 1 && raw.endsWith('/')) {
    if (raw === '//') break
    raw = raw.slice(0, -1)
  }
  if (!isUnc && /^[A-Za-z]:(?:\/|$)/.test(raw)) raw = raw.toLowerCase()
  return b + '|' + raw + (ref ? '|' + ref : '')
}

function storePreflightPass(bucket: CoalesceBucket, key: string, value: PreflightLikeResult, nowMs: number, ttlMs: number): void {
  if (ttlMs <= 0) return
  if (bucket.passCache.size >= MAX_PREFLIGHT_CACHE_ENTRIES && !bucket.passCache.has(key)) {
    for (const [k, entry] of bucket.passCache.entries()) {
      if (nowMs - entry.at >= ttlMs) bucket.passCache.delete(k)
    }
    if (bucket.passCache.size >= MAX_PREFLIGHT_CACHE_ENTRIES) {
      const oldest = bucket.passCache.keys().next().value
      if (oldest !== undefined) bucket.passCache.delete(oldest)
    }
  }
  // 先删再写，保持 Map 迭代序接近最近写入顺序。
  bucket.passCache.delete(key)
  bucket.passCache.set(key, { value, at: nowMs })
}

/**
 * 合并同一工作区 + 同一后端（+ 同一 `refId`）的短时并发与连续 `preflight` 探测（single-flight + 短 TTL 成功缓存）。
 *
 * 约定与反例：
 *   1. 只缓存 `ok === true` 的通过结果；失败结果与抛错永不入缓存，确保瞬时网络抖动或刚装好 CLI 后立刻可重探。
 *   2. `force: true` 会绕过缓存且不搭上旧的非强制在途请求；但它完成后若通过，仍会更新短缓存。
 *   3. 不同后端、不同工作区或不同 `refId` 的键完全隔离，不串味。
 */
export function runPreflightCoalesced<T extends PreflightLikeResult>(
  key: string,
  fn: () => Promise<T>,
  opts?: PreflightCoalesceOpts,
): Promise<T> {
  const o = opts || {}
  const force = o.force === true
  const nowFn = typeof o.now === 'function' ? o.now : Date.now
  const ttlMs = typeof o.ttlMs === 'number' && Number.isFinite(o.ttlMs) ? o.ttlMs : DEFAULT_PREFLIGHT_COALESCE_TTL_MS
  const rawKey = String(key || '')
  if (!rawKey) return Promise.resolve().then(fn)
  const cacheKey = o.layer ? o.layer + ':' + rawKey : rawKey
  const bucket = bucketFor(o.scope)

  if (!force) {
    if (ttlMs > 0) {
      const hit = bucket.passCache.get(cacheKey)
      if (hit) {
        if (nowFn() - hit.at < ttlMs) return Promise.resolve(hit.value as T)
        bucket.passCache.delete(cacheKey)
      }
    }
    const existing = bucket.inFlight.get(cacheKey)
    if (existing) return existing as Promise<T>
  }

  const pending: Promise<T> = Promise.resolve()
    .then(fn)
    .then((result) => {
      if (result && result.ok === true) storePreflightPass(bucket, cacheKey, result, nowFn(), ttlMs)
      return result
    })
  if (!force) {
    bucket.inFlight.set(cacheKey, pending)
    const cleanup = () => {
      if (bucket.inFlight.get(cacheKey) === pending) bucket.inFlight.delete(cacheKey)
    }
    // 用 then(cleanup, cleanup) 而非 finally()，避免派生 Promise 在 fn 抛错时触发未处理的 rejection。
    pending.then(cleanup, cleanup)
  }
  return pending
}

/** 清理预检短缓存与在途占位（不传 key 时清空全部）；供显式刷新或测试隔离使用。 */
export function clearPreflightCoalesceCache(key?: string, scope?: object | null): void {
  const bucket = bucketFor(scope)
  if (key === undefined) {
    bucket.passCache.clear()
    bucket.inFlight.clear()
    return
  }
  const cacheKey = String(key || '')
  for (const k of [cacheKey, 'caller:' + cacheKey, 'room:' + cacheKey]) {
    bucket.passCache.delete(k)
    bucket.inFlight.delete(k)
  }
}

/** 只读观测当前预检合并表的槽位数，供测试与排障核对是否命中复用。 */
export function getPreflightCoalesceStats(scope?: object | null): { inFlight: number; cached: number } {
  const bucket = bucketFor(scope)
  return { inFlight: bucket.inFlight.size, cached: bucket.passCache.size }
}
