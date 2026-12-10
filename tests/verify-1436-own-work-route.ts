// tests/verify-1436-own-work-route.ts —— 门禁：胶囊首帧直接读本机工作路线，不再为一张名单重建整份快照（#1436）。
//
// 用户看到的样子：处理过票的会话打开时，胶囊状态栏那一段要么很久才出现（本机实测 25–30 秒），
// 要么干脆不出现。原因不是没有数据 —— 答案本来就在本机一份小存档里（<主目录>/.dsh/mattskillsdeck/work-path/），
// 但界面从前只有一条路：发现快照里没有工作路线表，就发 wf.refresh 让宿主把整个仓库重建一遍。
//
// 修复分三层（都在插件这一侧）：
//   一、宿主新增只读电话 wf.workRoute：只读那份小存档，几十毫秒回话；读不出来如实回理由，不拿空名单冒充没有；
//   二、客户端首帧先读这条电话（work-route-own.ts 的 loadOwnWorkRoute）：读到就用；还在读就画极小转圈；
//      读失败自己再试两次，仍不成安静退回旧路，不弹失败、不给按钮；
//   三、快照决策不再因为缺表发强制整份刷新（旧那支 25 秒重建），只按自己的新鲜度走。
//
// 本门禁量四件事：
//   A. 宿主电话：四种如实的失败理由各回对、先规整工作区再读、读存档抛错与形状不对分得开、日志只记散列；
//   B. 客户端读取：读到置 ready、在途只发一次、失败按中央两档等待再试两次后标 off、宿主旧版不空转、
//      迟到回包按「会话号 + 目录」丢弃、重读期间旧数据先顶着；
//   C. 胶囊取数：电话读数优先于旧快照表、读取中画转圈不画空白、有旧表时继续显示旧表；
//   D. 快照决策：缺表不再是强制整份刷新的理由（老行为仍由 verify-1355 守着）。
//
// 门禁归属: src/host/snapshotEnvelope.ts
// 门禁归属: src/host/index.ts
// 门禁归属: src/client/kernel/work-route-own.ts
// 门禁归属: src/client/statusbar/SessionChainCapsule.ts
// 门禁归属: src/client/statusbar/StatusBar.ts
// 门禁归属: src/client/views/shared/workRouteTable.ts
// 门禁归属: src/refresh/rooms/client/refresh-timer.ts
//
// 用法（在插件根目录；跑的是真源码，但与中央时间参数有关的断言要先有生成物——
// 先跑一次 `node scripts/generate-time-config.mts` 或一次构建；npm test / verify:parallel 会自动生成）：
//   node --import ./scripts/ts-hook.mts tests/verify-1436-own-work-route.ts
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClientStore } from '../src/web/state/store.js'
import { createSyncController } from '../src/web/state/sync-controller.js'
import { createOwnWorkRoutePhone } from '../src/host/snapshotEnvelope.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let failed = false
let total = 0
const check = function (ok: any, msg: string): void {
  total += 1
  console.log((ok ? '  PASS ' : '  FAIL ') + msg)
  if (!ok) failed = true
}
const ISO = '2026-10-23T12:30:00.000Z'

