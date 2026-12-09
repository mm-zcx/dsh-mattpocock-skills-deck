/**
 * src/tracker/rooms/gitea/graph/cycle.ts —— Gitea 房间阻塞关系图的邻接快照构图与传递环检测。
 *
 * 从 `./write.ts` 拆出以保持单文件粒度清晰：
 *   - `buildBlockMap`：尽最大努力拉取议题列表与各节点原生 `/dependencies`（不可用时补拉单票正文），
 *     拼出写前环检所需的有向阻塞邻接表；
 *   - `hasCycle`：基于 DFS 检测把 `startKey -> newBlockers` 写入后是否产生有向环。
 */

import { parseBlockedByFallback } from '../model/description-markers.js'
import { isPullRequestItem } from '../model/normalize.js'
import { requestIssuesList } from '../requests.js'
import {
  blockerKeyOf,
  fetchRawIssue,
  rawBodyOf,
  tryNativeBlockedBy,
  type CtxLike,
  type RawBag,
} from './read.js'
import { OUTBOUND_READ_TIMEOUT_MS } from '../../../../shared/time-config/src/values.js'

/**
 * 基于 DFS 对有向阻塞图进行传递环检测：
 * 若把 `startKey -> newBlockers` 写入后全图出现任何有向环，则返回 `true`。
 */
export function hasCycle(allBlockedByMap: Map<string, string[]>, startKey: string, newBlockers: string[]): boolean {
  const graph = new Map<string, string[]>()
  for (const [k, v] of allBlockedByMap) {
    graph.set(k, [...v])
  }
  graph.set(startKey, [...newBlockers])

  const visited = new Set<string>()
  const stack = new Set<string>()
  function dfs(node: string): boolean {
    if (stack.has(node)) return true
    if (visited.has(node)) return false
    visited.add(node)
    stack.add(node)
    const neighbors = graph.get(node) || []
    for (const next of neighbors) {
      if (dfs(next)) return true
    }
    stack.delete(node)
    return false
  }

  for (const node of graph.keys()) {
    if (dfs(node)) return true
  }
  return false
}

/**
 * 构造用于写前环检的阻塞邻接表：
 *   1. 先尽最大努力拉一页仓库议题列表，收集正文标记与内嵌依赖字段；
 *   2. 再从目标阻塞集 `wanted` 出发沿边展开，逐节点探测原生 `/dependencies`；
 *      若列表里没有该节点且原生探测失败，则补拉单票正文解析 `parseBlockedByFallback`，
 *      保证无论仓库启用原生依赖还是仅走正文标记，传递环都能被可靠拦截。
 */
export async function buildBlockMap(
  ctx: CtxLike | undefined,
  refId: string,
  wanted: string[],
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>()
  const seenInList = new Set<string>()

  try {
    const listRes = await requestIssuesList(
      ctx || {},
      refId,
      'type=issues&state=all&limit=100&page=1',
      { timeout: OUTBOUND_READ_TIMEOUT_MS },
    )
    if (listRes.code === 0) {
      let arr: unknown = []
      try {
        arr = JSON.parse(listRes.stdout) as unknown
      } catch {
        arr = []
      }
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue
          if (isPullRequestItem(item)) continue
          const bag = item as RawBag
          const kk = blockerKeyOf(bag)
          if (!kk) continue
          seenInList.add(kk)

          const edges: string[] = []
          const fallback = parseBlockedByFallback(rawBodyOf(bag))
          if (fallback) edges.push(...fallback)
          if (Array.isArray(bag['dependencies'])) {
            for (const dep of bag['dependencies'] as unknown[]) {
              if (!dep || typeof dep !== 'object' || Array.isArray(dep)) continue
              const dk = blockerKeyOf(dep as RawBag)
              if (dk) edges.push(dk)
            }
          }
          if (edges.length > 0) {
            map.set(kk, [...new Set(edges)])
          }
        }
      }
    }
  } catch {
    // 列表快照拉取失败不直接阻断写操作，后续按节点逐一展开补齐。
  }

  const visited = new Set<string>()
  const stack = [...wanted]
  while (stack.length > 0) {
    const cur = stack.pop() as string
    if (visited.has(cur)) continue
    visited.add(cur)

    const base = map.get(cur) || []
    let extra: string[] = []
    try {
      const probe = await tryNativeBlockedBy(ctx, refId, cur)
      if (probe.kind === 'native') {
        extra = probe.native.map(blockerKeyOf).filter(Boolean)
      } else if (probe.kind === 'probeFailed' && !seenInList.has(cur)) {
        // 列表快照未包含该节点且原生端点不可用时，补读单票正文以确保正文回退环也能被检出。
        const rawCur = await fetchRawIssue(ctx, refId, cur)
        if (rawCur.ok) {
          const parsed = parseBlockedByFallback(rawBodyOf(rawCur.data))
          if (parsed) extra = parsed
        }
      }
    } catch {
      // 单节点不可达时按叶子节点处理，避免把读异常误当成成环。
    }

    const merged = [...new Set([...base, ...extra])]
    map.set(cur, merged)
    for (const next of merged) {
      if (!visited.has(next)) stack.push(next)
    }
  }

  return map
}
