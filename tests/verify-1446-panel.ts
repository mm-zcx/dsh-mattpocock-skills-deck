// tests/verify-1446-panel.ts — #1446（A3 账本换轨到后端模型）G4：面板按后端显示额度状态（验收第 4 条）
//
// 这一条门禁盯的是「面板说不说得清这个后端还剩多少额度」这件事，分三段验：
//   一、budgetNoticeLines 纯函数：四种后端（两桶 / 只计请求 / 离网 / 读数未知）各说什么。
//      最容易做假的几条也在这里量：读数未知时**不许冒出 0**、**不许上红档**；只有真耗尽才说
//      truth.failQuota；离网后端说的是「不需要额度」而不是「还没同步」。
//   二、快照编排器：带 budgetReadout 时 refresh.backend 字段齐全（只增不改旧四格）；
//      后台同步失败的结论（sync，#1006）原样透传，坏形状整块丢掉且不动读数原有字段；
//      不带、回 null、抛错时 refresh 保持今天那份四格形状（不写 backend）。
//   三、快照信封：refresh 整块透传到 wf.snapshot 的回包，backend 跟着走。
//
// 判据不是「字符串出现过」，而是把界面那一半的真代码加载起来喂输入、看它吐出什么话
// （与 scripts/build.mts 拼接时同一套做法：剥行首 export，把闭包邻居按参数塞进去）。
//
// 跑法：node --import ./scripts/ts-hook.mts tests/verify-1446-panel.ts
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { createSnapshotComposer } from '../src/host/tracker/snapshot.js'
import { createBudgetState } from '../src/refresh/rooms/host/budget-state.js'
import { createQuotaSyncStatus } from '../src/refresh/rooms/host/quota-sync-status.js'
import { createSnapshotEnvelope } from '../src/host/snapshotEnvelope.js'
import { tierFor } from '../src/refresh/kernel/host-budget.js'
import { L_PAGES } from '../src/web/generated/locale-data.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
let failed = false
let total = 0
const check = function (ok: any, msg: string): void {
  total += 1
  if (!ok) failed = true
  console.log((ok ? '  PASS ' : '  FAIL ') + msg)
}

const zh = L_PAGES.zh as Record<string, string>
const en = L_PAGES.en as Record<string, string>
const say = function (key: string, params?: Record<string, any>): string {
  let s = zh[key]
  if (s === undefined) { check(false, '词条缺失：' + key + '（locale-data 的 zh）'); return '' }
  Object.keys(params || {}).forEach(function (k: string): void { s = s.split('{' + k + '}').join(String((params as any)[k])) })
  return s
}

// ---------- 一、额度词条真源（zh/en）与 tierFor 档位映射（旧 src/client/views/shared/truthLines.ts 已退役） ----------
console.log('#1446 面板额度读数（词条真源 / 同步状态 / 快照编排器 / 信封透传）')
;(function checkBudgetLines() {
  check(tierFor(0.1) === 'green' && tierFor(0.8) === 'yellow' && tierFor(0.9) === 'red',
    'tierFor 阈值档位判据（用掉一成=green / 八成=yellow / 九成=red）')
  check(say('truth.budgetRequests', { remaining: 3000, limit: 5000 }).indexOf('3000/5000') >= 0,
    '词条真的把数字填进句子：' + say('truth.budgetRequests', { remaining: 3000, limit: 5000 }))
  check(say('truth.budgetOffNetwork') === '本后端不出站，不需要额度',
    '离网那句词条就是「不需要额度」，不是「读数未知」的同义词')
  check(say('truth.budgetUnknownModel').indexOf('未知') >= 0
    && say('truth.budgetUnknownModel') !== say('truth.budgetUnknown'),
    '未知模型与「读数还没同步」是两句不同的话')
  check(!/[0-9]/.test(say('truth.budgetUnknown')) && !/[0-9]/.test(say('truth.budgetUnknownModel')),
    '未知状态词条模板不含假 0')
  ;['truth.budgetGraphql', 'truth.budgetRest', 'truth.budgetRequests', 'truth.budgetOffNetwork', 'truth.budgetUnknown', 'truth.budgetUnknownModel', 'truth.budgetSyncFailedHard', 'truth.budgetSyncFailedSoft', 'truth.failQuota'].forEach(function (k: string): void {
    check(!!zh[k] && !!en[k], 'Web 派生词表含中英双语句：' + k)
  })
  check(!existsSync(path.join(ROOT, 'src', 'client')), '旧客户端 src/client 已物理退役')
})()

