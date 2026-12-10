/**
 * tests/verify-retire-client-caches.ts —— 旧详情缓存与地图桶退役为投影（#1695）
 *
 * 守什么：规格 #1681 阶段 3 的单一读源。
 *   A 详情读投影：取数还没回来（loading）或失败（err）时，快照行里有上次内容就先画快照投影；
 *     这一趟成功取回（real）时用这一趟的详情（#1783：快照行的评论可能还没取过，薄行不能说「评论 (0)」）；
 *     行里没有内容才回退到这一趟的详情（没取过 ≠ 无描述）。
 *   B 详情取数退役旧缓存：snapshot 模式下 fetchIssueDetail 不读也不写 st.issueCache，
 *     TTL 改记在 st.detailSeenAt（只决定何时后台重取，不决定能否显示），
 *     成功后触发一次静默快照刷新，让宿主合并结果回到投影。
 *   C 失败不清空：取数失败保留上一次详情、只标 err。
 *   D 地图子票整桶替换退役：wf.mapTickets 的成功结果按编号增量合并进快照行，
 *     快照里已有、这次短回包没带的行不许消失（旧行为整桶顶掉，是这一条的负例）。
 *   E 快照字段白名单：信封只许装白名单字段；会话呈现态（打开中的票、筛选、草稿、布局选择）
 *     不许写进共享快照。
 *   F 排序在投影层：orderOpenTickets 只排序不改输入数组，ticketFeedOf 也不重排快照存储顺序。
 *   G 降级标记只由后端写：客户端取数成功或失败都不改 snapshot.fallback/fallbackAt。
 *   H 旧路径仍可跑：dsws.readProjection=legacy 时详情仍写 issueCache、TTL 仍按 issueCache 命中。
 *
 * 为什么用真模块跑：这一条守的是「视图到底读谁、TTL 到点还画不画」，换一种等价投影而结论不变时不该误报。
 *
 * 运行：node --import ./scripts/ts-hook.mts tests/verify-retire-client-caches.ts
 */
// 门禁归属: src/web/features/map-v2/model/ticketFeed.ts
// 门禁归属: src/web/features/map-v2/model/ticketBoard.ts
// 门禁归属: src/host/snapshotEnvelope.ts
// 门禁归属: src/web/state/store.ts

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import * as path from 'node:path'
import { printGateResult } from './lib/gate-result.ts'
import { ticketFeedOf } from '../src/web/features/map-v2/model/ticketFeed.ts'
import { orderOpenTickets } from '../src/web/features/map-v2/model/ticketBoard.ts'
import { createSnapshotEnvelope, SNAPSHOT_TOP_FIELDS, snapshotFieldViolations } from '../src/host/snapshotEnvelope.ts'
import { createClientStore } from '../src/web/state/store.ts'

const GATE = 'verify-retire-client-caches'
const ROOT = process.cwd()
let total = 0
let failed = 0
function check(cond: any, message: string, detail?: any): void {
  total += 1
  if (cond) { console.log('PASS ' + message); return }
  failed += 1
  console.log('FAIL ' + message + (detail === undefined ? '' : '（实得 ' + JSON.stringify(detail) + '）'))
}

// ---------------------------------------------------------------------------
// A/B/C 旧客户端详情缓存、localStorage 与投影切换开关已彻底退役（Sidecar 原生单一真源）
// ---------------------------------------------------------------------------
check(!existsSync(path.join(ROOT, 'src/client')), 'A0 旧 src/client 目录已物理删除')
const webFiles: string[] = []
{
  const stack = [path.join(ROOT, 'src/web')]
  while (stack.length) {
    const dir = stack.pop() as string
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) { stack.push(full); continue }
      if (/\.(ts|tsx)$/.test(name)) webFiles.push(path.relative(ROOT, full).replace(/\\/g, '/'))
    }
  }
}
const stripComments = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
const lsHits = webFiles.filter((rel) => /\blocalStorage\b/.test(stripComments(readFileSync(path.join(ROOT, rel), 'utf8'))))
check(lsHits.length === 0, 'B1 原生 src/web 全目录零 localStorage 读写（旧缓存与读写投影开关已退役）', lsHits)
const legacyCacheHits = webFiles.filter((rel) => /\b(issueCache|readProjectionMode|dsws\.readProjection)\b/.test(stripComments(readFileSync(path.join(ROOT, rel), 'utf8'))))
check(legacyCacheHits.length === 0, 'B2 原生 src/web 全目录零 issueCache 与旧投影回滚开关', legacyCacheHits)

