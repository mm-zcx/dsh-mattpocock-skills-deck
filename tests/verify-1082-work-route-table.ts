// tests/verify-1082-work-route-table.ts —— 门禁：面板「跨会话在办表」（#1082）。
//
// 这张表要同时盯住两半，任何一半坏了都不能算完成：
//   一、宿主读数：写票收口只记条目、回执不再带表（#1561：要看在办表调 deck_work_route）；
//      面板快照字段 workRouteTable 与读工具回执同源（同一存档、同一读出口、同一时刻）：
//      读工具回的总数与分组展平后，和面板条目逐条对得上（票号、标题、会话标签、动作、
//      动作时刻、在办与当前会话标记、来源一致），当前会话的组排第一；
//      同一张票被两个会话先后动过时是两条、不合并；原始会话 id 不进回执；
//      没有存档文件时是「读到了、就是空的」；25 小时前动的条目算陈旧；超过 30 天的条目不再出现；
//      回包没有工作区根、读盘失败时如实说读不到。
//   二、界面：判据只认快照里那一个字段，空态/读不到/逐条三种画法分开；行上画出票号、标题、会话、
//      动作、动作时间、是否在办；本会话有标记；陈旧条目带陈旧标记；词条中英齐全。
//   三、#1287 的版面：时间与状态两列收窄（表头跟着改短），宽度让给标题与会话；
//      格子里写不下的内容用省略号，完整值交给悬停提示补。
//   四、#1288 的提示：落在指针上方；一行两段（左边标题、右边会话），中间一条竖线，两边各一枚图标；
//      动作词与完整动作时刻在格子里被截掉时补在末尾。
//   五、#1793 的 running 标记：宿主现报「此刻真有一轮开着」的会话组标 running:true，notes 说清有几个组
//      在跑；缺这支依赖、读不到、抛错时一格都不标（不知道 ≠ 没人在跑），自己发起的会话不算别人。
//
// 手法：主缝用真的工作路线存储（临时家目录 + 固定时钟），从工具壳写票收口处（recordWorkRoute）
// 一路跑到面板快照挂载口，中间真跑一次读工具 deck_work_route（同一家目录、同一读口），两边回来的
// 值逐条对上；次缝把真源码按构建同一套做法装进假 React 渲染，看真实版面文字。
//
// 门禁归属: src/refresh/rooms/host/work-route-readout.ts
// 门禁归属: src/host/snapshotEnvelope.ts
// 门禁归属: src/refresh/rooms/host/session-snapshot-cache.ts
// 门禁归属: src/refresh/rooms/host/session-refresh-schedule.ts
// 门禁归属: src/client/views/shared/workRouteTable.ts
// 门禁归属: src/client/panel/Dock.ts
// 门禁归属: src/refresh/rooms/client/snapshot-sync.ts
//
// 用法（在插件根目录，先 node scripts/build.mts）：
//   node --import ./scripts/ts-hook.mts tests/verify-1082-work-route-table.ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { L_PAGES } from '../src/web/generated/locale-data.ts'
import { WORK_ROUTE_TABLE_FIELD } from '../src/refresh/rooms/host/work-route-readout.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const imp = (rel: string) => import(pathToFileURL(path.join(ROOT, rel)).href)
let failed = false
let total = 0
const check = (ok: any, msg: string) => { total += 1; console.log((ok ? '  PASS ' : '  FAIL ') + msg); if (!ok) failed = true }

const T0 = 1700000000000
const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
// 读工具要过后端会话（openDeckSession 落到本地 Markdown 房），工作区必须是真目录：
// main 开头建一个带 .scratch/demo 底图的临时工作区再把这一格换过去（面板与快照只认字符串，照样走通）。
let ROOT_CWD = 'D:/proj/workspace-1082'
const SID_A = 'sess-1082-alpha-1a2b3c4d'
const SID_B = 'sess-1082-bravo-5e6f7a8b'
const quietLog = { fire: function () {}, isEnabled: function () { return false } }

function memFs() {
  return {
    readFile: async (p: string) => { try { return fs.readFileSync(p, 'utf8') } catch { return null } },
    writeFile: async (p: string, c: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c, 'utf8') },
    mkdir: async (dir: string) => { fs.mkdirSync(dir, { recursive: true }) },
    rename: async (from: string, to: string) => { fs.renameSync(from, to) },
  }
}

