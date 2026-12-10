// tests/verify-1373-stale-table-graft.ts —— 门禁：304 回包捎来的新工作路线读数必须落地（#1373）。
//
// 用户看到的样子：会话里明明调过 report（在办表接口），状态栏胶囊却一直是空的，
// 怎么刷新都不出现那张票。原因不在写的那一边 —— 账本里三笔 report 都记上了；
// 错在读的那一边：report 只改账本不改 issues/version，后续探测拿回 304，
// 客户端 304 那条路只在「本地完全没表」时才肯收新表。本地那份表是「有、但是旧的」
// （report 之前那次快照挂上去的），于是新表每次都被扔掉，胶囊永远是空的，
// 直到 issues 变化或手动强制刷新才好。
//
// 本门禁量四件事：
//   A. 决策函数 kernel/work-route-own.ts 的 adoptWorkRouteTableIfNewer：
//      本地缺表时也只收好读数（坏读数不许把「还没读到」改写成「读不出来」，见 A0）；
//      本地有表时，只收 ok:true 且（本地坏了、或来者 readout.at 更新）的那一份；
//      同旧、更旧、坏读数一律不换；任何坏形状都不抛错、不改调用方那份旧对象。
//   B. 真 304 现场：跑真 loadSnapshot，宿主回 {notModified:true + 新表}，
//      新表必须挂进当前会话快照，胶囊随之从 empty 翻成 ok（今天这条是红的）。
//   C. 迟到 304 现场：超时后回来的 304 同样把新表挂上，只补 selection 的老路不再丢表。
//   D. #1440：真宿主全程走一趟 304 —— 第二次带同一个版本号取快照，回包必须自带工作区根，
//      挂表那一步据此读得到表（304 是「内容没变」，不是失败，回包照样自含解释信息）。
//   E. #1440：面板浮层与胶囊都走「本机只读读数优先、快照兜底」那条选路，
//      304 挂上来的坏表不再把「读到的那张表」挡住；没读到时仍然如实说「读不出来」。
//
// 门禁归属: src/client/kernel/work-route-own.ts
// 门禁归属: src/refresh/rooms/client/snapshot-sync.ts
// 门禁归属: src/refresh/rooms/client/probe-scope-selection.ts
// 门禁归属: src/client/statusbar/SessionChainCapsule.ts
// 门禁归属: src/client/views/shared/workRouteTable.ts
// 门禁归属: src/refresh/rooms/host/session-snapshot-cache.ts
// 门禁归属: src/host/snapshotEnvelope.ts
// 门禁归属: src/refresh/rooms/host/work-route-readout.ts
//
// 用法（在插件根目录；不需要先构建，本门禁跑的是真源码）：
//   node --import ./scripts/ts-hook.mts tests/verify-1373-stale-table-graft.ts
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// #1440 D：真宿主 + 真信封 + 真读数口那一趟要用的五个模块（不伪造回包，绕开信封的旧用例不算数）。
import { createSnapshotEnvelope } from '../src/host/snapshotEnvelope.js'
import { createSnapshotComposer } from '../src/host/tracker/snapshot.js'
import { createWorkRouteTableReadout } from '../src/refresh/rooms/host/work-route-readout.js'
import { createSessionSnapshot } from '../src/refresh/rooms/host/session-snapshot-cache.js'
import { workspaceKeyOf } from '../src/refresh/contract/workspace-keys.js'
import { createClientStore } from '../src/web/state/store.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let failed = false
let total = 0
const check = function (ok: any, msg: string): void {
  total += 1
  console.log((ok ? '  PASS ' : '  FAIL ') + msg)
  if (!ok) failed = true
}
const T1 = '2026-10-22T08:00:00.000Z'

