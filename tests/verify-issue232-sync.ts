// verify-issue232-sync.ts — #232 回归门禁：AI 改 Issue 后右侧面板未自动增量更新（五层重构回归）
// 两段式：
//   A) 契约层纯函数单元（src/shared/tracker/sync.js 直接 import）
//   C) 宿主分发端到端（stub gh 索引差值：建档不判脏 → gap 内静默 → 差值命中回执 dirtyCwds）
//   #232 追加：视线门控（R1–R4）节拍单源断言 + 脏信号回执持久性端到端
// 用法: node --import ./scripts/ts-hook.mts tests/verify-issue232-sync.ts（必须挂 ts-hook；C 段今天整段 SKIP ——
//   wf.issuePathPoll 分发通道已随 #345 退役，不必再先跑 node scripts/build.mts 生成 package/lib）

const fs = require('fs')
const path = require('path')

let failed = false
const check = (ok, msg) => { console.log((ok ? '  PASS ' : '  FAIL ') + msg); if (!ok) failed = true }

const ROOT = path.join(__dirname, '..')
const readSrc = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8')

async function main() {
  // ===================== A · 契约层纯函数 =====================
  const S = await import('../src/shared/tracker/sync.js')
  const SYNC = S.SYNC

  const BASE = {
    '1': 'OPEN|2026-08-26T01:00:00Z',
    '2': 'CLOSED|2026-08-26T02:00:00Z',
    '3': 'OPEN|2026-08-27T09:30:00Z',
  }
  const jline = (num, state, upd) => JSON.stringify({ number: num, state: state, updatedAt: upd })

  // parseIndexEntries
  const entries = S.parseIndexEntries([jline(1, 'open', '2026-08-26T01:00:00Z'), '', '{bad json', jline(2, 'closed', '2026-08-26T02:00:00Z')].join('\n'))
  check(entries['1'] === 'OPEN|2026-08-26T01:00:00Z', 'parseIndexEntries 归一 state 大写与比较串形状')
  check(entries['2'] === 'CLOSED|2026-08-26T02:00:00Z' && Object.keys(entries).length === 2, 'parseIndexEntries 跳过空行/坏行（宁可漏报不误报）')
  check(Object.keys(S.parseIndexEntries('')).length === 0 && Object.keys(S.parseIndexEntries(null)).length === 0, 'parseIndexEntries 空输入 → 空索引')

  // deriveDirty：首看建档 / 无变化 / 状态变化 / 更新时刻变化 / 新增票（增量集禁条目数对比）
  check(S.deriveDirty(null, { '9': 'OPEN|x' }) === false, 'deriveDirty 首看建档不判脏（#266 同原则）')
  check(S.deriveDirty(BASE, { '3': 'OPEN|2026-08-27T09:30:00Z' }) === false, 'deriveDirty 增量集为基线子集且值一致 → 不脏')
  check(S.deriveDirty(BASE, { '1': 'CLOSED|2026-08-26T01:00:00Z' }) === true, 'deriveDirty state 变化判脏')
  check(S.deriveDirty(BASE, { '3': 'OPEN|2026-08-27T10:00:00Z' }) === true, 'deriveDirty updatedAt 变化判脏（评论数变化可见）')
  check(S.deriveDirty(BASE, { '42': 'OPEN|2026-08-27T11:00:00Z' }) === true, 'deriveDirty 新增票判脏（since 增量集语义）')
  check(S.deriveDirty(BASE, {}) === false, 'deriveDirty 空增量集 → 静默')
  // 有意取舍：删除票在 since 视图不可见 → 交由 60s 全量探针兜底，此处仅固化行为防误改
  check(SYNC.EVAL_GAP_MS >= 4000, 'SYNC.EVAL_GAP_MS 配额闸 ≥4s')

  // #232 视线门控追加：同步链路节拍真源（client 内核只许派生引用，杜绝第二份字面量真相）
  for (const nm of ['POLL_GRID_MS', 'ACTION_PROBE_WINDOW_MS', 'FALLBACK_PROBE_MS', 'FOCUS_PROBE_MIN_MS', 'SNAP_FRESH_MS', 'ISSUE_CACHE_TTL']) {
    check(typeof SYNC[nm] === 'number' && SYNC[nm] > 0 && Object.isFrozen(SYNC), 'SYNC.' + nm + ' 契约层在场且冻结')
  }

  // advanceBaseline：不改入参、覆盖推进
  const b0 = Object.assign({}, BASE)
  const b1 = S.advanceBaseline(BASE, { '42': 'OPEN|2026-08-27T11:00:00Z', '3': 'OPEN|2026-08-27T10:00:00Z' })
  check(b1['42'] === 'OPEN|2026-08-27T11:00:00Z' && b1['3'] === 'OPEN|2026-08-27T10:00:00Z', 'advanceBaseline 合并新增与覆盖')
  check(JSON.stringify(b0) === JSON.stringify(BASE), 'advanceBaseline 不改入参（纯）')

  // sinceFloor：重叠回看 / 空水位 / 坏水位
  const fl = S.sinceFloor('2026-08-27T09:30:00Z')
  check(fl !== '' && Date.parse(fl) < Date.parse('2026-08-27T09:30:00Z'), 'sinceFloor 回看重叠窗口（边界漏检消除）')
  check(Date.parse('2026-08-27T09:30:00Z') - Date.parse(fl) === SYNC.OVERLAP_SKEW_MS, 'sinceFloor 默认偏移 = OVERLAP_SKEW_MS')
  check(S.sinceFloor('') === '' && S.sinceFloor('not-a-date') === '', 'sinceFloor 空/坏水位 → 全量建档路径')

  // bumpMaxUpdated：水位单调 + 管道串解析
  check(S.bumpMaxUpdated('2026-08-27T09:30:00Z', { '5': 'OPEN|2026-08-28T00:00:00Z', '6': 'OPEN|bad' }) === '2026-08-28T00:00:00Z', 'bumpMaxUpdated 取最大 updatedAt 并容忍坏值')
  check(S.bumpMaxUpdated('', {}) === '', 'bumpMaxUpdated 空集保持水位')

  // pickSyncCandidates：首看优先 / gap 闸 / resolving / 熔断 / cap / 去重保序
  const now = 10000000
  const items = [{ cwd: 'C:/a', id: 'o/a' }, { cwd: 'C:/b', id: 'o/b' }, { cwd: 'C:/a', id: 'o/a' }, { cwd: 'C:/c', id: 'o/c' }]
  check(JSON.stringify(S.pickSyncCandidates(items, {}, now)) === JSON.stringify(['C:/a', 'C:/b']), 'pickSyncCandidates 首看候选优先 + cap=EVALS_PER_TICK + 去重保序')
  const stGap = { lastEvalAt: now - SYNC.EVAL_GAP_MS + 1, failures: 0 }
  check(S.pickSyncCandidates([{ cwd: 'C:/a', id: 'o/a' }], { 'o/a': stGap }, now).length === 0, 'pickSyncCandidates gap 闸内静默（配额保护）')
  const stOk = { lastEvalAt: now - SYNC.EVAL_GAP_MS - 1, failures: 0 }
  check(JSON.stringify(S.pickSyncCandidates([{ cwd: 'C:/a', id: 'o/a' }], { 'o/a': stOk }, now)) === JSON.stringify(['C:/a']), 'pickSyncCandidates gap 过后放行')
  check(S.pickSyncCandidates([{ cwd: 'C:/a', id: 'o/a' }], { 'o/a': { resolving: true, lastEvalAt: 0 } }, now).length === 0, 'pickSyncCandidates 建档在途跳过（无重复全量）')
  check(S.pickSyncCandidates([{ cwd: 'C:/a', id: 'o/a' }], { 'o/a': { suspendedUntil: now + 999, lastEvalAt: 0 } }, now).length === 0, 'pickSyncCandidates 失败熔断期跳过')

  // 失败/成功记账转移
  const f1 = S.noteEvalFailure({ failures: 0 }, now)
  const f2 = S.noteEvalFailure(f1, now)
  const f3 = S.noteEvalFailure(f2, now)
  check(f1.failures === 1 && f2.suspendedUntil === 0 && f3.failures === SYNC.FAILURE_SUSPEND_AT && f3.suspendedUntil > now, 'noteEvalFailure 连败达阈进熔断窗（阈值前不熔断）')
  const okSt = S.noteEvalSuccess(f3, now)
  check(okSt.failures === 0 && okSt.suspendedUntil === 0 && okSt.lastEvalAt === now, 'noteEvalSuccess 清零计数并解除熔断')

  // verify 链纳入本门禁（构建接线，不是源码形状；#1125 起问规划函数，不再读 package.json 长串）
  const { isGatePlanned } = require('../scripts/lib/discover-gates.ts')
  check(isGatePlanned(ROOT, 'tests/verify-issue232-sync.ts'), 'verify 链已纳入本门禁（规划函数里有它）')

  // ===================== C · 宿主分发端到端（#345 后 issuePathPoll 已退役）=====================
  check(!fs.existsSync(path.join(ROOT, 'src/server/http/legacy-rpc-compat.ts')), '旧 src/server/http/legacy-rpc-compat.ts 已物理删除')
  const assemblySrc = readSrc('src/server/assembly.ts')
  const webRoutesSrc = readSrc('src/server/http/web-routes.ts')
  check(!webRoutesSrc.includes('issuePathPoll') && !assemblySrc.includes('issuePathPoll'),
    'C 段退役确认：#345 移除后 issuePathPoll 不在 Sidecar assembly 与 HTTP 路由中，变更检测由增量同步链承担')

  console.log(failed ? '\n存在失败' : '\n全部通过')
  process.exit(failed ? 1 : 0)
}

main().catch(function (e) { console.log('FAIL: 未捕获异常 ' + String(e && e.stack || e)); process.exit(1) })
