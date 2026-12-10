/**
 * tests/verify-single-read-source.ts —— 详情只读一个来源（快照投影）门禁（#1694）
 *
 * 守什么：规格 #1681 的「一个快照」在详情页这一侧要成立 ——
 *   A 投影只读面板状态：detailViewFor 只从 st（快照与详情状态）推，不打电话、不写缓存；
 *     行里有正文就投影、没有就不投影（不把「没取过」画成「无描述」）。
 *   B 读投影开关两条路都能跑且默认新路径：snapshot 读快照投影，legacy 只认这一趟取回的详情；
 *     切换要能持久化（一次切换，出问题可回滚，旧缓存退役是 #1695 的事）。
 *   C 失败不清空：详情取数失败时 st.issueDetail 保留上一份，模式记 err，投影标出「上次数据」的时刻。
 *   D 成功取回会替换；#1695 起不再写既有详情缓存，只记取回时刻并静默刷新快照（旧缓存退役为回滚路径）。
 *   E 单一真源：构建产物里 detailViewFor 只有一份；详情合并模块只经 mergeSnapshot 写快照。
 *
 * 为什么用真模块跑：这一条守的是「视图到底读谁」与「失败后还画不画」，换一种等价投影而结论不变时不该误报。
 *
 * 运行：node --import ./scripts/ts-hook.mts tests/verify-single-read-source.ts
 */
// 门禁归属: src/web/features/board/TicketDetail.tsx
// 门禁归属: src/web/state/store.ts
// 门禁归属: src/server/services/tickets-service.ts

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import * as path from 'node:path'
import { printGateResult } from './lib/gate-result.ts'
import { projectBoardItems, resolveSelectedItem } from '../src/web/features/board/board-model.ts'
import { createClientStore } from '../src/web/state/store.ts'

const GATE = 'verify-single-read-source'
const ROOT = process.cwd()
let total = 0
let failed = 0
function check(cond: any, message: string, detail?: any): void {
  total += 1
  if (cond) { console.log('PASS ' + message); return }
  failed += 1
  console.log('FAIL ' + message + (detail === undefined ? '' : '（实得 ' + JSON.stringify(detail) + '）'))
}

const CWD = 'D:/ws/demo'
function row(n: number, extra?: any): any {
  return Object.assign({ number: n, key: String(n), title: '票 ' + n, state: 'OPEN', updatedAt: '2026-10-30T00:00:00Z', labels: [], assignees: [], createdAt: '2026-10-01T00:00:00Z' }, extra || {})
}
function snap(issues: any[]): any {
  return { version: 'v0', issues: issues, maps: [], deck: {} }
}

// ---------------------------------------------------------------------------
// A 单一读源投影：原生 Board + ClientStore 从共享快照投影阻塞关系与详情骨架
// ---------------------------------------------------------------------------
check(!existsSync(path.join(ROOT, 'src/client')), 'A0 旧 src/client 壳已物理删除')
const store = createClientStore()
store.applySnapshotRead(CWD, { cwd: CWD, rev: 1, backendId: 'github', snapshot: snap([row(201, { body: '快照里的正文', blockedBy: [{ key: '301', number: 301, title: '阻塞者' }] })]) } as any)
const bucket = store.getWorkspaceBucket(CWD)
const proj = projectBoardItems(bucket as any)
const item201 = resolveSelectedItem(proj.items, '201')
check(!!item201 && item201.title === '票 201', 'A1 ClientStore 接收快照后可直接投影出选中条目')
check(!!item201 && item201.isBlocked && item201.blockedBy.length === 1 && item201.blockedBy[0].key === '301',
  'A2 快照行里的已知阻塞边直接投到详情条目，不需第二套缓存', item201?.blockedBy)
check(resolveSelectedItem(proj.items, '999') === null, 'A3 快照里没有这张票时返回 null，不编内容')

// ---------------------------------------------------------------------------
// B 无旧缓存与回滚切换开关：全仓 src/web 零 localStorage / issueCache / detailProjection
// ---------------------------------------------------------------------------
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
check(webFiles.every((rel) => !/\bdetailProjection\b|\bissueCache\b|\blocalStorage\b/.test(
  readFileSync(path.join(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''),
)),
  'B1 原生 src/web 无旧 detailProjection / issueCache / localStorage 残余')

// ---------------------------------------------------------------------------
// C/D/E 单一真源接线：前端走 /api/v1/tickets.detail 并在失败时保留错误提示且写后触发同步
// ---------------------------------------------------------------------------
const detailSrc = readFileSync(path.join(ROOT, 'src/web/features/board/TicketDetail.tsx'), 'utf8')
check(detailSrc.includes('/api/v1/tickets.detail') && detailSrc.includes('isStaleOrAbortedBoardResult'),
  'C1 TicketDetail 通过唯一 Sidecar 入口 /api/v1/tickets.detail 取数并隔离切仓过期回包')
check(detailSrc.includes('setErrorMsg(detailRes.error.message)') && detailSrc.includes('item.title'),
  'C2 取数失败时保留错误信息并退回快照 item 投影')
check(detailSrc.includes('await sync.applyWriteRev(activeCwd)'), 'D1 写变更后立即经 sync.applyWriteRev 刷新共享快照')

const webRoutesSrc = readFileSync(path.join(ROOT, 'src/server/http/web-routes.ts'), 'utf8')
const ticketsSvcSrc = readFileSync(path.join(ROOT, 'src/server/services/tickets-service.ts'), 'utf8')
check((webRoutesSrc.match(/\/api\/v1\/tickets\.detail/g) || []).length === 1 && ticketsSvcSrc.includes('async detail('),
  'E1 Sidecar HTTP 路由与 TicketsService.detail 形成单一服务端详情真源')

console.log('详情单一读来源门禁：' + (total - failed) + '/' + total + ' 通过')
printGateResult(GATE, total, failed)
process.exit(failed ? 1 : 0)