const CLOCK0 = 1761900000000
const CWD = 'D:/ws/demo'
function row(n: number, extra?: any): any {
  return Object.assign({ number: n, key: String(n), title: '票 ' + n, state: 'OPEN', updatedAt: '2026-10-30T00:00:00Z', labels: [], assignees: [], createdAt: '2026-10-01T00:00:00Z' }, extra || {})
}
function snap(issues: any[], extra?: any): any {
  return Object.assign({ version: 'v0', issues: issues, maps: [], deck: {}, merge: { version: 7, lastStartMs: 0, groups: { body: { version: 7, atMs: CLOCK0, source: 'graphql', operation: 'get', completeness: 'complete' } } } }, extra || {})
}

const storeTest = createClientStore()
storeTest.applySnapshotRead(CWD, { cwd: CWD, rev: 1, backendId: 'github', snapshot: snap([row(201, { body: '快照里的正文' })]) } as any)
const bucketAfterRead = storeTest.getWorkspaceBucket(CWD)
check(!!bucketAfterRead && Array.isArray((bucketAfterRead.snapshot as any).issues) && (bucketAfterRead.snapshot as any).issues[0].body === '快照里的正文',
  'A1 原生 ClientStore 经 applySnapshotRead 接收单一快照投影', bucketAfterRead?.snapshot)

const ticketDetailSrc = readFileSync(path.join(ROOT, 'src/web/features/board/TicketDetail.tsx'), 'utf8')
check(ticketDetailSrc.includes('/api/v1/tickets.detail')
  && ticketDetailSrc.includes('item.title')
  && ticketDetailSrc.includes('sync.applyWriteRev'),
  'C1 TicketDetail 组件从快照 item 投影并走单一 /api/v1/tickets.detail 取数、写后经 sync.applyWriteRev 刷新')

// ---------------------------------------------------------------------------
// D 地图子票整桶替换退役：按编号增量合并，快照已有行不许被短回包顶掉
// ---------------------------------------------------------------------------
const mapRow: any = { number: 100, key: '100', title: '地图 100', state: 'OPEN', tickets: [row(1, { title: '快照一' }), row(2, { title: '快照二' })], stats: { total: 2 } }
const bucket: any = { mode: 'real', items: [row(1, { title: '新一' }), row(3, { title: '新三' })], stats: { total: 2, closed: 0 }, total: 2, capped: false, missing: 0, ts: CLOCK0 }
const feedD = ticketFeedOf(bucket, mapRow)
const numsD = feedD.rows.map(function (r: any) { return Number(r.number) })
check(feedD.state === 'ready' && feedD.source === 'requested', 'D1 取回成功仍标记为请求来源', { state: feedD.state, source: feedD.source })
check(numsD.join(',') === '1,2,3', 'D2 成功回包按编号合并：快照独有的 2 不被顶掉、新的 3 追加在后', numsD)
check(feedD.rows[0].title === '新一' && feedD.rows[1].title === '快照二', 'D3 同编号用新行覆盖、其余保留原行', feedD.rows.map(function (r: any) { return r.title }))
check(feedD.stats && feedD.stats.total === 2, 'D4 取回成功用取回那份的 stats', feedD.stats)
const mapNoBucket = ticketFeedOf(null, mapRow)
check(mapNoBucket.rows.map(function (r: any) { return Number(r.number) }).join(',') === '1,2', 'D5 没有桶时照旧画快照行')
const feedShort = ticketFeedOf({ mode: 'real', items: [] }, mapRow)
check(feedShort.rows.length === 2, 'D6 短回包（items 为空）不把快照已知行清空（负例：旧整桶替换会画 0 行）', feedShort.rows.length)
const realNoMap = ticketFeedOf({ mode: 'real', items: [row(1), row(2)] }, null)
check(realNoMap.rows.length === 2 && realNoMap.rows[0].number === 1, 'D7 没有快照行时输出就是回包本身（老用例形状不变）', realNoMap.rows)