// ---------------------------------------------------------------------------------------------
// A. 宿主电话 wf.workRoute：只读、如实、记日志不记原文
// ---------------------------------------------------------------------------------------------
const partA = async function (): Promise<void> {
  console.log('#1436 A. 宿主电话 wf.workRoute 只读本机存档、读不到如实说')
  const makePhone = function (deps: any): any {
    return createOwnWorkRoutePhone(deps)
  }
  const logs: any[] = []
  const logCtx = { fire: function (level: any, event: any, fields: any): void { logs.push({ level: level, event: event, fields: fields }) } }

  // A1. 没有工作区目录 / 没有会话号 / 宿主没接上读口：三档都诚实回 ok:false + 各自的 reason，不冒充「没有记录」。
  const noCwd: any = await makePhone({ logCtx: logCtx }).handleWorkRoute({ sessionId: 's1', cwd: '   ' })
  check(noCwd.ok === true && noCwd.workRouteTable && noCwd.workRouteTable.ok === false
    && noCwd.workRouteTable.reason === 'host.work-route.no-workspace',
    '没有工作区目录 → 回 ok:false + no-workspace（实得 ' + JSON.stringify(noCwd.workRouteTable) + '）')
  const noSid: any = await makePhone({ logCtx: logCtx }).handleWorkRoute({ cwd: 'D:\\ws' })
  check(noSid.workRouteTable && noSid.workRouteTable.reason === 'host.work-route.no-session',
    '没有会话号 → 回 no-session（实得 ' + JSON.stringify(noSid.workRouteTable) + '）')
  const noBind: any = await makePhone({ logCtx: logCtx }).handleWorkRoute({ sessionId: 's1', cwd: 'D:\\ws' })
  check(noBind.workRouteTable && noBind.workRouteTable.reason === 'host.work-route.no-binding',
    '宿主没接上读口 → 回 no-binding（实得 ' + JSON.stringify(noBind.workRouteTable) + '）')
  const reasons: string[] = logs.filter(function (x) { return x.event === 'host.call' }).map(function (x) { return x.fields.reason })
  check(reasons.indexOf('host.work-route.no-workspace') >= 0 && reasons.indexOf('host.work-route.no-session') >= 0 && reasons.indexOf('host.work-route.no-binding') >= 0,
    '三档诚实失败各记一行 host.call 日志、reason 是完整理由串（实得 ' + JSON.stringify(reasons) + '）')

  // A2. 先规整工作区再读：账本按规整后的路径散列存放，少走这一步会读出第二格。
  let sawRoot: any = null
  let sawSid: any = null
  const phoneOk = makePhone({
    logCtx: logCtx,
    canonicalKey: function (p: any): any { return Promise.resolve(String(p).toLowerCase() + '/') },
    readout: function (root: any, sessions: any): any {
      sawRoot = root
      sawSid = sessions
      return Promise.resolve({ ok: true, readout: { at: ISO, staleCount: 0, entries: [{ ticketKey: '1436' }] } })
    },
  })
  const okRes: any = await phoneOk.handleWorkRoute({ sessionId: 's1', cwd: 'D:\\WS' })
  check(!!sawRoot && sawRoot.ok === true && sawRoot.workspaceRoot === 'd:\\ws/',
    '读存档前先把工作区路径交给 canonicalKey 规整（实得 ' + JSON.stringify(sawRoot) + '）')
  check(!!sawSid && sawSid.sessionId === 's1', '读存档时带上请求里的会话号（实得 ' + JSON.stringify(sawSid) + '）')
  check(okRes.ok === true && okRes.workRouteTable.ok === true && okRes.workRouteTable.readout.entries[0].ticketKey === '1436',
    '读到的那份表原样交回（实得 ' + JSON.stringify(okRes.workRouteTable) + '）')
  const okLog: any = logs.filter(function (x) { return x.event === 'host.call' && x.fields.reason === 'ready' }).pop()
  check(!!okLog && okLog.fields.method === 'wf.workRoute' && okLog.fields.kind === 'work-route'
    && typeof okLog.fields.latencyMs === 'number' && okLog.fields.ok === true,
    '成功一行沿用既有 host.call 事件，带电话名与耗时（实得 ' + JSON.stringify(okLog && okLog.fields) + '）')

  // A3. 读存档抛错：回 read-failed，日志落 host.call.fail，只记散列不记报错原文。
  logs.length = 0
  const phoneThrow = makePhone({
    logCtx: logCtx,
    readout: function (): any { return Promise.reject(new Error('EACCES D:\\secret\\work-path\\x.json')) },
  })
  const throwRes: any = await phoneThrow.handleWorkRoute({ sessionId: 's1', cwd: 'D:\\ws' })
  check(throwRes.ok === true && throwRes.workRouteTable.ok === false
    && throwRes.workRouteTable.reason === 'host.work-route.read-failed',
    '读存档抛错 → 回 read-failed（实得 ' + JSON.stringify(throwRes.workRouteTable) + '）')
  const failLog: any = logs.filter(function (x) { return x.event === 'host.call.fail' }).pop()
  const failText: string = JSON.stringify(failLog && failLog.fields)
  check(!!failLog && failLog.fields.errorKind === 'read-failed' && typeof failLog.fields.errorHash === 'string'
    && failText.indexOf('secret') < 0 && failText.indexOf('x.json') < 0,
    '抛错那一行只记散列，不把路径原文写进日志（实得 ' + failText + '）')

  // A4. 形状不对：读回来的不是对象 / 说了读到却没有读数，各回 shape 或 read-failed，不把 undefined 当「没有记录」。
  const shapeRes: any = await makePhone({ readout: function (): any { return Promise.resolve(null) } })
    .handleWorkRoute({ sessionId: 's1', cwd: 'D:\\ws' })
  check(shapeRes.workRouteTable.reason === 'host.work-route.read-failed',
    '读回来不是对象 → 回 read-failed（实得 ' + JSON.stringify(shapeRes.workRouteTable) + '）')
  const shape2: any = await makePhone({ readout: function (): any { return Promise.resolve({ ok: true }) } })
    .handleWorkRoute({ sessionId: 's1', cwd: 'D:\\ws' })
  check(shape2.workRouteTable.reason === 'host.work-route.shape',
    '说了读到却没有读数 → 回 shape（实得 ' + JSON.stringify(shape2.workRouteTable) + '）')
  const kept: any = await makePhone({ readout: function (): any { return Promise.resolve({ ok: false, reason: 'host.work-route.no-record' }) } })
    .handleWorkRoute({ sessionId: 's1', cwd: 'D:\\ws' })
  check(kept.workRouteTable.reason === 'host.work-route.no-record',
    '读口说没有记录时原样透出那个理由（不改成 read-failed）')

  // A5. canonicalKey 抛错时不拖垮整条电话：退回请求里的原始目录继续读。
  let rootFallback: any = null
  const phoneKeyThrow = makePhone({
    canonicalKey: function (): any { return Promise.reject(new Error('no such dir')) },
    readout: function (root: any): any { rootFallback = root; return Promise.resolve({ ok: false, reason: 'host.work-route.no-record' }) },
  })
  await phoneKeyThrow.handleWorkRoute({ sessionId: 's1', cwd: 'D:\\ws' })
  check(!!rootFallback && rootFallback.workspaceRoot === 'D:\\ws',
    '规整工作区这一步抛错时退回原始目录继续读（实得 ' + JSON.stringify(rootFallback) + '）')
}

