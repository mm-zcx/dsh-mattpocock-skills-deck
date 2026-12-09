/**
 * src/tracker/rooms/gitea/errors.ts —— `tea` CLI 与 Gitea API 错误归档出口。
 *
 * 通用错误判据统一住在 `src/tracker/kernel/error-rules.ts`（单源真源），
 * 本文件只补充 `tea` 专属的未登录/缺登录配置短语，并封装 `classifyGiteaError`、
 * `hintFor`、`failGitea` 供房内全部读写站点统一调用。
 */

import { ERROR_KIND } from '../../contract/vocabulary.js'
import type { ErrorKind } from '../../contract/identity.js'
import type { TrackerError } from '../../contract/results.js'
import { HINT_UNRECOGNIZED, HINT_UNSUPPORTED, fail } from '../../kernel/preflight.js'
import type { ClassifyCtx } from '../../kernel/preflight.js'
import { emitPassthrough, factsFromError, judgeFactsDetailed } from '../../kernel/error-rules.js'
import type { ErrorRule } from '../../kernel/error-rules.js'

const KIND_VALUES: ReadonlySet<string> = new Set(Object.values(ERROR_KIND))

/** 判档结果：契约八档之一 + 是否属于兜底猜测。 */
export interface GiteaVerdict {
  kind: ErrorKind
  fallback: boolean
}

/**
 * `tea` CLI 专属前置规则（只放通用表认不出的短语，且每条自带最小验证样本）。
 *
 * 注意：不重复登记通用表已覆盖的 `command not found`、`401`/`403`/`404`、`ENOTFOUND` 等。
 */
export const GITEA_ERROR_RULES: readonly ErrorRule[] = [
  {
    kind: ERROR_KIND.AUTH as ErrorKind,
    layer: 'phrase',
    pattern: /no gitea login|no login(?:s)? configured|login\s+['"]?[^'"\s]+['"]?\s+not found/i,
    example: { text: 'Error: no gitea login configured, please run `tea login add`' },
    note: 'tea 在本机没有任何登录配置或指定 --login 名称不存在时的提示语；通用表不含该句式，归 AUTH 引导执行 tea login add',
  },
  {
    kind: ERROR_KIND.AUTH as ErrorKind,
    layer: 'phrase',
    pattern: /token\s+is\s+required|invalid\s+access\s+token/i,
    example: { text: 'Gitea API error: token is required for this endpoint' },
    note: 'Gitea REST 返回缺令牌或令牌失效原文时直接归 AUTH，避免误落网络兜底',
  },
]

function carriedKind(err: unknown): ErrorKind | null {
  if (!err || typeof err !== 'object') return null
  const bag = err as Record<string, unknown>
  const top = bag['kind']
  if (typeof top === 'string' && KIND_VALUES.has(top)) return top as ErrorKind
  const inner = bag['error']
  if (inner !== null && typeof inner === 'object') {
    const innerKind = (inner as Record<string, unknown>)['kind']
    if (typeof innerKind === 'string' && KIND_VALUES.has(innerKind)) return innerKind as ErrorKind
  }
  return null
}

/**
 * 将 `tea` 进程结果、Error 或错误文本归档到契约八档之一。
 * 已带合法 `kind` 的错误直接透传，其余依次匹配 `GITEA_ERROR_RULES` 与通用规则表。
 */
export function classifyGiteaError(err: unknown, ctx?: ClassifyCtx): GiteaVerdict {
  const carried = carriedKind(err)
  if (carried) {
    emitPassthrough(ctx, carried)
    return { kind: carried, fallback: false }
  }
  const judged = judgeFactsDetailed(factsFromError(err), GITEA_ERROR_RULES, ctx)
  return { kind: judged.kind, fallback: judged.fallback }
}

/** 兜底与不支持两档统一换用全仓实话提示，其余保留调用方给出的上下文文案。 */
export function hintFor(verdict: GiteaVerdict | null | undefined, nativeMessage: string): string {
  if (verdict && verdict.fallback) return HINT_UNRECOGNIZED
  if (verdict && verdict.kind === (ERROR_KIND.UNSUPPORTED as ErrorKind)) return HINT_UNSUPPORTED
  return nativeMessage
}

/** 构造统一 Gitea 失败信封：判档 + 选提示语 + 保留原始错误对象。 */
export function failGitea(
  err: unknown,
  nativeMessage: string,
  raw?: unknown,
  ctx?: ClassifyCtx,
): { ok: false; error: TrackerError } {
  const verdict = classifyGiteaError(err, ctx)
  return fail(verdict.kind, hintFor(verdict, nativeMessage), arguments.length > 2 ? raw : err)
}

export default classifyGiteaError