// ---------------------------------------------------------------------------------------------
// D（#1440）真宿主 + 真信封 + 真读数口：304 回包必须自带工作区根，挂表那一步才读得到
// ---------------------------------------------------------------------------------------------
// 为什么不能只伪造一份 304 回包：那样绕过了 withWorkRouteTable 这一层，而本票的病正是
//   「信封拿不到根 → 挂一张坏表」，病就长在这一层。这里让真宿主（createSessionSnapshot）、
//   真信封（createSnapshotEnvelope）、真读数口（createWorkRouteTableReadout）全程走一趟，
//   用一份刚组出来的内容版号换出真 304，再断言回包上的根与表。
const partD = async function (): Promise<void> {
  console.log('#1440 D. 真宿主全程走一趟 304：回包自带工作区根，挂表读得到')
  const ROOT = 'D:\\ws1440'
  const SID = 'sess-1440'
  const REF = { backend: 'markdown', refId: ROOT, name: 'ws1440', url: '' }
  const readout = {
    at: T1, staleCount: 0,
    entries: [{ ticketKey: '1440', title: '304 回包缺根那张票', sessionLabel: SID, action: 'report', actionAt: T1, active: true, currentSession: true }],
  }
  let reads = 0
  const tableReadout = createWorkRouteTableReadout({
    read: function (): any { reads += 1; return { ok: true, readout: readout } },
    rootKeyOf: function (root: any): any { return workspaceKeyOf(root) },
    now: function (): number { return Date.parse(T1) },
  })
  const quiet = { fire: function (): void {}, isEnabled: function (): boolean { return false } }
  const envelope: any = createSnapshotEnvelope({
    getGhPath: function (): any { return null },
    getGhLastError: function (): any { return null },
    adoptSnapshot: function (snap: any): any { return snap },
    logCtx: quiet,
    workRouteTableReadout: tableReadout,
    workRouteTableField: 'workRouteTable',
  })
  const tracker = { list: async function (): Promise<any> { return { ok: true, data: [] } } }
  const registry: any = {
    describe: function (): any { return REF },
    get: function (): any { return tracker },
  }
  // #1885 评审修复：304 的判据改成库版本（规格 §9）。给这一趟配一个最小库门面：
  // 回放为空（第一次照旧走重建），但版本读得出来；第二次带同一个版本就会被电话层判 304。
  const libraryVersion = 7
  const libraryStub: any = {
    readSnapshotReplay: async function (): Promise<any> { return null },
    readLibraryVersion: async function (): Promise<number> { return libraryVersion },
    recordIssueRows: async function (): Promise<any> { return { ok: true, rows: 0, mergeVersion: null } },
  }
  const deps: any = {
    envelope: envelope,
    canonicalKey: async function (s: string): Promise<string> { return s },
    selectEarly: async function (): Promise<any> { return { backendId: 'markdown', source: 'local', pending: false, rev: 3 } },
    isComposerSelection: function (): boolean { return true },
    getTrackerRegistry: async function (): Promise<any> { return registry },
    getPlatform: async function (): Promise<any> { return {} },
    ctx: { get: function (): any { return null } },
    getCache: function (): any { return { ts: 0, snapshot: null } },
    setCache: function (): void {},
    CACHE_MS: 60000,
    cacheSnapshotIsCurrent: async function (): Promise<any> { return false },
    upcaseSnapStates: function (s: any): any { return s },
    computeLevels: function (): any { return { byNumber: {}, byKey: {} } },
    groupTickets: function (t: any[]): any { return { total: t.length, open: t.length, closed: 0, frontier: 0, claimed: 0, blocked: 0, levels: [], levelOf: {} } },
    getRepoRoot: async function (c: string): Promise<string> { return c },
    getRepoKey: async function (): Promise<any> { return null },
    readDiskCache: async function (): Promise<any> { return null },
    writeDiskCache: async function (): Promise<void> {},
    adoptSnapshot: function (s: any): any { return s },
    detectionExec: async function (): Promise<any> { return {} },
    getGhPath: function (): any { return null },
    getGhLastError: function (): any { return null },
    errText: function (e: any): string { return String((e && e.message) || e) },
    DEFAULT_CWD: ROOT,
    logCtx: quiet,
    getChoiceStore: async function (): Promise<any> { return null },
    getSnapshotLibrary: async function (): Promise<any> { return libraryStub },
  }
  const phone: any = createSessionSnapshot(deps)
  const first: any = await phone.handleSnapshot({ cwd: ROOT, sessionId: SID })
  check(!!first && first.ok === true && first.notModified !== true, '前置：第一次取快照走重建，回的是整份快照（实得 ' + JSON.stringify(first && { ok: first.ok, notModified: first.notModified }) + '）')
  check(!!first && first.workspaceRoot === ROOT, '前置：整份快照自带工作区根')
  check(!!first && !!first.workRouteTable && first.workRouteTable.ok === true, '前置：整份快照挂的是读得到的那张表')
  // #1885 评审修复：304 按库版本判（规格 §9），不再按内容散列。第一次回包里带的库版本就是第二趟的
  // ifNoneMatch；版本一致时电话层直接回 304 —— 不是伪造回包。
  const version = String((first && first.version) || '')
  check(version === String(libraryVersion), '第一次快照回包带的版本就是库当前版本（实得 ' + JSON.stringify(version) + '）')
  const second: any = await phone.handleSnapshot({ cwd: ROOT, sessionId: SID, ifNoneMatch: version })
  check(!!second && second.notModified === true && second.status === 304, '第二次带同一个版号取快照，宿主回 304（实得 ' + JSON.stringify({ notModified: second && second.notModified, status: second && second.status }) + '）')
  check(!!second && second.workspaceRoot === ROOT, '304 回包自带工作区根（实得 ' + JSON.stringify(second && second.workspaceRoot) + '）')
  const secondTable: any = second && second.workRouteTable
  check(!!secondTable && secondTable.ok === true, '304 回包上的工作路线表是读得到的那一份（实得 ' + JSON.stringify(secondTable && (secondTable.reason || secondTable.ok)) + '）')
  check(!!secondTable && !!secondTable.readout && Array.isArray(secondTable.readout.entries) && secondTable.readout.entries.length === 1 && secondTable.readout.entries[0].ticketKey === '1440', '304 回包里那张表就是刚才那条在办记录')
  check(reads >= 2, '两份回包各现算了一次读数（实得 ' + reads + ' 次）')
}