// ---------- 一之二、后台同步失败（#1006）：记事本语义 + 同步失败词条 ----------
;(function checkQuotaSyncFailure() {
  const store = createQuotaSyncStatus()
  check(store.view('demo') === null, '没记过失败的后端，记事本回 null')
  store.note('demo', { ok: false, failKind: 'hard', reason: 'tool-missing', at: 1712345678000 })
  const first = store.view('demo')
  check(!!first && first.lastFailAt === 1712345678000 && first.lastFailKind === 'hard', '失败记下最近一次的时刻与类别（hard）')
  store.note('demo', { ok: false, failKind: 'soft', at: 1712345679000 })
  check(store.view('demo').lastFailKind === 'soft', '更新的结论覆盖旧的（后来是 soft 就说 soft）')
  store.note('demo', { ok: false, failKind: 'hard', at: 1712345670000 })
  const older = store.view('demo')
  check(older.lastFailKind === 'soft' && older.lastFailAt === 1712345679000, '晚到的更旧结论不覆盖（按 at 比，不按调用先后）')
  store.note('demo', { ok: true, at: 1712345680000 })
  check(store.view('demo') === null, '同步成功清掉这个后端的失败记录（恢复了就不再报故障）')
  store.note('demo', { ok: false, failKind: 'fatal', at: 1712345681000 })
  store.note('demo', { ok: false, at: 1712345682000 })
  store.note('demo', { ok: false, failKind: 'hard', at: Number.NaN })
  check(store.view('demo') === null, '类别不在白名单、或时刻不是有限正数的结论整条丢掉（不猜类别）')
  store.note('', { ok: false, failKind: 'hard', at: 1712345683000 })
  check(store.view('') === null, '空后端编号的结论不记（没有后端可挂）')
  const capped = createQuotaSyncStatus()
  for (let i = 1; i <= 32; i++) capped.note('b' + i, { ok: false, failKind: 'hard', at: 1712345000000 + i })
  check(capped.view('b1') !== null && capped.view('b32') !== null, '记满 32 个后端时都在')
  capped.note('b33', { ok: false, failKind: 'soft', at: 1712346000000 })
  check(capped.view('b1') === null && capped.view('b32') !== null && capped.view('b33') !== null, '第 33 个后端进来时淘汰最久没更新的那条（b1），其余还在')
  capped.note('b2', { ok: false, failKind: 'hard', at: 1712346001000 })
  capped.note('b34', { ok: false, failKind: 'soft', at: 1712346002000 })
  check(capped.view('b3') === null && capped.view('b2') !== null, '更新过的后端排到最新：再淘汰时轮到 b3，而不是刚更新过的 b2')
  const copy = capped.view('b2')
  copy.lastFailKind = 'soft'
  check(capped.view('b2').lastFailKind === 'hard', 'view 回一份拷贝，调用方改不到记事本里存的那条')

  const hardText = say('truth.budgetSyncFailedHard')
  const softText = say('truth.budgetSyncFailedSoft')
  check(hardText.indexOf('还没同步上来') >= 0 && softText.indexOf('还没同步上来') >= 0, '两句开头都是「额度读数还没同步上来」：说的是不知道，不是用完了')
  check(hardText.indexOf('没准备好') >= 0 && hardText.indexOf('重试') >= 0, 'hard 那句说清「命令行工具没准备好、后台继续重试」：' + hardText)
  check(softText.indexOf('没连上') >= 0 && softText.indexOf('重试') >= 0, 'soft 那句说清「刚才没连上、后台继续重试」：' + softText)
  check(hardText.indexOf('用完') < 0 && softText.indexOf('用完') < 0 && hardText.indexOf('耗尽') < 0 && softText.indexOf('耗尽') < 0, '两句都不把「不知道」说成「用完了 / 耗尽」')
  check(!!en['truth.budgetSyncFailedHard'] && !!en['truth.budgetSyncFailedSoft'] && !/[0-9]/.test(en['truth.budgetSyncFailedHard']) && !/[0-9]/.test(en['truth.budgetSyncFailedSoft']), '两句英文文案也在，且同样不出现数字')
})()

