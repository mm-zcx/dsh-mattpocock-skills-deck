// tests/verify-1586-clone-wizard.ts —— 域 8 克隆向导门禁（规格 #1586 能力 8.16 / 票 #1756 的 T20）
// 门禁归属: src/shared/version-control/src/clone-options.ts
// 门禁归属: src/shared/version-control/src/clone-ticket.ts
// 门禁归属: src/host/versionControlClone.ts
// 门禁归属: src/shared/api-contract/vc-routes.ts
//
// 守什么：克隆向导走到「真克隆」这一层，三条票面口径一条都不能少：
//   1) 目标目录必须为空或不存在，非空/是文件/读不出来一律拒绝并给原因；
//   2) 深度、分支、子模块、离线四项可配，离线只接受本机路径与 .bundle，离线下本机路径硬链接只是警告；
//   3) 写动作走三段式（预检 /api/v1/vc.clone.check 签 120 秒票 → 凭票执行 /api/v1/vc.clone.write），
//      伪造票 / 过期票 / 换动作 / 目标变了四种情况零进程拒绝；同一 requestId 重放只执行一次；
//      真克隆交给 T05 长任务通道（取消后残留说明与清理入口来自那条通道与本页）。
// 注：原 D 组旧客户端 DOM 闭包（src/client/views/versionControl/vcClonePage.ts）随阶段四 #05 退役，由 #02/#04 原生 VC 测试接管。
// 断言：A 共享选项口径、B 票据与计划摘要、C 长任务 argv、
//   E 真宿主假路由（预检 → 凭票执行 → 清理）与 Sidecar 路由登记，F 共享层反证组（改坏一处必须变红）。
//
// 用法：node --import ./scripts/ts-hook.mts tests/verify-1586-clone-wizard.ts
const fs = require('fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { printGateResult } = require('./lib/gate-result.ts')
const { sourceText } = require('./lib/source-text.ts')
const { TRANSPILE_OPTIONS } = require('../scripts/lib/transpile-unit.mts')

const ROOT = path.resolve(__dirname, '..')
const GATE = 'verify-1586-clone-wizard'
const OID = 'a'.repeat(40)
const T0 = 1790000000000
const FAKE_ROOT = 'D:/假工作区/repo'
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const sharedUrl = (f) => pathToFileURL(path.join(ROOT, 'src', 'shared', 'version-control', 'src', f)).href
const settle = () => new Promise((r) => setTimeout(r, 60))
let total = 0
let failed = 0
function check(ok, msg) {
  total += 1
  if (ok) return
  failed += 1
  console.log('  FAIL ' + msg)
}
function mkTmp(tag) { return fs.mkdtempSync(path.join(os.tmpdir(), 'dsws1756-' + tag + '-')) }

const stripExports = (s) => s.replace(/^(\s*)export\s+/gm, '$1')
const toEvalJs = (code) => require('esbuild').transformSync(code, TRANSPILE_OPTIONS).code
function buildSharedClone(patch) {
  const raw = stripExports(sourceText('src/shared/version-control/src/clone-options.ts')) + '\n' +
    stripExports(sourceText('src/shared/version-control/src/clone-ticket.ts'))
  const patched = patch ? patch(raw) : raw
  const body = toEvalJs(patched) + '\nreturn { cloneOfflineProblem, cloneTargetProblem, cloneUrlProblem }\n'
  return { v: new Function(body)(), changed: patched !== raw }
}

// ---------- 假 subprocess / 假 git 路由（克隆只用到仓库确认、仓库根、origin、HEAD 与 clone 本体） ----------
const ROUTE = { origin: 'https://example.com/team/repo.git', verifyHead: false }
function afterPrefix(argv) {
  const i = argv.lastIndexOf('i18n.logOutputEncoding=UTF-8')
  return i < 0 ? null : argv.slice(i + 1)
}
function readerOf(text) {
  const all = String(text || '')
  return { readFrom(off) { if (off >= all.length) return { text: '', nextOffset: off, lossy: false }; return { text: all.slice(off), nextOffset: all.length, lossy: false } } }
}
function makeHostDeps(clock) {
  const spawns = []
  const logs = []
  let outbound = 0
  function makeHandle(hit) {
    let resolveDone
    const done = new Promise(function (r) { resolveDone = r })
    if (hit.pending !== true) resolveDone({ exitCode: hit.code === undefined ? 0 : hit.code, signal: null })
    return {
      done: done,
      collected: { stdout: readerOf(hit.stdout || ''), stderr: readerOf(hit.stderr || '') },
      stdin: { write() {}, end() {}, on() {} },
      terminate() { resolveDone({ exitCode: null, signal: 'SIGTERM' }) },
      finish(res) { resolveDone(res || { exitCode: 0, signal: null }) },
    }
  }
  function route(argv) {
    const a = afterPrefix(argv)
    if (!a) return { code: 1, stderr: '缺少固定前缀' }
    if (a[0] === 'rev-parse' && a.indexOf('--absolute-git-dir') >= 0) return { code: 0, stdout: FAKE_ROOT + '/.git\ntrue\nfalse\n' }
    if (a[0] === 'rev-parse' && a.indexOf('--show-toplevel') >= 0) return { code: 0, stdout: FAKE_ROOT + '\n' }
    if (a[0] === 'rev-parse' && a.indexOf('--verify') >= 0) return ROUTE.verifyHead ? { code: 0, stdout: OID + '\n' } : { code: 1, stdout: '', stderr: 'fatal: Needed a single revision\n' }
    if (a[0] === 'config' && a.indexOf('--get') >= 0) return { code: 0, stdout: ROUTE.origin + '\n' }
    if (a[0] === 'clone') return { code: 0, stdout: '', stderr: '', pending: true }
    return { code: 0, stdout: '' }
  }
  const deps = {
    subprocess: {
      spawn(req) {
        const hit = route(req.argv) || { code: 0, stdout: '' }
        const handle = makeHandle(hit)
        spawns.push({ argv: req.argv.slice(), cwd: req.cwd, stdio: req.stdio, handle: handle })
        return { done: handle.done, collected: handle.collected, terminate: handle.terminate }
      },
    },
    timer: { timeout(ms) { return new Promise(function (r) { setTimeout(r, Math.min(Number(ms) || 1, 20)) }) } },
    fs: {
      resolve: async function (p) { return p },
      readText: async function (p) { return fsp.readFile(p, 'utf8') },
      writeText: async function (p, text) { return fsp.writeFile(p, text, 'utf8') },
      mkdir: async function (p) { return fsp.mkdir(p, { recursive: true }) },
      exists: async function (p) { try { await fsp.access(p); return true } catch (e) { return false } },
      stat: async function (p) { return fsp.stat(p) },
      lstat: async function (p) { return fsp.lstat(p) },
      listDir: async function (p) { return fsp.readdir(p) },
    },
    getPlatform: async function () { return { resolveExecutable: async function () { return 'git' } } },
    DEFAULT_CWD: FAKE_ROOT,
    TIMEOUT_MS: 30000,
    gate: { noteOutbound() { outbound += 1 } },
    logCtx: { fire(level, event, fields) { logs.push({ level: level, event: event, fields: fields }) } },
    now: function () { return clock.t },
    getCacheDir: async function () { return clock.cacheDir },
  }
  return { deps: deps, spawns: spawns, logs: logs, outboundOf: function () { return outbound } }
}
// 只数真正起 git clone 的那几次进程（读仓库现状的进程不算）。
function cloneSpawns(spawns) {
  return spawns.filter(function (one) {
    const a = afterPrefix(one.argv)
    return !!a && a[0] === 'clone'
  })
}
// 把还在跑的假进程收尾，免得任务循环的定时器把门禁进程挂住。
function finishAll(spawns) {
  for (const one of spawns) { try { one.handle.finish({ exitCode: 0, signal: null }) } catch (e) {} }
}

async function main() {
  console.log('克隆向导门禁（#1756 T20：共享选项 + 票据与摘要 + 长任务 argv + 客户端 + 真宿主 + 反证）')
  const CO = await import(sharedUrl('clone-options.js'))
  const CT = await import(sharedUrl('clone-ticket.js'))
  const TP = await import(sharedUrl('task-protocol.js'))
  const hostMod = await import(pathToFileURL(path.join(ROOT, 'src', 'host', 'versionControl.js')).href)

  // ---- A 组：共享选项口径（clone-options.ts）----
  check(CO.CLONE_OPTIONS_SOURCE === 'src/shared/version-control/src/clone-options.ts', 'A1 选项口径文件报出自己的真源路径')
  check(CO.cloneIsLocalPath('./repo') === true && CO.cloneIsLocalPath('../repo') === true && CO.cloneIsLocalPath('/srv/repo') === true && CO.cloneIsLocalPath('D:\\srv\\repo') === true && CO.cloneIsLocalPath('file:///srv/repo') === true, 'A2 五种本机路径写法都认（相对 / 上级 / POSIX / 盘符 / file://）')
  check(CO.cloneIsLocalPath('https://example.com/a.git') === false && CO.cloneIsLocalPath('git@example.com:a.git') === false && CO.cloneIsLocalPath('ssh://example.com/a.git') === false, 'A3 远端地址不被误判成本机路径（离线模式会因此放行一个连不上的地址）')
  check(CO.cloneSourceKindOf('https://example.com/a.git') === 'remote' && CO.cloneSourceKindOf('/srv/repo') === 'local-path' && CO.cloneSourceKindOf('/srv/a.bundle') === 'bundle', 'A4 地址三种来源：远端 / 本机路径 / 离线包')
  const masked = CO.cloneMaskedUrl('https://user:secret@example.com/team/repo.git?token=abc123&x=1')
  check(masked.indexOf('secret') < 0 && masked.indexOf('abc123') < 0 && masked.indexOf('user:***@') > 0 && masked.indexOf('token=***') > 0, 'A5 地址里的账号口令与 token 一律掩码（实得 ' + masked + '）')
  check(CO.cloneDepthProblem('') === null && CO.cloneDepthProblem('3') === null && CO.cloneDepthProblem(3) === null, 'A6 深度留空或正整数放行')
  check(typeof CO.cloneDepthProblem(0) === 'string' && typeof CO.cloneDepthProblem('3.5') === 'string' && typeof CO.cloneDepthProblem(100001) === 'string', 'A7 深度 0 / 小数 / 超上限都给出人话原因')
  check(CO.cloneBranchProblem('') === null && CO.cloneBranchProblem('feature/x') === null && CO.cloneBranchProblem('-bad') !== null && CO.cloneBranchProblem('a..b') !== null && CO.cloneBranchProblem('a.lock') !== null, 'A8 分支名：空值放行、正常名放行、选项形与 git 禁用形状拒')
  check(CO.clonePathProblem('') !== null && CO.clonePathProblem('-x') !== null && CO.clonePathProblem('a/../b') !== null && CO.clonePathProblem('D:\\work\\clone') === null, 'A9 目标目录：空 / 选项形 / .. 段拒，盘符路径放行')
  const urlProblem = CO.cloneUrlProblem('') !== null && CO.cloneUrlProblem('--upload-pack=evil') !== null
  check(urlProblem && CO.cloneUrlProblem('https://example.com/a.git') === null, 'A10 地址形状：空与以短横线开头拒')
  check(CO.cloneDefaultDirOf('https://example.com/team/repo.git') === 'repo' && CO.cloneDefaultDirOf('/srv/a.bundle') === 'a' && CO.cloneDefaultDirOf('') === '', 'A11 从地址推缺省目录名（去 .git/.bundle 尾巴；推不出给空串）')
  const opt = CO.cloneOptionsOf({ depth: '3', branch: 'dev', recurseSubmodules: 'true', shallowSubmodules: true, offline: true })
  check(opt.ok === true && opt.options.depth === 3 && opt.options.branch === 'dev' && opt.options.recurseSubmodules === false, 'A12 选项收敛：深度数字化、字符串 true 不当真布尔（只认真正的 true）')
  const optNoDepth = CO.cloneOptionsOf({ shallowSubmodules: true })
  check(optNoDepth.ok === true && optNoDepth.options.shallowSubmodules === false, 'A13 浅克隆子模块缺深度时自动关掉（--shallow-submodules 要有 --depth 才有意义）')
  check(CO.cloneOptionsOf({ depth: 'x' }).ok === false && CO.cloneOptionsOf({ depth: 'x' }).reason === 'bad-depth', 'A14 坏深度带 reason bad-depth')
  check(CO.cloneOfflineProblem('https://example.com/a.git') !== null && CO.cloneOfflineProblem('/srv/repo') === null && CO.cloneOfflineProblem('/srv/a.bundle') === null, 'A15 离线模式拦远端地址、放行本机路径与离线包')
  check(typeof CO.cloneHardlinkNote('/srv/repo', { offline: true }) === 'string' && CO.cloneHardlinkNote('/srv/a.bundle', { offline: true }) === null && CO.cloneHardlinkNote('/srv/repo', { offline: false }) === null, 'A16 硬链接提示只在「离线 + 本机仓库」出现（警告不拦人）')

  // ---- B 组：票据与计划摘要（clone-ticket.ts）----
  check(CT.CLONE_TICKET_OPS.join(',') === 'start,cleanup' && CT.CLONE_CHECK_CONTRACT === 'version-control.clone-check' && CT.CLONE_CHECK_VERSION === 1, 'B1 票据动作两个、预检契约带名字与版本')
  check(CT.cloneTargetStateOk({ state: 'absent', entryCount: 0, entries: [] }) === true && CT.cloneTargetStateOk({ state: 'weird', entryCount: 0, entries: [] }) === false && CT.cloneTargetStateOk({ state: 'absent' }) === false, 'B2 目标现场形状：五种状态之一 + 条目数 + 条目清单')
  const plan = CT.clonePlanOf('start', { url: 'https://example.com/a.git', dir: 'repo', depth: '2', branch: 'dev', recurseSubmodules: true, shallowSubmodules: true })
  check(plan.ok === true && plan.plan.depth === 2 && plan.plan.branch === 'dev' && plan.plan.recurseSubmodules === true && plan.plan.shallowSubmodules === true, 'B3 计划规范化：深度数字化、两个子模块开关保持真布尔')
  const planBranch = CT.clonePlanOf('start', { url: 'u', dir: 'd', branch: '  ' })
  check(planBranch.ok === true && planBranch.plan.branch === null && planBranch.plan.depth === null, 'B4 计划规范化：空白分支与空深度统一成 null')
  check(CT.clonePlanOf('nope', {}).ok === false && CT.clonePlanOf('nope', {}).reason === 'bad-op', 'B5 未知动作拒签并给 reason')
  check(CT.cloneStableValue({ b: 1, a: 2 }) === CT.cloneStableValue({ a: 2, b: 1 }) && CT.cloneStableValue(undefined) === 'null', 'B6 稳定串与键顺序无关、undefined 当 null')
  const d1 = CT.clonePlanDigestInput({ op: 'start', url: 'u', dir: 'd' }, { state: 'absent', entryCount: 0, entries: [] })
  const d2 = CT.clonePlanDigestInput({ op: 'start', url: 'u', dir: 'd' }, { state: 'non-empty-dir', entryCount: 1, entries: ['x'] })
  check(d1 !== d2 && d1 === CT.clonePlanDigestInput({ dir: 'd', url: 'u', op: 'start' }, { state: 'absent', entryCount: 0, entries: [] }), 'B7 计划摘要：目标变非空就变、同口径重算不变')
  const summary = CT.cloneTargetSummaryOf({ path: '/x', state: 'non-empty-dir', entryCount: 12, entries: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'], sizeBytes: 5 })
  check(summary.entries.length === 8 && summary.truncated === true && summary.entryCount === 12 && summary.sizeBytes === 5, 'B8 目标摘要最多给 8 条文件名并标截断')
  check(CT.cloneTargetProblem({ state: 'absent' }) === null && CT.cloneTargetProblem({ state: 'empty-dir' }) === null && CT.cloneTargetProblem({ state: 'non-empty-dir' }) === 'target-not-empty' && CT.cloneTargetProblem({ state: 'file' }) === 'target-not-directory' && CT.cloneTargetProblem({ state: 'unreadable' }) === 'target-unreadable', 'B9 非空 / 文件 / 读不出来三种都给出原因标识符')
  check(CT.cloneCleanupProblem({ state: 'absent' }) === 'nothing-to-clean' && CT.cloneCleanupProblem({ state: 'non-empty-dir' }) === null && CT.cloneCleanupProblem({ state: 'empty-dir' }) === null && CT.cloneCleanupProblem({ state: 'file' }) === 'target-not-directory', 'B10 清理判据：不存在没什么可清、目录可清、文件不删')
  const taskArgs = CT.cloneTaskArgsOf({ url: 'u', dir: 'd', depth: 2, branch: 'dev', recurseSubmodules: true, shallowSubmodules: true, offline: true })
  check(taskArgs.url === 'u' && taskArgs.dir === 'd' && taskArgs.depth === 2 && taskArgs.branch === 'dev' && taskArgs.recurseSubmodules === true && taskArgs.shallowSubmodules === true && taskArgs.offline === undefined, 'B11 交给长任务通道的参数只挑认识的键（离线留在这个文件里判）')

  // ---- C 组：长任务 argv（克隆复用 T05 通道，三个开关只在不给/假时不出现）----
  const c1 = TP.taskArgsFor('clone', { url: 'https://example.com/a.git', dir: 'target', depth: 3, branch: 'dev', recurseSubmodules: true, shallowSubmodules: true })
  check(c1.ok === true && JSON.stringify(c1.args) === JSON.stringify(['clone', '--progress', '--depth', '3', '--branch', 'dev', '--shallow-submodules', '--recurse-submodules', 'https://example.com/a.git', 'target']), 'C1 克隆 argv 逐项独立、四个选项顺序固定（实得 ' + JSON.stringify(c1.args) + '）')
  const c2 = TP.taskArgsFor('clone', { url: 'https://example.com/a.git', dir: 'target' })
  check(c2.ok === true && JSON.stringify(c2.args) === JSON.stringify(['clone', '--progress', 'https://example.com/a.git', 'target']), 'C2 不给选项时 argv 与老调用方逐字一致（不凭空加开关）')
  check(TP.taskArgsFor('clone', { url: 'u', dir: 'd', shallowSubmodules: true }).ok === false, 'C3 浅克隆子模块缺深度提前给人话，不等 git 报错')
  check(TP.taskArgsFor('clone', { url: '-x', dir: 'd' }).ok === false && TP.taskArgsFor('clone', { url: 'u', dir: '-d' }).ok === false, 'C4 地址与目录以短横线开头被拒（防选项注入）')

  // ---- D 组旧客户端 DOM 闭包已随阶段四 #05 退役，此处改为校验 Sidecar 路由契约登记与服务装配 ----
  const vcRoutesSrc = read('src/shared/api-contract/vc-routes.ts')
  const vcServiceSrc = read('src/server/services/version-control-service.ts')
  const assemblySrc = read('src/server/assembly.ts')
  check(vcRoutesSrc.indexOf("'/api/v1/vc.clone.check': 'handleGitCloneCheck'") >= 0 && vcRoutesSrc.indexOf("'/api/v1/vc.clone.write': 'handleGitCloneWrite'") >= 0, 'D1 Sidecar 路由契约表登记克隆预检与凭票执行两条路由')
  check(vcServiceSrc.indexOf('VC_ROUTE_HANDLERS') >= 0 && assemblySrc.indexOf('createVersionControl(') >= 0, 'D2 Sidecar 服务层与唯一装配点接入克隆宿主实现')

  // ---- E 组：真宿主（假路由）----
  const cacheDir = mkTmp('cache')
  const clock = { t: T0, cacheDir: cacheDir }
  const run = makeHostDeps(clock)
  const vc = hostMod.createVersionControl(run.deps)
  check(typeof vc.handleGitCloneCheck === 'function' && typeof vc.handleGitCloneWrite === 'function', 'E1 宿主装配出预检与凭票执行两条电话')
  const repo = FAKE_ROOT
  const absent = path.join(mkTmp('absent'), 'not-yet')
  const empty = mkTmp('empty')
  const nonEmpty = mkTmp('nonempty')
  fs.writeFileSync(path.join(nonEmpty, 'leftover.txt'), 'half')
  const fileTarget = path.join(mkTmp('file'), 'a-file')
  fs.writeFileSync(fileTarget, 'x')

  const rAbsent = await vc.handleGitCloneCheck({ cwd: repo, op: 'start', url: 'https://example.com/team/repo.git', dir: absent })
  check(rAbsent.ok === true && rAbsent.contract === 'version-control.clone-check' && rAbsent.version === 1, 'E2 目标不存在：预检成功、回包带契约名与版本')
  check(rAbsent.decision && rAbsent.decision.verdict === 'allow' && rAbsent.confirmRequired === false, 'E3 目标不存在判 allow、不需要二次确认')
  check(!!rAbsent.ticket && rAbsent.ticket.op === 'start' && rAbsent.ticket.expiresAtMs - rAbsent.ticket.checkedAtMs === 120000, 'E4 签一张 120 秒的票（过期时刻减签票时刻恰好 120000）')
  check(rAbsent.scene && rAbsent.scene.target && rAbsent.scene.target.state === 'absent' && rAbsent.scene.options && rAbsent.scene.options.url === 'https://example.com/team/repo.git', 'E5 回包里带现场：目标状态与选项，界面才画得出「要克隆到哪里」')
  check(cloneSpawns(run.spawns).length === 0, 'E6 预检只是读现场，一个克隆进程都不起')
  const rEmpty = await vc.handleGitCloneCheck({ cwd: repo, op: 'start', url: 'https://example.com/team/repo.git', dir: empty })
  check(rEmpty.ok === true && rEmpty.scene.target.state === 'empty-dir' && !!rEmpty.ticket, 'E7 空目录可以克隆并签票')
  const rNonEmpty = await vc.handleGitCloneCheck({ cwd: repo, op: 'start', url: 'https://example.com/team/repo.git', dir: nonEmpty })
  check(rNonEmpty.ok === false && rNonEmpty.reason === 'target-not-empty' && rNonEmpty.error.kind === 'blocked' && !rNonEmpty.ticket, 'E8 非空目录直接拒绝并给原因，不静默往里塞')
  check(rNonEmpty.decision && rNonEmpty.decision.verdict === 'block' && rNonEmpty.scene && rNonEmpty.scene.target.entryCount === 1, 'E9 拒绝也回现场（列出占位文件），界面说得出为什么不能点')
  const rFile = await vc.handleGitCloneCheck({ cwd: repo, op: 'start', url: 'https://example.com/team/repo.git', dir: fileTarget })
  check(rFile.ok === false && rFile.reason === 'target-not-directory', 'E10 目标已经是文件时拒绝（不能当目录用）')
  const rBadUrl = await vc.handleGitCloneCheck({ cwd: repo, op: 'start', url: '--upload-pack=evil', dir: absent + '2' })
  check(rBadUrl.ok === false && rBadUrl.reason === 'bad-url' && rBadUrl.error.kind === 'args', 'E11 地址以短横线开头被拦（防选项注入）')
  const rBadDepth = await vc.handleGitCloneCheck({ cwd: repo, op: 'start', url: 'https://example.com/team/repo.git', dir: absent + '3', depth: 0 })
  check(rBadDepth.ok === false && rBadDepth.reason === 'bad-depth', 'E12 坏深度在预检就拦，不在执行时才报错')
  const rOfflineRemote = await vc.handleGitCloneCheck({ cwd: repo, op: 'start', url: 'https://example.com/team/repo.git', dir: absent + '4', offline: true })
  check(rOfflineRemote.ok === false && rOfflineRemote.reason === 'offline-remote', 'E13 离线模式拦远端地址（不装作能连）')
  const localSrc = path.join(mkTmp('localsrc'), 'repo')
  const offlineLocal = await vc.handleGitCloneCheck({ cwd: repo, op: 'start', url: localSrc, dir: absent + '5', offline: true })
  check(offlineLocal.ok === true && offlineLocal.decision.verdict === 'warn' && offlineLocal.decision.reasons[0] === 'hardlink-source' && offlineLocal.confirmRequired === true, 'E14 离线克隆本机仓库只警告硬链接风险并要求确认（警告不拦人）')
  check(offlineLocal.decision.notes && offlineLocal.decision.notes[0].indexOf('硬链接') >= 0, 'E15 警告里说清硬链接的后果（源仓库删改后这份可能读不出来）')

  // 凭票执行：成功一次只起一个 clone 进程
  const beforeClone = cloneSpawns(run.spawns).length
  const rStart = await vc.handleGitCloneWrite({ cwd: repo, ticketId: rAbsent.ticket.id, requestId: 'rq-clone-1', op: 'start' })
  const started = cloneSpawns(run.spawns).length === beforeClone + 1
  check(rStart.ok === true && !!rStart.task && rStart.task.state === 'running' && !!rStart.taskId, 'E16 凭票执行把克隆交给长任务通道，回在途任务与任务号')
  check(started, 'E17 成功执行一次只起一个克隆进程')
  const cloneReq = cloneSpawns(run.spawns)[beforeClone]
  const cloneArgv = afterPrefix(cloneReq.argv)
  check(cloneArgv[0] === 'clone' && cloneArgv.indexOf('--progress') > 0 && cloneArgv.indexOf('https://example.com/team/repo.git') > 0 && cloneArgv.indexOf(absent) > 0, 'E18 克隆进程的 argv 含子命令、进度开关、地址与目标目录')
  check(cloneArgv.indexOf('--depth') < 0 && cloneArgv.indexOf('--recurse-submodules') < 0, 'E19 没给选项时 argv 里不凭空出现深度与子模块开关')
  const rReplay = await vc.handleGitCloneWrite({ cwd: repo, ticketId: rAbsent.ticket.id, requestId: 'rq-clone-1', op: 'start' })
  check(rReplay.ok === true && rReplay.reused === true && cloneSpawns(run.spawns).length === beforeClone + 1, 'E20 同一 requestId 重放回上次结果、不重复起进程')
  const pendingHandle = cloneReq.handle
  pendingHandle.finish({ exitCode: 0, signal: null })
  await settle()
  const q1 = await vc.handleGitTaskQuery({})
  const doneTask = q1.ok === true ? q1.tasks.filter(function (one) { return one.taskId === rStart.taskId })[0] : null
  check(doneTask && doneTask.state === 'done' && doneTask.conclusion === 'succeeded', 'E21 进程正常结束后任务记录收尾为成功（四条结论口径来自长任务通道）')

  // 伪造票 / 过期票 / 换动作 / 目标变了：四种都零进程
  const beforeReject = cloneSpawns(run.spawns).length
  const rForged = await vc.handleGitCloneWrite({ cwd: repo, ticketId: 'clone-forged-1', requestId: 'rq-forged', op: 'start' })
  check(rForged.ok === false && rForged.reason === 'ticket-missing', 'E22 伪造票号被拒（ticket-missing）')
  const rMismatch = await vc.handleGitCloneWrite({ cwd: repo, ticketId: rEmpty.ticket.id, requestId: 'rq-mismatch', op: 'cleanup', dir: empty })
  check(rMismatch.ok === false && rMismatch.reason === 'ticket-op-mismatch' && rMismatch.error.kind === 'args', 'E23 拿开始克隆的票去做清理，动作不符被拒')
  const rExpiredCheck = await vc.handleGitCloneCheck({ cwd: repo, op: 'start', url: 'https://example.com/team/repo.git', dir: absent + '6' })
  clock.t = T0 + 120001
  const rExpired = await vc.handleGitCloneWrite({ cwd: repo, ticketId: rExpiredCheck.ticket.id, requestId: 'rq-expired', op: 'start' })
  check(rExpired.ok === false && rExpired.reason === 'ticket-expired' && rExpired.error.kind === 'blocked', 'E24 过期票被拒（预检后超过 120 秒）')
  clock.t = T0
  const changedDir = absent + '7'
  const rChangedCheck = await vc.handleGitCloneCheck({ cwd: repo, op: 'start', url: 'https://example.com/team/repo.git', dir: changedDir })
  fs.mkdirSync(changedDir)
  fs.writeFileSync(path.join(changedDir, 'raced.txt'), 'x')
  const rChanged = await vc.handleGitCloneWrite({ cwd: repo, ticketId: rChangedCheck.ticket.id, requestId: 'rq-changed', op: 'start' })
  check(rChanged.ok === false && rChanged.reason === 'target-changed' && rChanged.error.kind === 'blocked', 'E25 预检后目标被别人建起来判 target-changed（执行前重算现场）')
  check(cloneSpawns(run.spawns).length === beforeReject, 'E26 四种拒绝路径全是零进程（一个克隆都没起）')

  // 需要确认的票：没确认不动手，确认了才执行
  const beforeConfirm = cloneSpawns(run.spawns).length
  const rNeedConfirm = await vc.handleGitCloneWrite({ cwd: repo, ticketId: offlineLocal.ticket.id, requestId: 'rq-confirm-1', op: 'start' })
  check(rNeedConfirm.ok === false && rNeedConfirm.error.kind === 'need-confirm' && rNeedConfirm.reason === 'need-confirm', 'E27 硬链接警告票没确认时回 need-confirm（界面画确认卡）')
  check(cloneSpawns(run.spawns).length === beforeConfirm, 'E28 需要确认的这一步同样零进程')
  const rConfirmed = await vc.handleGitCloneWrite({ cwd: repo, ticketId: offlineLocal.ticket.id, requestId: 'rq-confirm-2', op: 'start', confirmed: true })
  check(rConfirmed.ok === true && !!rConfirmed.task && cloneSpawns(run.spawns).length === beforeConfirm + 1, 'E29 确认之后才凭票起克隆')
  if (cloneSpawns(run.spawns)[beforeConfirm]) cloneSpawns(run.spawns)[beforeConfirm].handle.finish({ exitCode: 0, signal: null })

  // 取消：取消后残留说明来自长任务通道，清理入口走 cleanup 两段式
  const cancelDir = absent + '8'
  const rCancelCheck = await vc.handleGitCloneCheck({ cwd: repo, op: 'start', url: 'https://example.com/team/repo.git', dir: cancelDir })
  const rCancelStart = await vc.handleGitCloneWrite({ cwd: repo, ticketId: rCancelCheck.ticket.id, requestId: 'rq-cancel', op: 'start' })
  check(rCancelStart.ok === true && rCancelStart.task.state === 'running', 'E30 取消场景：克隆任务在途')
  const beforeCancelSpawns = cloneSpawns(run.spawns).length
  const rCancelled = await vc.handleGitTaskCancel({ taskId: rCancelStart.taskId })
  await settle()
  check(rCancelled.ok === true && rCancelled.task && rCancelled.task.conclusion === 'cancelled' && String(rCancelled.task.residual || '').length > 0, 'E31 取消后任务如实收尾并给残留说明')
  check(cloneSpawns(run.spawns).length === beforeCancelSpawns, 'E32 取消不再新起进程')
  const rCleanAbsent = await vc.handleGitCloneCheck({ cwd: repo, op: 'cleanup', dir: absent + '9' })
  check(rCleanAbsent.ok === false && rCleanAbsent.reason === 'nothing-to-clean', 'E33 要清理的目录不存在时明说没什么可清')
  const stray = mkTmp('stray')
  const rCleanUnregistered = await vc.handleGitCloneCheck({ cwd: repo, op: 'cleanup', dir: stray })
  check(rCleanUnregistered.ok === false && rCleanUnregistered.reason === 'cleanup-unregistered', 'E34 只清理本次会话登记过的克隆目标（别的目录不动）')
  const rCleanRegistered = await vc.handleGitCloneCheck({ cwd: repo, op: 'cleanup', dir: empty })
  check(rCleanRegistered.ok === true && rCleanRegistered.confirmRequired === true && !!rCleanRegistered.ticket, 'E35 登记过的残留目录可以清理，删之前要确认')
  const rCleanNoConfirm = await vc.handleGitCloneWrite({ cwd: repo, ticketId: rCleanRegistered.ticket.id, requestId: 'rq-clean-1', op: 'cleanup' })
  check(rCleanNoConfirm.ok === false && rCleanNoConfirm.error.kind === 'need-confirm', 'E36 清理同样要确认，没确认不动手')
  const rCleanDone = await vc.handleGitCloneWrite({ cwd: repo, ticketId: rCleanRegistered.ticket.id, requestId: 'rq-clean-2', op: 'cleanup', confirmed: true })
  check(rCleanDone.ok === true && rCleanDone.op === 'cleanup' && rCleanDone.removed === true, 'E37 确认后删掉残留目录，回包如实说删除完成')
  check(fs.existsSync(empty) === false, 'E38 残留目录真的被删掉了（不是只回了一句「已清理」）')
  ROUTE.verifyHead = true
  const completeDir = mkTmp('complete')
  await vc.handleGitCloneCheck({ cwd: repo, op: 'start', url: 'https://example.com/team/repo.git', dir: completeDir })
  const rLooksComplete = await vc.handleGitCloneCheck({ cwd: repo, op: 'cleanup', dir: completeDir })
  ROUTE.verifyHead = false
  check(rLooksComplete.ok === false && rLooksComplete.reason === 'target-looks-complete', 'E39 目录里已经有能解析出 HEAD 的仓库时不当残留删')
  check(run.logs.some(function (one) { return one.event === 'host.call' && one.fields && one.fields.method === 'wf.gitCloneCheck' }), 'E40 预检电话记 host.call（与其余电话同口径）')
  check(run.logs.some(function (one) { return one.event === 'host.call' && one.fields && one.fields.method === 'wf.gitCloneWrite' }), 'E41 凭票执行电话也记 host.call')
  finishAll(run.spawns)

  // ---- F 组：共享层反证组（把一处改坏，必须变红）----
  const badOffline = buildSharedClone(function (s) { return s.replace("return '离线模式只接受本机路径或 .bundle 离线包；要克隆远端地址请先联网'", "return null") })
  check(badOffline.changed && CO.cloneOfflineProblem('https://example.com/a.git') !== null && badOffline.v.cloneOfflineProblem('https://example.com/a.git') === null, 'F1 反证：把离线模式拦截分支改坏，远端地址被放行——A15 判据当场判红')
  const badTarget = buildSharedClone(function (s) { return s.replace("if (state === 'non-empty-dir') return 'target-not-empty'", "if (state === 'non-empty-dir') return null") })
  check(badTarget.changed && CT.cloneTargetProblem({ state: 'non-empty-dir' }) === 'target-not-empty' && badTarget.v.cloneTargetProblem({ state: 'non-empty-dir' }) === null, 'F2 反证：把非空目录拦截分支改坏，非空目录被放行——B9 判据当场判红')
  const badUrl = buildSharedClone(function (s) { return s.replace("if (s.charAt(0) === '-') return '地址不能以短横线开头'", "if (false) return 'x'") })
  check(badUrl.changed && CO.cloneUrlProblem('--upload-pack=evil') !== null && badUrl.v.cloneUrlProblem('--upload-pack=evil') === null, 'F3 反证：把选项注入拦截改坏，短横线地址被放行——A10 判据当场判红')

  console.log('克隆向导：' + total + ' 条断言，失败 ' + failed + ' 条')
  printGateResult(GATE, total, failed > 0 ? 1 : 0)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch(function (e) {
  console.error('门禁自身抛错：' + ((e && e.stack) || e))
  process.exit(1)
})