/**
 * 最小的假 React：createElement 只搭一棵普通对象树，useContext 一律返回空（组件就会退回 React.createElement）。
 *
 * #1285 追加：useState / useRef / useEffect 也得有一份假身，才能验「点开浮层」「点别处收起」这两种行为。
 *   stateQueue —— useState 按调用顺序从这里取初值（用来把浮层摆成「已经打开」的样子）；
 *   effects    —— 收到的副作用函数收在这里，测试自己决定什么时候跑；
 *   refs       —— useRef 按调用顺序从这里取（用来假装图标与浮层各自的 DOM 节点）；
 *   setCalls   —— setState 被调用时把新值记在这里（用来验「点别处真的收起了」）。
 *
 * #1287 追加：函数组件也照真 React 那样调一次（画出来的内容挂在 children 里，组件节点本身留在树上，
 * 门禁还要按类型找它）。子节点按老习惯作为第二个参数递给组件（假 Tip 就是这么拿 child 的）。
 */
function makeReact(stateQueue?: any[], effects?: any[], refs?: any[], setCalls?: any[]) {
  const queue: any[] = stateQueue ? stateQueue.slice() : []
  let refIndex = 0
  return {
    createElement: function (type: any, props: any) {
      const kids: any[] = []
      const walk = function (k: any) { if (Array.isArray(k)) { k.forEach(walk); return } if (k === null || k === undefined || k === false) return; kids.push(k) }
      walk(Array.prototype.slice.call(arguments, 2))
      if (typeof type === 'function') return { type: type, props: props || {}, children: [type(props || {}, kids[0])] }
      return { type: type, props: props || {}, children: kids }
    },
    useContext: function () { return null },
    useState: function (init: any) {
      const v = queue.length > 0 ? queue.shift() : (typeof init === 'function' ? init() : init)
      return [v, function (next: any) { if (setCalls) setCalls.push(next) }]
    },
    useRef: function (init: any) {
      const i = refIndex++
      if (refs && refs[i]) return refs[i]
      return { current: init === undefined ? null : init }
    },
    useEffect: function (fn: any) { if (effects) effects.push(fn); return undefined },
  }
}

/** 把一棵假 React 树里的可见文字摊平（含 Tip 的悬浮内容；提示内容是函数时按它求值后的样子算）。 */
function textOf(node: any): string {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (typeof node === 'function') { try { return textOf(node()) } catch (e) { return '' } }
  if (Array.isArray(node)) return node.map(textOf).filter(Boolean).join(' ')
  const parts: string[] = []
  if (node.props && node.props.content) parts.push(textOf(node.props.content))
  if (node.props && node.props.title) parts.push(String(node.props.title))
  parts.push(textOf(node.children))
  return parts.filter(Boolean).join(' ')
}

function findAll(node: any, pred: (n: any) => boolean, out: any[] = []): any[] {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { node.forEach((n) => findAll(n, pred, out)); return out }
  if (pred(node)) out.push(node)
  if (node.children) findAll(node.children, pred, out)
  if (node.props && node.props.content) findAll(node.props.content, pred, out)
  return out
}