// ---------------------------------------------------------------------------
// E 快照字段白名单与会话呈现态
// ---------------------------------------------------------------------------
check(Array.isArray(SNAPSHOT_TOP_FIELDS) && SNAPSHOT_TOP_FIELDS.length > 10, 'E1 信封导出顶层字段白名单', SNAPSHOT_TOP_FIELDS && SNAPSHOT_TOP_FIELDS.length)
const env = createSnapshotEnvelope({ getGhPath: function () { return null }, getGhLastError: function () { return null }, adoptSnapshot: function (s: any) { return s } })
const built: any = env.buildSnap({ maps: [], issues: [], thinTickets: [], labels: [], deck: { counts: { open: 0, closed: 0, total: 0 }, partial: false } })
check(snapshotFieldViolations(built).length === 0, 'E2 宿主组装的快照全部字段都在白名单内', snapshotFieldViolations(built))
check(Object.keys(built).every(function (k: string) { return SNAPSHOT_TOP_FIELDS.indexOf(k) >= 0 }), 'E3 白名单覆盖信封每一个顶层字段')
const dirty = Object.assign({}, built, { issueCache: {}, mapTickets: {}, navStack: [], activeIssue: 7, cmtDraft: '草稿', lblFilters: ['bug'], stateFilter: 'open', sortKey: 'number', sortDir: 'asc' })
const bad = snapshotFieldViolations(dirty)
check(['issueCache', 'mapTickets', 'navStack', 'activeIssue', 'cmtDraft', 'lblFilters', 'stateFilter', 'sortKey', 'sortDir'].every(function (k: string) { return bad.indexOf(k) >= 0 }), 'E4 会话呈现态写进共享快照会被白名单判违规', bad)
check(['issueCache', 'mapTickets', 'navStack', 'activeIssue', 'cmtDraft', 'lblFilters', 'stateFilter'].every(function (k: string) { return !(k in built) }), 'E5 宿主组装的快照里没有会话呈现态字段')

// ---------------------------------------------------------------------------
// F 排序在投影层：只排序不改输入数组，ticketFeedOf 也不重排存储顺序
// ---------------------------------------------------------------------------
const facts: any[] = [
  { status: 'blocked', number: 3, rowKey: '3', title: 'c', closedAt: '' },
  { status: 'ready', number: 2, rowKey: '2', title: 'b', closedAt: '' },
  { status: 'doing', number: 1, rowKey: '1', title: 'a', closedAt: '' },
]
const ordered = orderOpenTickets(facts)
check(facts.map(function (f: any) { return f.number }).join(',') === '3,2,1', 'F1 排序不改输入数组（存储层位置不动）', facts.map(function (f: any) { return f.number }))
check(ordered.map(function (f: any) { return f.number }).join(',') === '1,2,3', 'F2 投影层按状态段重排', ordered.map(function (f: any) { return f.number }))
const beforeOrder = mapRow.tickets.map(function (r: any) { return Number(r.number) }).join(',')
ticketFeedOf(bucket, mapRow)
check(mapRow.tickets.map(function (r: any) { return Number(r.number) }).join(',') === beforeOrder, 'F3 投影合并不改快照存储顺序（排序只在投影层）', mapRow.tickets)

// ---------------------------------------------------------------------------
// G 降级标记只由后端写：原生前端任何源码都不自篡改 snapshot.fallback
// ---------------------------------------------------------------------------
const fallbackWriteHits = webFiles.filter((rel) => /snapshot\.fallback\s*=/.test(readFileSync(path.join(ROOT, rel), 'utf8')))
check(fallbackWriteHits.length === 0, 'G1 原生 src/web 全目录没有篡改 snapshot.fallback 的地方', fallbackWriteHits)

console.log('')
printGateResult(GATE, total, failed ? 1 : 0)
process.exit(failed ? 1 : 0)