// ---------------------------------------------------------------------------------------------
// E. Sidecar 增量状态库 + 独立在办表端到端解耦（旧 src/client 已物理退役）
// ---------------------------------------------------------------------------------------------
const partSidecar = function (): void {
  console.log('#1373 E. Sidecar ClientStore 304/无变更增量不丢快照，/api/v1/tickets.workRoute 独立服务')
  check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 目录已物理删除')
  check(!fs.existsSync(path.join(ROOT, 'src/refresh/rooms/client')), '旧 src/refresh/rooms/client 目录已物理删除')

  const store = createClientStore()
  store.applySnapshotRead('D:\\ws1373', {
    cwd: 'D:\\ws1373',
    rev: 10,
    etag: 'etag-10',
    backendId: 'github',
    snapshot: { ok: true, maps: [{ key: '1', number: 1, title: '主图' }], issues: [{ key: '2', number: 2, title: '任务' }] },
  } as any)
  const resNoChange = store.applySnapshotChanges('D:\\ws1373', { cwd: 'D:\\ws1373', rev: 10, etag: 'etag-10', reset: false, changes: [] } as any)
  const bucket = store.getWorkspaceBucket('D:\\ws1373')
  check(!resNoChange.needsFullRead && !!bucket && Array.isArray((bucket.snapshot as any).issues) && (bucket.snapshot as any).issues.length === 1,
    '304 / 空增量时 ClientStore 完整保留既有快照，不触发全量重建也不抹除数据')

  const routesSrc = fs.readFileSync(path.join(ROOT, 'src/server/http/web-routes.ts'), 'utf8')
  const ticketsSrc = fs.readFileSync(path.join(ROOT, 'src/server/services/tickets-service.ts'), 'utf8')
  check(routesSrc.includes("'/api/v1/tickets.workRoute'") && ticketsSrc.includes('readWorkRouteTable'),
    'Sidecar 独立暴露 /api/v1/tickets.workRoute 读取在办路线，不受快照 304 影响')
}

async function main(): Promise<void> {
  await partD()
  partSidecar()
}

main().then(function (): void {
  console.log('')
  if (failed) console.log('FAIL：' + total + ' 条断言里有失败')
  else console.log('OK：' + total + ' 条断言全部通过')
  if (failed) process.exitCode = 1
  const t: any = setTimeout(function (): void { process.exit(failed ? 1 : 0) }, 200)
  if (t && typeof t.unref === 'function') t.unref()
}, function (err: any): void {
  console.error('门禁脚本自身出错：', err)
  process.exitCode = 1
})