async function main() {
  console.log('#1082 跨会话在办表：宿主读数与工具回执同源，界面逐条画出来')
  // 真工作区：读工具的后端会话要落在真目录上（本地 Markdown 房读 .scratch 下的底图）。
  // 面板挂载口与写票收口只认工作区根字符串，换成真目录后两边走的还是同一把钥匙。
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wproute-1082ws-'))
  const demoDir = path.join(wsDir, '.scratch', 'demo')
  fs.mkdirSync(path.join(demoDir, 'issues'), { recursive: true })
  fs.writeFileSync(path.join(demoDir, 'map.md'), '# 在办表底图\n\nStatus: ready-for-agent\n\n## Destination\n\n门禁 1082 用底图\n\n## Notes\n\n## Decisions so far\n\n## Not yet specified\n\n## Out of scope\n', 'utf8')
  ROOT_CWD = String(wsDir).replace(/\\/g, '/')
  const bindingsMod = await imp('src/deck/shell/work-path-bindings.ts') as any
  const recordMod = await imp('src/deck/shell/work-path-record.js') as any
  const keyMod = await imp('src/refresh/contract/workspace-keys.js') as any
  const chainMod = await imp('src/refresh/kernel/refresh-chain.js') as any
  const tableMod = await imp('src/refresh/rooms/host/work-route-readout.ts') as any
  const envMod = await imp('src/host/snapshotEnvelope.ts') as any
  const snapMod = await imp('src/refresh/rooms/host/session-snapshot-cache.ts') as any
  const refMod = await imp('src/refresh/rooms/host/session-refresh-schedule.ts') as any

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wproute-1082-'))
  let clock = T0
  const store = bindingsMod.createWorkRouteBindings(Object.assign({ homeDir: home, now: () => clock, log: quietLog }, memFs()))
  const rootKey = keyMod.workspaceKeyOf(ROOT_CWD)
  const deps = { workRouteNote: (i: any) => store.note(i), workRouteRead: (i: any) => store.read(i), workRouteRelease: (i: any) => store.release(i), now: () => clock }
  const sessA = { sessionId: SID_A, workspaceKey: rootKey, cwd: ROOT_CWD }
  const sessB = { sessionId: SID_B, workspaceKey: rootKey, cwd: ROOT_CWD }
  const callWrite = async (s: any, tool: string, value: any) => {
    clock += 5 * MINUTE
    // #1561 起写票收口不再往回执里注表：探针值里不带 workRouteDetail（壳里那一格已退役），
    // 回执里有没有表由下面那条断言钉死；要看在办表就调 deck_work_route，读的是同一份存档。
    await recordMod.recordWorkRoute(deps, tool, s, 'markdown', value)
    return value
  }
  const fileOf = home + '/.dsh/mattskillsdeck/work-path/' + chainMod.chainRootHash(rootKey) + '.json'

  // ── 一、宿主读数：写票收口 → 存档 → 面板字段，与读工具回执同源 ──
  const rA101 = await callWrite(sessA, 'deck_issue_report', { status: 'ok', notes: [], data: { key: '101', title: '甲票' } })
  const rB102 = await callWrite(sessB, 'deck_issue_report', { status: 'ok', notes: [], data: { key: '102', title: '乙票' } })
  const rA103 = await callWrite(sessA, 'deck_issue_create', { status: 'ok', notes: [], touched: ['103'], data: { ticket: { key: '103', title: '丙票' } } })
  // 同一张票（101）先后被两个会话动过：面板必须显示两条、不合并。
  const rB101 = await callWrite(sessB, 'deck_issue_patch', { status: 'ok', notes: [], touched: ['101'], data: { ticket: { key: '101', title: '甲票改' } } })
  check(fs.existsSync(fileOf), '工作路线存档落在 <家目录>/.dsh/mattskillsdeck/work-path/<根散列>.json')
  check([rA101, rB102, rA103, rB101].every((r: any) => r && r.data && !('workRoute' in r.data)), '四个写工具回执都不再带 data.workRoute（#1561：写一次不再把整份在办清单塞进上下文，要看调 deck_work_route）')

  const attach = tableMod.createWorkRouteTableReadout({ read: (i: any) => store.read(i), rootKeyOf: keyMod.workspaceKeyOf, now: () => clock })
  const reply: any = { ok: true, workspaceRoot: ROOT_CWD, revision: 7 }
  const field: any = await attach(reply, { sessionId: SID_B })
  check(reply.workRouteTable === field, '挂载口把同一格写进回包并交回给信封')
  check(!!field && field.ok === true && field.readout && Array.isArray(field.readout.entries), '快照回包挂上了 workRouteTable 字段（ok:true + 读数）')
  const entries = field.readout.entries as any[]
  // 读工具真跑：与面板读的是同一份存档（同一家目录、同一个根散列文件、同一个读出口）。
  // 装配照金标准夹具那一套（真闸、真账本、真注册表、本地 Markdown 房），只是读口绑到这一段的 store 上。
  const budgetMod: any = await imp('src/refresh/kernel/host-budget.js')
  const ledgerMod: any = await imp('src/refresh/rooms/host/quota-ledger.ts')
  const gateMod: any = await imp('src/refresh/rooms/host/refresh-gate.ts')
  const registryMod: any = await imp('src/tracker/registry/core.ts')
  const markdownModule: any = (await imp('src/tracker/rooms/markdown/index.ts') as any).markdownModule
  const toolCostMod: any = await imp('src/refresh/kernel/tool-call-budget.js')
  const decideStubMod: any = await imp('tests/lib/deck-decide-stub.js')
  const chooseWorkspaceFn: any = decideStubMod.chooseWorkspace || (decideStubMod.default && decideStubMod.default.chooseWorkspace)
  const makeDecideStubFn: any = decideStubMod.makeDecideStub || (decideStubMod.default && decideStubMod.default.makeDecideStub)
  const workRouteMod: any = await imp('src/deck/tools/work-route.ts')
  const posixSep = (p: string): string => String(p).replace(/\\/g, '/')
  const plat = {
    path: path.posix,
    fs: {
      async resolve(p: string): Promise<string> { return posixSep(p) },
      async readText(t: string): Promise<string> { return fs.readFileSync(t, 'utf8') },
      async writeText(t: string, c: string): Promise<void> { fs.mkdirSync(path.dirname(t), { recursive: true }); fs.writeFileSync(t, c, 'utf8') },
      async lstat(t: string): Promise<unknown> { try { return fs.statSync(t) } catch { return null } },
      async listDir(t: string): Promise<unknown> { try { return fs.readdirSync(t) } catch { return [] } },
      async stat(t: string): Promise<unknown> { try { return fs.statSync(t) } catch { return null } },
    },
  }
  const rootPosix = posixSep(ROOT_CWD)
  const wsCtx = { platform: plat, fs: (plat as any).fs, cwd: rootPosix, get(name: string): unknown { return name === 'fs' ? (plat as any).fs : undefined } }
  const ledger = ledgerMod.createLedger({ now: () => clock })
  const gate = gateMod.createGate({ ledger, now: () => clock })
  const registry = registryMod.createRegistry(Object.assign({ logEvent: () => {}, isEnabled: () => false }, wsCtx), { matchesTimeout: 200 })
  const toolRegDisposer = registry.register(markdownModule)
  chooseWorkspaceFn(rootPosix, 'markdown')
  ledger.syncServer({ rest: { limit: 5000, remaining: 5000, reset: clock + 3600000 }, graphql: { limit: 5000, remaining: 5000, reset: clock + 3600000 } }, clock)
  const toolDeps = {
    gate: gate, registry: registry, budget: budgetMod,
    estimate: toolCostMod.estimateToolCost, costInputFrom: toolCostMod.toolCostInputFrom,
    backendCtx: wsCtx, handleFor: () => ({ cwd: rootPosix, refId: '.scratch/demo' }),
    decideBackend: makeDecideStubFn(registry),
    log: { fire: () => {} },
    now: () => clock,
    invalidate: () => {},
    workRouteNote: (i: any) => store.note(i), workRouteRelease: (i: any) => store.release(i),
    workRouteRead: (i: any) => store.read(i),
    workspaceKeyOf: keyMod.workspaceKeyOf,
    planStore: (() => { const table = new Map<string, unknown>(); return { durable: true, load(id: string): unknown { return table.get(String(id)) || null }, save(id: string, s: unknown): void { table.set(String(id), s) } } })(),
  }
  const workRouteTool = workRouteMod.createDeckWorkRoute(toolDeps)
  const toolOut: any = await workRouteTool.run({ agent: { session: { id: SID_B, cwd: ROOT_CWD } } }, {})
  check(toolOut && toolOut.status === 'ok' && toolOut.data && toolOut.data.total === 4, '读工具真跑成功、回总数 4（与面板条目数一致，同一存档、同一读口）')
  check(toolOut.data.source === 'local-archive' && toolOut.data.limits && toolOut.data.limits.retentionDays === 30 && toolOut.data.limits.activeHours === 24, '读工具如实说来源是本机存档（30 天保留、24 小时在办）')
  check(toolOut.data.at === field.readout.at, '读工具回执的更新时刻与面板读数相同（同一时刻读的同一份存档）')
  const flat: any[] = []
  for (const g of toolOut.data.groups) for (const it of (g as any).items) flat.push(it)
  check(toolOut.data.groups.length === 2 && toolOut.data.groups[0].currentSession === true, '读工具按会话分两组，当前会话的组排第一')
  const keyOf = (e: any) => e.ticketKey + '|' + e.sessionLabel
  const panelByKey = new Map<string, any>(entries.map((e: any) => [keyOf(e), e]))
  check(flat.length === entries.length && flat.every((it: any) => {
    const p = panelByKey.get(keyOf(it))
    return !!p && p.title === it.title && p.action === it.action && p.actionAt === it.actionAt && p.active === it.active && p.currentSession === it.currentSession && p.source === it.source
  }), '读工具分组展平后与面板条目逐条相同（票号、标题、会话标签、动作、动作时刻、在办、当前会话、来源）')
  check(JSON.stringify(toolOut).indexOf(SID_A) < 0 && JSON.stringify(toolOut).indexOf(SID_B) < 0, '读工具回执同样不带原始会话 id（只出会话标签）')
  check(entries.length === 4, '四条在办条目全在（实得 ' + entries.length + ' 条）')
  const t101 = entries.filter((e: any) => e.ticketKey === '101')
  check(t101.length === 2 && t101[0].sessionLabel !== t101[1].sessionLabel, '同一张票被两个会话动过：显示两条、两个会话标签，不合并')
  check(t101.filter((e: any) => e.currentSession === true).length === 1, '同一张票两条里只有当前会话那一条标 currentSession')
  check(entries.filter((e: any) => e.currentSession === true).length === 2, '当前会话的两条被标出（101 与 102）')
  check(JSON.stringify(field.readout).indexOf(SID_A) < 0 && JSON.stringify(field.readout).indexOf(SID_B) < 0, '原始会话 id 不进回执（只出会话标签）')
  check(typeof field.readout.at === 'string' && field.readout.at.endsWith('Z'), '读数带一个 ISO Z 串的更新时刻')

  // ── 一之二、#1793：running 标记（宿主现报的「此刻真有一轮开着」）──
  // 先验缺这一支时的口径：一格都不标、notes 也不说「没人在跑」——不知道就只是不知道。
  check(toolOut.data.groups.every((g: any) => !('running' in g)), '缺 workRouteRunning 依赖：组上不出 running 键（不知道就不说，不冒充没人在跑）')
  check(!(toolOut.notes || []).some((n: string) => n.indexOf('正在跑一轮') >= 0), '缺 workRouteRunning 依赖：notes 里不提在跑（同上）')
  const otherLabel = toolOut.data.groups[1].sessionLabel
  const runningSeen: any[] = []
  const runningTool = workRouteMod.createDeckWorkRoute(Object.assign({}, toolDeps, {
    workRouteRunning: async (arg: any) => { runningSeen.push(arg); return [otherLabel] },
  }))
  const runningOut: any = await runningTool.run({ agent: { session: { id: SID_B, cwd: ROOT_CWD } } }, {})
  check(runningOut && runningOut.status === 'ok', '带 workRouteRunning 的读工具照常成功')
  check(runningOut.data.groups[1].running === true && !('running' in runningOut.data.groups[0]), '宿主现报在跑的组标 running:true；当前会话组不标（自己发起调用时必然在跑，不算「谁在跑」）')
  check((runningOut.notes || []).some((n: string) => n.indexOf('1 个会话组此刻正在跑一轮') >= 0), 'notes 说清有几个会话组此刻正在跑')
  check(runningSeen.length === 1 && runningSeen[0] && runningSeen[0].sessionId === SID_B && runningSeen[0].workspaceKey === rootKey && runningSeen[0].cwd === ROOT_CWD, 'running 出口收到的入参是本次会话、工作区键与工作区根')
  const throwRunningTool = workRouteMod.createDeckWorkRoute(Object.assign({}, toolDeps, {
    workRouteRunning: async () => { throw new Error('探针：宿主状态读不到') },
  }))
  const throwRunningOut: any = await throwRunningTool.run({ agent: { session: { id: SID_B, cwd: ROOT_CWD } } }, {})
  check(throwRunningOut && throwRunningOut.status === 'ok' && throwRunningOut.data.groups.every((g: any) => !('running' in g)), 'running 出口抛错：读工具照常成功、不标 running（不知道 ≠ 没有）')

  // 筛「谁在跑」的判据住在 src/deck/shell/running-sessions.ts，装配层与这里共用一份；下面用假服务单测它。
  const runMod: any = await imp('src/deck/shell/running-sessions.ts')
  const readoutMod: any = await imp('src/deck/shell/work-path-readout.ts')
  const runLabelOf = readoutMod.workPathSessionLabel
  const runSessions: any = {
    'run-a': { header: { cwd: ROOT_CWD } },
    'idle-a': { header: { cwd: ROOT_CWD } },
    'self': { header: { cwd: ROOT_CWD } },
    'sub-agent': { header: { cwd: ROOT_CWD, origin: 'subagent' } },
    'other-root': { header: { cwd: 'D:/elsewhere/other-workspace' } },
    'sub-dir': { header: { cwd: ROOT_CWD + '/nested/deeper' } },
  }
  const runAgents = () => [
    { id: 'run-a', status: 'running' }, { id: 'idle-a', status: 'idle' }, { id: 'self', status: 'running' },
    { id: 'sub-agent', status: 'running' }, { id: 'other-root', status: 'running' }, { id: 'sub-dir', status: 'running' },
  ]
  const runDeps = {
    workspaceKeyOf: keyMod.workspaceKeyOf,
    canonicalKey: async () => ROOT_CWD,
    sessionTitleSnapshotOf: (id: string) => (id === 'run-a' ? '搬砖会话' : ''),
    labelOf: runLabelOf,
  }
  const runBase = { services: { agents: { list: runAgents }, sessions: { get: (id: string) => runSessions[id] || null } }, deps: runDeps, selfSessionId: 'self', workspaceKey: rootKey, cwd: ROOT_CWD }
  const gotRunning = await runMod.runningSessionLabels(runBase)
  check(Array.isArray(gotRunning) && gotRunning.length === 2 && gotRunning[0] === '搬砖会话' && gotRunning[1] === runLabelOf('', 'sub-dir'), '只认 status=running 且同根：非当前会话、非子代理、同根与归一后同根的会话各出一个标签（实得 ' + JSON.stringify(gotRunning) + '）')
  check(gotRunning.indexOf(runLabelOf('', 'self')) < 0 && gotRunning.indexOf(runLabelOf('', 'sub-agent')) < 0, '发起调用的会话自己与子代理都不算「别人在跑」')
  const canonThrow = await runMod.runningSessionLabels(Object.assign({}, runBase, { deps: Object.assign({}, runDeps, { canonicalKey: async () => { throw new Error('探针：归一失败') } }) }))
  check(canonThrow.length === 1 && canonThrow[0] === '搬砖会话', '归一出口抛错：子目录会话不标，同根会话照标（实得 ' + JSON.stringify(canonThrow) + '）')
  check((await runMod.runningSessionLabels(Object.assign({}, runBase, { services: {} }))).length === 0, '宿主两份服务缺席：回空数组（不知道，不冒充没人在跑）')
  check((await runMod.runningSessionLabels(Object.assign({}, runBase, { services: { agents: { list: () => { throw new Error('探针：注册表读不到') } }, sessions: { get: () => null } } }))).length === 0, '宿主注册表抛错：回空数组')
  check((await runMod.runningSessionLabels(Object.assign({}, runBase, { deps: Object.assign({}, runDeps, { maxAgents: 1 }) }))).length === 1, 'maxAgents 封住最多看几个 agent（只看到第一个 running 的）')
  // #1793 的两次读工具真跑都过完之后再撤掉后端房：撤早了第二次会选不到后端，读工具会如实回 unsupported。
  toolRegDisposer.dispose()


  // 空账：没有存档文件时是「读到了、就是空的」，不是读不到。
  const homeEmpty = fs.mkdtempSync(path.join(os.tmpdir(), 'wproute-1082e-'))
  const storeEmpty = bindingsMod.createWorkRouteBindings(Object.assign({ homeDir: homeEmpty, now: () => T0, log: quietLog }, memFs()))
  const attachEmpty = tableMod.createWorkRouteTableReadout({ read: (i: any) => storeEmpty.read(i), rootKeyOf: keyMod.workspaceKeyOf, now: () => T0 })
  const emptyField: any = await attachEmpty({ ok: true, workspaceRoot: ROOT_CWD }, { sessionId: SID_A })
  check(emptyField && emptyField.ok === true && emptyField.readout.entries.length === 0, '没有工作路线存档：回 ok:true + 空表（界面画空态文案，不冒充有人）')

  // 失联与坏零件：如实说读不到，不挂一份假成功。
  const noRoot: any = await attach({ ok: true }, { sessionId: SID_A })
  check(noRoot && noRoot.ok === false && noRoot.reason === 'host.work-route.no-workspace', '回包没有工作区根：如实回 no-workspace')
  const failField: any = await tableMod.createWorkRouteTableReadout({ read: async () => { throw new Error('探针：读盘失败') }, rootKeyOf: keyMod.workspaceKeyOf, now: () => clock })({ ok: true, workspaceRoot: ROOT_CWD }, { sessionId: SID_A })
  check(failField && failField.ok === false && failField.reason === 'read-failed', '读盘抛错：回 ok:false + read-failed（界面画读不到标记）')
  const failedSnapReply: any = { ok: false, error: '快照失败' }
  const failSnapshot: any = await attach(failedSnapReply, { sessionId: SID_A })
  check(failSnapshot === undefined && failedSnapReply.workRouteTable === undefined, '失败快照不挂表（不把失败伪装成成功）')

  // 时间窗：25 小时前动的算陈旧；超过 30 天的条目不再出现。
  const attachStale = tableMod.createWorkRouteTableReadout({ read: (i: any) => store.read(i), rootKeyOf: keyMod.workspaceKeyOf, now: () => T0 + 25 * 60 * MINUTE })
  const staleField: any = await attachStale({ ok: true, workspaceRoot: ROOT_CWD }, { sessionId: SID_B })
  check(staleField.ok === true && staleField.readout.entries.length === 4 && staleField.readout.entries.every((e: any) => e.active === false) && staleField.readout.staleCount === 4, '25 小时前动的条目：四条都在、全部 inactive、staleCount=4')
  const attachOld = tableMod.createWorkRouteTableReadout({ read: (i: any) => store.read(i), rootKeyOf: keyMod.workspaceKeyOf, now: () => T0 + 31 * DAY })
  const oldField: any = await attachOld({ ok: true, workspaceRoot: ROOT_CWD }, { sessionId: SID_B })
  check(oldField.ok === true && oldField.readout.entries.length === 0, '31 天后再读：超过保留窗口的条目不再出现')

  // ── 二、两条回包路径都挂同一份读数（不各自拼一份）──
  const tableCalls: any[] = []
  const envelope = envMod.createSnapshotEnvelope({
    getGhPath: () => null, getGhLastError: () => null, adoptSnapshot: (s: any) => s, logCtx: quietLog,
    workRouteTableReadout: (r: any, c: any) => { tableCalls.push(c && c.sessionId); return attach(r, c) }, workRouteTableField: 'workRouteTable',
  })
  const fakeDeps: any = {
    envelope,
    canonicalKey: async (s: string) => s, selectEarly: async () => ({ backendId: null, source: 'fallback', pending: false, rev: 0 }), isComposerSelection: () => false,
    getTrackerRegistry: async () => null, getPlatform: async () => ({}), ctx: { get: () => ({}), effect: () => () => {}, on: () => () => {} },
    getCache: () => ({ ts: 0, snapshot: null, error: null, cwd: null }), setCache: () => {}, CACHE_MS: 60000, cacheSnapshotIsCurrent: async () => false,
    upcaseSnapStates: (s: any) => s, computeLevels: () => ({ byNumber: {}, byKey: {} }), groupTickets: () => ({ total: 0, open: 0, closed: 0, frontier: 0, claimed: 0, blocked: 0, levels: [], levelOf: {} }),
    getRepoRoot: async (c: string) => c, getRepoKey: async () => null, readDiskCache: async () => null, writeDiskCache: () => {}, adoptSnapshot: (s: any) => s,
    detectionExec: async () => ({}), getGhPath: () => null, getGhLastError: () => null, errText: (e: any) => String((e && e.message) || e), DEFAULT_CWD: process.cwd(), logCtx: quietLog, getChoiceStore: async () => null, resetGhCache: () => {},
  }
  const snapReply: any = await snapMod.createSessionSnapshot(fakeDeps).handleSnapshot({ cwd: ROOT_CWD, sessionId: SID_B })
  const refReply: any = await refMod.createSessionRefresh(fakeDeps).handleRefresh({ cwd: ROOT_CWD, sessionId: SID_B })
  check(!!snapReply.workRouteTable && snapReply.workRouteTable.ok === true, 'wf.snapshot 回包挂着面板表读数')
  check(!!refReply.workRouteTable && refReply.workRouteTable.ok === true, 'wf.refresh 回包也挂着同一份面板表读数（强制刷新不会把表刷空）')
  check(JSON.stringify(snapReply.workRouteTable) === JSON.stringify(refReply.workRouteTable), '两条回包的面板表读数逐字相同')
  check(tableCalls.length === 2 && tableCalls[0] === SID_B && tableCalls[1] === SID_B, '两条路各现算一次，且都带上了请求里的会话 id')

  // ── 三、Sidecar 路由、服务透传与中央词表校验（旧 src/client 已退役）──
  check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 目录已物理删除')
  check(!fs.existsSync(path.join(ROOT, 'src/refresh/rooms/client')), '旧 src/refresh/rooms/client 目录已物理删除')
  check(WORK_ROUTE_TABLE_FIELD === 'workRouteTable', '宿主 WORK_ROUTE_TABLE_FIELD 与契约字段名一致')

  const assemblySrc = fs.readFileSync(path.join(ROOT, 'src/server/assembly.ts'), 'utf8')
  const webRoutesSrc = fs.readFileSync(path.join(ROOT, 'src/server/http/web-routes.ts'), 'utf8')
  const ticketsSvcSrc = fs.readFileSync(path.join(ROOT, 'src/server/services/tickets-service.ts'), 'utf8')
  check(assemblySrc.includes('createWorkRouteTableReadout') && assemblySrc.includes('readWorkRouteTable'),
    'Sidecar assembly.ts 已装配 createWorkRouteTableReadout 与 readWorkRouteTable')
  check(webRoutesSrc.includes("'/api/v1/tickets.workRoute'"),
    'Sidecar HTTP 路由暴露 /api/v1/tickets.workRoute')
  check(ticketsSvcSrc.includes('async workRoute(') && ticketsSvcSrc.includes('readWorkRouteTable('),
    'TicketsService.workRoute 经宿主 readWorkRouteTable 读取在办路线并支持 includeStale 过滤')

  const zh = L_PAGES.zh as Record<string, unknown>
  const en = L_PAGES.en as Record<string, unknown>
  const localeKeys = Object.keys(zh).filter((k) => k.indexOf('workRouteTable.') === 0)
  check(localeKeys.length >= 16 && localeKeys.every((k) => en[k] !== undefined),
    '中英词条各有一条、workRouteTable.* 键集合齐全（实得 ' + localeKeys.length + ' 条）')
  check(['workRouteTable.iconLabel', 'workRouteTable.iconTip', 'workRouteTable.idle'].every((k) => zh[k] !== undefined && en[k] !== undefined),
    '图标名、悬停说明、空等待这三句中英都有')
  check(zh['workRouteTable.col.time'] === '时间' && zh['workRouteTable.col.state'] === '状态',
    '中文表头保持短词（「时间 / 状态」）')
  check(en['workRouteTable.col.time'] === 'When' && en['workRouteTable.col.state'] === 'State',
    '英文表头保持短词（When / State）')
  check(['workRouteTable.tipTitle', 'workRouteTable.tipSession', 'workRouteTable.tipAction', 'workRouteTable.tipTime'].every((k) => zh[k] === undefined && en[k] === undefined),
    '旧四句冗余文字标签提示文案保持删除')

  if (total === 0) check(false, '一条断言都没跑')
}

main().then(function () {
  console.log('\n共 ' + total + ' 条断言')
  if (failed) { console.log('存在失败'); process.exit(1) }
  console.log('全部通过')
}).catch(function (e: any) {
  console.log('  FAIL 门禁自身抛错：' + String((e && e.stack) || e))
  process.exit(1)
})