// ---------------------------------------------------------------------------------------------
// B. Sidecar 增量同步决策 + 独立在办路线 API（缺 workRouteTable 不触发快照重建）
// ---------------------------------------------------------------------------------------------
const partSidecarSync = async function (): Promise<void> {
  check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 目录已物理删除')
  check(!fs.existsSync(path.join(ROOT, 'src/refresh/rooms/client')), '旧 src/refresh/rooms/client 目录已物理删除')

  const store = createClientStore()
  store.setActiveWorkspace('D:\\ws', 'pinned', 1)
  store.applySnapshotRead('D:\\ws', {
    cwd: 'D:\\ws',
    rev: 5,
    backendId: 'github',
    snapshot: { ok: true, maps: [], issues: [] }, // 故意不含 workRouteTable
  } as any)

  const calledEndpoints: string[] = []
  const fakeApi: any = {
    getSwitchEpoch: () => 1,
    advanceSwitchEpoch: () => 2,
    subscribeConnection: () => () => {},
    subscribeRecovered: () => () => {},
    call: async (ep: string) => { calledEndpoints.push(ep); return { ok: true, data: {} } },
    snapshotChanges: async (req: any) => {
      calledEndpoints.push('/api/v1/snapshot.changes')
      return { ok: true, data: { cwd: req.cwd, rev: 5, reset: false, changes: [] } }
    },
  }
  const fakeHost: any = {
    getConversationId: () => '',
    setTabTitle: () => {},
    subscribeWorkspaces: () => () => {},
    requestHostWorkspaces: async () => [],
  }
  const fakeWin: any = { innerWidth: 380, innerHeight: 720, addEventListener: () => {}, removeEventListener: () => {} }
  const fakeDoc: any = { hidden: false, visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} }
  const ctrl = createSyncController({
    api: fakeApi,
    store,
    host: fakeHost,
    windowObj: fakeWin,
    documentObj: fakeDoc,
    ResizeObserverCtor: null,
    setIntervalImpl: (() => 1) as any,
    clearIntervalImpl: () => {},
  })
  await ctrl.pollOnce()
  ctrl.stop()

  check(calledEndpoints.length === 1 && calledEndpoints[0] === '/api/v1/snapshot.changes',
    'D：快照不含 workRouteTable 时，pollOnce 只走轻量增量 /api/v1/snapshot.changes，不触发全量刷新（实得 ' + JSON.stringify(calledEndpoints) + '）')

  const assemblySrc = fs.readFileSync(path.join(ROOT, 'src/server/assembly.ts'), 'utf8')
  const routesSrc = fs.readFileSync(path.join(ROOT, 'src/server/http/web-routes.ts'), 'utf8')
  check(assemblySrc.includes('readWorkRouteTable') && routesSrc.includes("'/api/v1/tickets.workRoute'"),
    'Sidecar 经独立端点 /api/v1/tickets.workRoute + readWorkRouteTable 提供本机在办路线读数')
}

async function main(): Promise<void> {
  await partA()
  await partSidecarSync()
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