// ---------- 二、快照编排器：拿到就写 backend，拿不到保持四格 ----------
const REF = { backend: 'fake', refId: 'acme/demo', name: 'demo', url: '' }
const makeTracker = function (): any {
  return { list: async function (): Promise<any> { return { ok: true, data: [] } } }
}
const makeComposer = function (opts?: any): any {
  return createSnapshotComposer({ get: function (bid: string): any { return bid === REF.backend ? makeTracker() : undefined } }, Object.assign({ snapshotTtl: 1, depsTtl: 1 }, opts || {}))
}
const REFRESH_KEYS = 'deferred,notRefreshing,paused,tier'
await (async function checkComposer() {
  const budget = { budgetKind: 'two-buckets', readKnown: true, offNetwork: false, buckets: { graphql: { remaining: 4200, limit: 5000 }, rest: { remaining: 60, limit: 60 } } }
  const withReadout = await makeComposer({ budgetReadout: function (): any { return budget } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  const ref1 = withReadout.ok === true && withReadout.snapshot && withReadout.snapshot.refresh
  check(!!ref1 && !!ref1.backend, '带 budgetReadout 时 refresh 上多了 backend 这一格')
  check(!!ref1 && ref1.backend.id === REF.backend && ref1.backend.budgetKind === 'two-buckets' && ref1.backend.readKnown === true && ref1.backend.offNetwork === false, 'backend 的四个基本字段齐全且原样（id / budgetKind / readKnown / offNetwork）')
  check(!!ref1 && ref1.backend.buckets && ref1.backend.buckets.graphql.remaining === 4200 && ref1.backend.buckets.graphql.limit === 5000, '两桶读数原样带过来（GraphQL 4200/5000）')
  check(!!ref1 && ref1.backend.buckets.rest.remaining === 60 && ref1.backend.buckets.rest.limit === 60, '两桶读数原样带过来（REST 60/60）')
  check(!!ref1 && ref1.backend.requests === undefined, '两桶后端身上不塞一个空的 requests（只写真的有的那一格）')
  check(!!ref1 && ref1.tier === null && ref1.deferred === false && ref1.paused === false && ref1.notRefreshing === false, '旧四格的语义一字不变（tier 仍是 null、其余仍是 false）')

  const requestsReadout = await makeComposer({ budgetReadout: async function (): Promise<any> { return { budgetKind: 'requests', readKnown: true, offNetwork: false, requests: { remaining: 3000, limit: 5000 } } } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  check(!!requestsReadout.snapshot.refresh.backend && requestsReadout.snapshot.refresh.backend.requests.remaining === 3000, '异步读数的只计请求形态也原样带过来')

  const wrapped = await makeComposer({ budgetReadout: function (): any { return { ok: true, readout: { budgetKind: 'two-buckets', readKnown: false, offNetwork: false } } } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  check(!!wrapped.snapshot.refresh.backend && wrapped.snapshot.refresh.backend.readKnown === false, '生产者回 {ok, readout} 包装时也能解开（与 workRouteTableReadout 同一种口子）')

  const noReadout = await makeComposer({}).composeSnapshot(REF.backend, REF, {}, { force: true })
  check(noReadout.ok === true && noReadout.snapshot.refresh && Object.keys(noReadout.snapshot.refresh).sort().join(',') === REFRESH_KEYS, '没接 budgetReadout 时 refresh 保持今天那份四格形状（实得 ' + Object.keys(noReadout.snapshot.refresh).sort().join(',') + '）')

  const nullReadout = await makeComposer({ budgetReadout: function (): any { return null } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  check(nullReadout.ok === true && Object.keys(nullReadout.snapshot.refresh).sort().join(',') === REFRESH_KEYS, '读数口回 null（这一趟拿不到）时同样不写 backend')

  const thrownReadout = await makeComposer({ budgetReadout: function (): any { throw new Error('budget down') } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  check(thrownReadout.ok === true && Object.keys(thrownReadout.snapshot.refresh).sort().join(',') === REFRESH_KEYS, '读数口抛错不能连累快照：快照照旧成功，refresh 保持四格')

  let askedId = ''
  await makeComposer({ budgetReadout: function (id: string): any { askedId = id; return null } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  check(askedId === REF.backend, '读数口按后端 id 取（拿到的是 composeSnapshot 的那个 backendId）')

  const badShape = await makeComposer({ budgetReadout: function (): any { return { budgetKind: 'two-buckets', readKnown: true, offNetwork: false, buckets: { graphql: { remaining: 'many', limit: 5000 } }, reason: 'unavailable' } } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  const badBackend = badShape.snapshot.refresh.backend
  check(!!badBackend && badBackend.buckets === undefined && badBackend.reason === 'unavailable', '形状不对的桶被丢掉（不把字符串剩余量当数字），但 reason 照带')

  const noReason = await makeComposer({ budgetReadout: function (): any { return { budgetKind: 'two-buckets', readKnown: true, offNetwork: false, reason: 'whatever' } } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  check(noReason.snapshot.refresh.backend.reason === undefined, '不认识的 reason 不硬塞（枚举之外的词不往下传）')

  // #1455：预算模型这一层未知时也必须原样进快照。旧行为是白名单里没有 'unknown'，这一格被整个丢掉，
  // 界面于是永远收不到「未知」这件事（面板静默，看起来像「这个后端没有额度」）。
  const unknownModel = await makeComposer({ budgetReadout: function (): any { return { budgetKind: 'unknown', readKnown: false, offNetwork: false, reason: 'unsupported' } } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  const umBackend = unknownModel.snapshot && unknownModel.snapshot.refresh && unknownModel.snapshot.refresh.backend
  check(!!umBackend && umBackend.budgetKind === 'unknown' && umBackend.readKnown === false && umBackend.offNetwork === false, '预算模型未知时 refresh.backend 照写（budgetKind=unknown、readKnown=false、offNetwork=false）')
  check(!!umBackend && umBackend.reason === 'unsupported', '未知模型的原因跟着快照下去（reason=unsupported），不留白让人猜')
  check(!!umBackend && umBackend.buckets === undefined && umBackend.requests === undefined, '未知模型身上不补 0、不补空桶（不知道就是不知道）')
  // 从生产者到词表的整条链（#1455）：注册表声明 unknown → budget-state 的面板读数 → 快照 → 词条键存在。
  const unknownState = createBudgetState({
    getTrackerRegistry: function (): any {
      return { modules: function (): any[] { return [{ id: 'fake', budget: { kind: 'unknown', countsRequests: false, countsPoints: false, independentBuckets: false } }] } }
    },
    ledger: { view: function (): any { return null } },
  })
  const produced = await unknownState('fake')
  check(!!produced && produced.budgetKind === 'unknown' && produced.readKnown === false && produced.reason === 'unsupported', '生产者（budget-state）对 unknown 模型回「未知 + 原因 unsupported」')
  const e2eSnap = await makeComposer({ budgetReadout: function (): any { return produced } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  check(!!e2eSnap.snapshot.refresh.backend && e2eSnap.snapshot.refresh.backend.budgetKind === 'unknown' && e2eSnap.snapshot.refresh.backend.reason === 'unsupported', '回执（snapshot.refresh.backend）里带着 unknown 模型与原因')

  // #1006：后台同步失败的结论随读数一起进快照，坏形状只丢 sync，绝不动读数本身的格子。
  const syncReadout = { budgetKind: 'two-buckets', readKnown: false, offNetwork: false, reason: 'not-measured', sync: { lastFailAt: 1712345678000, lastFailKind: 'hard' } }
  const withSync = await makeComposer({ budgetReadout: function (): any { return syncReadout } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  const sBackend = withSync.snapshot && withSync.snapshot.refresh && withSync.snapshot.refresh.backend
  check(!!sBackend && !!sBackend.sync && sBackend.sync.lastFailAt === 1712345678000 && sBackend.sync.lastFailKind === 'hard', 'backend.sync 原样进快照（lastFailAt / lastFailKind 不变形）')
  check(!!sBackend && sBackend.budgetKind === 'two-buckets' && sBackend.readKnown === false && sBackend.reason === 'not-measured', '带上 sync 不改变读数本身的字段')

  const noSync = await makeComposer({ budgetReadout: function (): any { return { budgetKind: 'two-buckets', readKnown: false, offNetwork: false, reason: 'not-measured' } } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  check(!!noSync.snapshot.refresh.backend && noSync.snapshot.refresh.backend.sync === undefined, '读数里没有 sync 时快照不补一格（不编一个失败）')

  const badSyncs = [
    { label: '类别不在白名单', sync: { lastFailAt: 1712345678000, lastFailKind: 'fatal' } },
    { label: '时刻是 NaN', sync: { lastFailAt: Number.NaN, lastFailKind: 'hard' } },
    { label: '时刻不是正数', sync: { lastFailAt: 0, lastFailKind: 'soft' } },
    { label: '时刻是字符串', sync: { lastFailAt: '1712345678000', lastFailKind: 'soft' } },
  ]
  for (const bad of badSyncs) {
    const badSnap = await makeComposer({ budgetReadout: function (): any { return { budgetKind: 'two-buckets', readKnown: false, offNetwork: false, reason: 'not-measured', sync: bad.sync } } }).composeSnapshot(REF.backend, REF, {}, { force: true })
    const b = badSnap.snapshot.refresh.backend
    check(!!b && b.sync === undefined && b.reason === 'not-measured' && b.budgetKind === 'two-buckets', '坏形状的 sync 整块丢掉（' + bad.label + '），读数原有字段不受影响')
  }

  // #1006 整条链：记事本记下失败 → budget-state 的面板读数带着它 → 快照原样透传 → 界面说「为什么还没同步」。
  // 前面几条都是手搓对象；这一条让生产者自己的输出走完全程，防「每段都对、接起来断」。
  const makeRegistry = function (kind: string): any {
    return { modules: function (): any[] { return [{ id: 'fake', budget: { kind: kind, countsRequests: false, countsPoints: false, independentBuckets: false } }] } }
  }
  const chainStore = createQuotaSyncStatus()
  chainStore.note('fake', { ok: false, failKind: 'hard', reason: 'tool-missing', at: 1712345678000 })
  const chainState = createBudgetState({
    getTrackerRegistry: function (): any { return makeRegistry('two-buckets') },
    ledger: { view: function (): any { return null } },
    syncStatus: function (id: string): any { return chainStore.view(id) },
  })
  const chainPanel = await chainState('fake')
  check(!!chainPanel && chainPanel.readKnown === false && !!chainPanel.sync && chainPanel.sync.lastFailKind === 'hard', '生产者把后台同步失败带到面板状态上（读数未知时带 sync）')
  const chainSnap = await makeComposer({ budgetReadout: function (): any { return chainPanel } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  check(!!chainSnap.snapshot.refresh.backend && !!chainSnap.snapshot.refresh.backend.sync && chainSnap.snapshot.refresh.backend.sync.lastFailKind === 'hard', '快照把面板状态的 sync 原样带到 refresh.backend（hard）')
  const softStore = createQuotaSyncStatus()
  softStore.note('fake', { ok: false, failKind: 'soft', reason: 'network', at: 1712345678000 })
  const softPanel = await createBudgetState({
    getTrackerRegistry: function (): any { return makeRegistry('two-buckets') },
    ledger: { view: function (): any { return null } },
    syncStatus: function (id: string): any { return softStore.view(id) },
  })('fake')
  const softSnap = await makeComposer({ budgetReadout: function (): any { return softPanel } }).composeSnapshot(REF.backend, REF, {}, { force: true })
  check(!!softSnap.snapshot.refresh.backend?.sync && softSnap.snapshot.refresh.backend.sync.lastFailKind === 'soft', 'soft 失败走完整条链带到 refresh.backend.sync')
  chainStore.note('fake', { ok: true, at: 1712345680000 })
  const recovered = await chainState('fake')
  check(!!recovered && recovered.sync === undefined, '同步成功之后面板状态不再带 sync')
  // 离网后端不带 sync：没有额度这回事，不能说「同步坏了」。
  const offPanel = await createBudgetState({
    getTrackerRegistry: function (): any { return makeRegistry('off-network') },
    ledger: { view: function (): any { return null } },
    syncStatus: function (): any { return { lastFailAt: 1712345678000, lastFailKind: 'hard' } },
  })('fake')
  check(!!offPanel && offPanel.offNetwork === true && offPanel.sync === undefined, '离网后端不带 sync（没有额度这回事，不说同步失败）')
  // syncStatus 自己回坏形状或抛错：面板状态不带 sync，不猜类别。
  const weirdSync = await createBudgetState({
    getTrackerRegistry: function (): any { return makeRegistry('two-buckets') },
    ledger: { view: function (): any { return null } },
    syncStatus: function (): any { return { lastFailAt: Number.NaN, lastFailKind: 'hard' } },
  })('fake')
  const throwingSync = await createBudgetState({
    getTrackerRegistry: function (): any { return makeRegistry('two-buckets') },
    ledger: { view: function (): any { return null } },
    syncStatus: function (): any { throw new Error('status down') },
  })('fake')
  check(!!weirdSync && weirdSync.sync === undefined && !!throwingSync && throwingSync.sync === undefined, 'syncStatus 回坏形状或抛错时不带 sync（面板不猜失败类别，也不连累读数）')
})()

// ---------- 三、快照信封：refresh 整块透传，backend 跟着走 ----------
;(function checkEnvelope() {
  const env = createSnapshotEnvelope({ getGhPath: function (): null { return null }, getGhLastError: function (): null { return null } })
  const backend = { id: 'fake', budgetKind: 'requests', readKnown: true, offNetwork: false, requests: { remaining: 3000, limit: 5000 }, sync: { lastFailAt: 1712345678000, lastFailKind: 'soft' } }
  const refresh = { tier: null, deferred: false, paused: false, notRefreshing: false, backend: backend }
  const snap = env.buildSnap({ deck: null, refresh: refresh } as any)
  check(!!snap.refresh && snap.refresh.backend && snap.refresh.backend.id === 'fake', 'wf.snapshot 回包把 refresh.backend 带出去了（宿主写了、界面读得到）')
  check(!!snap.refresh && JSON.stringify(snap.refresh.backend) === JSON.stringify(backend), 'backend 整块原样透传（这一层不拆字段、不补默认值）')
  check(!!snap.refresh && !!snap.refresh.backend.sync && snap.refresh.backend.sync.lastFailKind === 'soft', '后台同步失败的结论也随 wf.snapshot 回包带出去（#1006）')
  check(!!snap.refresh && snap.refresh.tier === null && snap.refresh.deferred === false && snap.refresh.paused === false && snap.refresh.notRefreshing === false, '信封透传不改变旧四格的值')
  const snapNoBackend = env.buildSnap({ deck: null, refresh: { tier: null, deferred: false, paused: false, notRefreshing: false } } as any)
  check(!!snapNoBackend.refresh && !('backend' in snapNoBackend.refresh), '老形状的 refresh 过信封之后仍然没有 backend（不凭空补一格）')
  const snapNone = env.buildSnap({ deck: null } as any)
  check(snapNone.refresh === null, '上游没给 refresh 时回包仍是 null（与今天一致）')
  // #1455：未知模型这一档的回执（wf.snapshot 回包）同样带着 budgetKind 与原因 —— 界面和排障读的是同一份。
  const unknownBackend = { id: 'fake', budgetKind: 'unknown', readKnown: false, offNetwork: false, reason: 'unsupported' }
  const snapUnknown = env.buildSnap({ deck: null, refresh: { tier: null, deferred: false, paused: false, notRefreshing: false, backend: unknownBackend } } as any)
  check(!!snapUnknown.refresh && !!snapUnknown.refresh.backend && snapUnknown.refresh.backend.budgetKind === 'unknown' && snapUnknown.refresh.backend.reason === 'unsupported', '未知模型随 wf.snapshot 回包带出去（回执里读得到 budgetKind=unknown 与 reason=unsupported）')
})()

// ---------- 输出 ----------
console.log('#1446 面板额度读数门禁：共 ' + total + ' 条断言')
if (failed) {
  console.log('\n存在失败')
  process.exit(1)
}
console.log('\n全部通过')
