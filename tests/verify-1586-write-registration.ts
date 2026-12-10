// 门禁归属: src/host/versionControlWrite.ts
// verify-1586-write-registration.ts —— 写命令七个登记点门禁（规格 #1586 之 T06 #1741）。
//
// 守的东西：一条写命令要真的能用，光有处理逻辑不够，还必须在多个地方同时登记上。
// 老流程（暂存 / 提交 / 拉取 / 推送 / 抓取）的登记点固定七处：
//   ① 操作枚举（共享核心的 WriteOp / Operation 联合类型）
//   ② 判定分支（rules.judge 的 switch，漏了会永远落到 unknown-operation）
//   ③ 检查白名单（预检只放行登记过的动作）
//   ④ 写处理函数（执行层真的有这个函数，并且被装配返回出去）
//   ⑤ 宿主注册（harness.handle 的 'wf.gitXxx' 电话名）
//   ⑥ 电话表（界面层 op 名 → 电话名的对照表）
//   ⑦ 超时配置（中央 YAML 里这条命令的单条超时，以及执行层真的引用了它）
//
// 27 票新增的写动作族换了形状：一族一套预检 / 执行路由，动作表与白名单搬到共享层，
// 所以逐族断言四件事（阶段四起真源迁移到 Sidecar 契约与服务装配）：
//   · 预检路由与执行路由都在 src/shared/api-contract/vc-routes.ts 映射对应 handleGit*；
//   · 宿主装配与 *Mount / versionControl.ts 存在对应 handleGit* 方法与 loggedPhone 接线；
//   · 白名单 / 理由表在预检源码里真的被引用，且共享动作表里登记着这一族的动作；
//   · 这一族的超时配置能在 config/timeouts.yaml 里找到。
// 族清单按源码里实际存在的写动作取，不硬凑：只有读电话的族不进表；一条路由服务多个族的，
// 由对应族各自认领它自己那一处挂载点。
//
// 反证至少四条（改一条契约路由映射 / 改一处宿主挂载日志接线 / 少一个超时键 / 改一处白名单），
// 每条只改一份副本、只期望一条缺，改完的副本跑同一个判据必须报红——判据太松时这几条会先红。
// 路由总数不写死旧宿主行数：从 src/shared/api-contract/vc-routes.ts 数出 69 条 /api/v1/vc.* 映射，
// 并核对它与 versionControlService / assembly 的接线及本表登记的所有写族路由完全覆盖。
// 本文件是 CommonJS：判据工具用 require 取 .ts 需要钩子，跑法见文件末尾注释。
const fs = require('fs')
const path = require('path')
const { printGateResult } = require('./lib/gate-result.ts')

const ROOT = path.resolve(__dirname, '..')
const GATE = 'verify-1586-write-registration'
let failed = false
let total = 0
const check = (ok, msg) => { total += 1; if (!ok) failed = true; console.log((ok ? '  PASS ' : '  FAIL ') + msg) }

const cache = new Map()
function read(rel) {
  if (!cache.has(rel)) cache.set(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8'))
  return cache.get(rel)
}
const shortName = (rel) => rel.split('/').pop()

/** 老流程的七个登记点：这一片只读源码文本，按「登记点 × 期望记号」逐项查在不在。 */
const SOURCES = {
  ports: read('src/shared/version-control/src/ports.ts'),
  rules: read('src/shared/version-control/src/rules.ts'),
  check: read('src/host/versionControlCheck.ts'),
  write: read('src/host/versionControlWrite.ts'),
  vcRoutes: read('src/shared/api-contract/vc-routes.ts'),
  vcService: read('src/server/services/version-control-service.ts'),
  assembly: read('src/server/assembly.ts'),
  webRoutes: read('src/server/http/web-routes.ts'),
  yaml: read('config/timeouts.yaml'),
}
const POINTS = [
  { point: '① 操作枚举', file: 'ports', tokens: ["export type WriteOp = 'commit' | 'pull' | 'push' | 'fetch'"] },
  { point: '② 判定分支', file: 'rules', tokens: ["case 'stage':", "case 'commit':", "case 'pull':", "case 'push':", "case 'fetch':", "'unknown-operation'"] },
  { point: '③ 检查白名单', file: 'check', tokens: ["op !== 'commit'", "op !== 'pull'", "op !== 'push'", "op !== 'fetch'"] },
  { point: '④ 写处理函数', file: 'write', tokens: ['handleGitStage: handleGitStage', 'handleGitUnstage: handleGitUnstage', 'handleGitCommit: handleGitCommit', 'handleGitPull: handleGitPull', 'handleGitFetch: handleGitFetch', 'handleGitPush: handleGitPush'] },
  { point: '⑤ 契约路由注册', file: 'vcRoutes', tokens: ["'/api/v1/vc.write.check': 'handleGitWriteCheck'", "'/api/v1/vc.stage': 'handleGitStage'", "'/api/v1/vc.unstage': 'handleGitUnstage'", "'/api/v1/vc.commit': 'handleGitCommit'", "'/api/v1/vc.pull': 'handleGitPull'", "'/api/v1/vc.fetch': 'handleGitFetch'", "'/api/v1/vc.push': 'handleGitPush'"] },
  { point: '⑥ Sidecar 服务与装配接线', file: 'vcService', tokens: ['VC_ROUTE_HANDLERS', 'assembly.getVersionControl()'] },
  { point: '⑥b Sidecar 单例装配', file: 'assembly', tokens: ['createVersionControl(versionControlDeps)', 'getVersionControl'] },
  { point: '⑥c Web 路由分发', file: 'webRoutes', tokens: ['buildVcDispatcherEntries', 'VC_ROUTES'] },
  { point: '⑦ 超时配置', file: 'yaml', tokens: ['vcRunTimeoutMs:', 'vcCheckCallBudgetMs:', 'vcAddTimeoutMs:', 'vcCommitTimeoutMs:', 'vcPullTimeoutMs:', 'vcPushTimeoutMs:', 'vcFetchTimeoutMs:'] },
  { point: '⑦ 超时接线', file: 'write', tokens: ['ADD_TIMEOUT_MS', 'COMMIT_TIMEOUT_MS', 'PULL_TIMEOUT_MS', 'PUSH_TIMEOUT_MS', 'FETCH_TIMEOUT_MS'] },
]

/**
 * 27 票新增写动作族。每族字段：
 *   name     族名（与人看的页面名一致）
 *   check    预检电话；没有预检的族写 null（远端写动作由各自处理函数直接校验）
 *   exec     执行电话（凭票执行 / 长任务入口）
 *   guard    [预检源码, 白名单或理由表记号]：记号取「少了它这一族就会收下未知动作」的那一句
 *   ops      [共享动作表源码, 表名, 代表动作]：共享层必须还登记着这些动作
 *   timeouts YAML 里的超时键（只断言键存在；整趟预算与单条超时的算法在各族自己的门禁里）
 *   clients  [客户端源码, 该文件里必须出现的电话名]
 * 电话名一律用源码里的字面量（含引号），防止「拼字符串拼出旧名」也能蒙混过关。
 */
const FAMILIES = [
  {
    name: '提交页',
    check: ['/api/v1/vc.write.check', 'handleGitWriteCheck'],
    exec: [['/api/v1/vc.commit', 'handleGitCommit']],
    guard: ['src/host/versionControlCheck.ts', "op !== 'commit'"],
    ops: ['src/shared/version-control/src/rules.ts', "case 'commit':", ["case 'pull':"]],
    timeouts: ['vcCommitTimeoutMs', 'vcAddTimeoutMs'],
    mounts: [['src/host/versionControlCommitFormMount.ts', ['wf.gitCommitForm']]],
  },
  {
    name: '改动页',
    check: ['/api/v1/vc.changes.check', 'handleGitChangesCheck'],
    exec: [['/api/v1/vc.changes.write', 'handleGitChangesWrite']],
    guard: ['src/host/versionControlChangesCheck.ts', 'changesOpMetaOf(op)'],
    ops: ['src/shared/version-control/src/changes-protocol.ts', 'export const CHANGES_WRITE_OPS', ["'stage-file'", "'discard-all'"]],
    timeouts: ['vcChangesReadTimeoutMs', 'vcChangesWriteTimeoutMs'],
    mounts: [['src/host/versionControlChangesMount.ts', ['wf.gitChangesCheck', 'wf.gitChangesWrite']]],
  },
  {
    name: '分支与标签',
    check: ['/api/v1/vc.branch.check', 'handleGitBranchCheck'],
    exec: [['/api/v1/vc.branch.write', 'handleGitBranchWrite']],
    guard: ['src/host/versionControlBranchCheck.ts', 'branchPlanOf(String(a.op'],
    ops: ['src/shared/version-control/src/branch-ticket.ts', 'export const BRANCH_TICKET_OPS', ["'switch'", "'tag-create'"]],
    timeouts: ['vcBranchReadTimeoutMs', 'vcBranchWriteTimeoutMs'],
    mounts: [['src/host/versionControlBranchMount.ts', ['wf.gitBranches', 'wf.gitBranchCheck', 'wf.gitBranchWrite']]],
  },
  {
    name: '工作树',
    check: ['/api/v1/vc.worktree.check', 'handleGitWorktreeCheck'],
    exec: [['/api/v1/vc.worktree.run', 'handleGitWorktreeRun']],
    guard: ['src/host/versionControlWorktrees.ts', "if (!action) return fail('bad-op'"],
    ops: ['src/shared/version-control/src/worktree-ops.ts', 'export const WORKTREE_ACTIONS', ["'add'", "'remove'"]],
    timeouts: ['vcWorktreeOpTimeoutMs'],
    mounts: [['src/host/versionControlWorktreesMount.ts', ['wf.gitWorktreeCheck', 'wf.gitWorktreeRun']]],
  },
  {
    name: '贮藏',
    check: ['/api/v1/vc.stash.check', 'handleGitStashCheck'],
    exec: [['/api/v1/vc.stash.write', 'handleGitStash']],
    guard: ['src/host/versionControlStash.ts', 'stashOpOf(op)'],
    ops: ['src/shared/version-control/src/stash-rules.ts', 'export const STASH_OPS', ["'push'", "'drop'"]],
    timeouts: ['vcRunTimeoutMs'],
    mounts: [['src/host/versionControl.ts', ['handleGitStashCheck', 'handleGitStash']]],
  },
  {
    name: '同步',
    check: ['/api/v1/vc.sync.check', 'handleGitSyncCheck'],
    exec: [['/api/v1/vc.sync.write', 'handleGitSyncWrite']],
    guard: ['src/host/versionControlSyncCheck.ts', 'syncActionOf(a.action)'],
    ops: ['src/shared/version-control/src/sync-actions.ts', 'export const SYNC_ACTIONS', ["'pull-rebase'", "'force-push'"]],
    timeouts: ['vcBranchReadTimeoutMs', 'vcPullTimeoutMs', 'vcPushTimeoutMs'],
    mounts: [['src/host/versionControlSyncMount.ts', ['wf.gitSyncCheck', 'wf.gitSyncWrite']]],
  },
  {
    name: '冲突',
    check: ['/api/v1/vc.conflict.check', 'handleGitConflictCheck'],
    exec: [['/api/v1/vc.conflict.write', 'handleGitConflictWrite']],
    guard: ['src/host/versionControlConflictCheck.ts', 'conflictOpMetaOf(op)'],
    ops: ['src/shared/version-control/src/conflict-ops.ts', 'export const CONFLICT_WRITE_OPS', ["'merge'", "'take-side'"]],
    timeouts: ['vcConflictReadTimeoutMs', 'vcConflictWriteTimeoutMs'],
    mounts: [['src/host/versionControlConflictMount.ts', ['wf.gitConflicts', 'wf.gitConflictCheck', 'wf.gitConflictWrite']]],
  },
  {
    name: '撤销',
    check: ['/api/v1/vc.undo.check', 'handleGitUndoCheck'],
    exec: [['/api/v1/vc.undo.write', 'handleGitUndoWrite']],
    guard: ['src/host/versionControlUndoCheck.ts', 'undoOpOf(op)'],
    ops: ['src/shared/version-control/src/undo-ops.ts', 'export const UNDO_OPS', ["'reset-hard'", "'cherry-pick'"]],
    timeouts: ['vcUndoReadTimeoutMs', 'vcUndoWriteTimeoutMs'],
    mounts: [['src/host/versionControlUndoMount.ts', ['wf.gitUndoCheck', 'wf.gitUndoWrite']]],
  },
  {
    name: '变基',
    check: ['/api/v1/vc.rebase.check', 'handleGitRebaseCheck'],
    exec: [['/api/v1/vc.rebase.write', 'handleGitRebaseWrite']],
    guard: ['src/host/versionControlRebaseCheck.ts', 'rebaseOpMetaOf(op)'],
    ops: ['src/shared/version-control/src/rebase-ops.ts', 'export const REBASE_WRITE_OPS', ["'rebase-todo'", "'rebase-onto'"]],
    timeouts: ['vcRebaseReadTimeoutMs', 'vcRebaseWriteTimeoutMs'],
    mounts: [['src/host/versionControlRebaseMount.ts', ['wf.gitRebaseRead', 'wf.gitRebaseCheck', 'wf.gitRebaseWrite']]],
  },
  {
    name: '全库重写',
    check: ['/api/v1/vc.rewrite.check', 'handleGitRewriteCheck'],
    exec: [['/api/v1/vc.rewrite.run', 'handleGitRewriteRun']],
    guard: ['src/host/versionControlRewriteCheck.ts', 'rewriteFormProblem(plan.form, plan)'],
    ops: ['src/shared/version-control/src/rewrite-ops.ts', 'export const REWRITE_FORMS', ["'remove-paths'", "'replace-text'"]],
    timeouts: ['vcRewriteReadTimeoutMs', 'vcRewriteWriteTimeoutMs'],
    mounts: [['src/host/versionControlRewriteMount.ts', ['wf.gitRewritePreview', 'wf.gitRewriteCheck', 'wf.gitRewriteRun']]],
  },
  {
    name: '维护',
    check: ['/api/v1/vc.maintenance.check', 'handleGitMaintenanceCheck'],
    exec: [['/api/v1/vc.maintenance.write', 'handleGitMaintenanceWrite']],
    guard: ['src/host/versionControlMaintenanceCheck.ts', 'maintenanceWriteOpOf(op)'],
    ops: ['src/shared/version-control/src/maintenance-ops.ts', 'export const MAINTENANCE_OPS', ["'prune'", "'gc'"]],
    timeouts: ['vcMaintenanceReadTimeoutMs', 'vcMaintenanceWriteTimeoutMs'],
    mounts: [['src/host/versionControlMaintenanceMount.ts', ['wf.gitMaintenanceRead', 'wf.gitMaintenanceCheck', 'wf.gitMaintenanceWrite']]],
  },
  {
    name: '子模块',
    check: ['/api/v1/vc.submodule.check', 'handleGitSubmoduleCheck'],
    exec: [['/api/v1/vc.submodule.write', 'handleGitSubmoduleWrite'], ['/api/v1/vc.submodule.task', 'handleGitSubmoduleTask']],
    guard: ['src/host/versionControlSubmodulesCheck.ts', "if (!menu) return fail('invalid', 'unknown-action'"],
    ops: ['src/shared/version-control/src/submodule-ops.ts', 'export const SUBMODULE_WRITE_OPS', ["'set-url'", "'deinit'"]],
    timeouts: ['vcSubmoduleReadTimeoutMs', 'vcSubmoduleWriteTimeoutMs'],
    mounts: [['src/host/versionControlSubmodulesMount.ts', ['wf.gitSubmodules', 'wf.gitSubmoduleCheck', 'wf.gitSubmoduleWrite', 'wf.gitSubmoduleTask']]],
  },
  {
    name: '克隆向导',
    check: ['/api/v1/vc.clone.check', 'handleGitCloneCheck'],
    exec: [['/api/v1/vc.clone.write', 'handleGitCloneWrite']],
    guard: ['src/host/versionControlClone.ts', "['start', 'cleanup'].indexOf(op)"],
    timeouts: ['vcCloneReadTimeoutMs', 'vcCloneWriteTimeoutMs'],
    mounts: [['src/host/versionControl.ts', ['handleGitCloneCheck', 'handleGitCloneWrite']]],
  },
  {
    name: '迁移与备份',
    check: ['/api/v1/vc.migrate.check', 'handleGitMigrateCheck'],
    exec: [['/api/v1/vc.migrate.write', 'handleGitMigrateWrite']],
    guard: ['src/host/versionControlMigrateCheck.ts', 'migrateActionOf(args && args.action)'],
    ops: ['src/shared/version-control/src/migrate-actions.ts', 'export const MIGRATE_ACTIONS', ["'bundle-create'", "'fast-import'"]],
    timeouts: ['vcBranchReadTimeoutMs', 'vcRunTimeoutMs'],
    mounts: [['src/host/versionControlMigrateMount.ts', ['wf.gitMigrateCheck', 'wf.gitMigrateWrite']]],
  },
  {
    name: '配置与钩子',
    check: ['/api/v1/vc.config.check', 'handleGitConfigCheck'],
    exec: [['/api/v1/vc.config.write', 'handleGitConfigWrite']],
    guard: ['src/host/versionControlConfig.ts', 'CONFIG_WRITE_OPS.indexOf(op)'],
    ops: ['src/shared/version-control/src/config-rules.ts', 'export const CONFIG_WRITE_OPS', ["'config-set'", "'hook-run'"]],
    timeouts: ['vcConfigReadTimeoutMs', 'vcConfigWriteTimeoutMs', 'vcHookRunTimeoutMs'],
    mounts: [['src/host/versionControlConfigMount.ts', ['wf.gitConfigRead', 'wf.gitConfigCheck', 'wf.gitConfigWrite']]],
  },
  {
    name: '诊断',
    check: ['/api/v1/vc.diagnostics.check', 'handleGitDiagnosticsCheck'],
    exec: [['/api/v1/vc.diagnostics.write', 'handleGitDiagnosticsWrite']],
    guard: ['src/host/versionControlDiagnosticsCheck.ts', 'diagnosticsWritePlanOf(op, a)'],
    ops: ['src/shared/version-control/src/diagnostics-commands.ts', 'export const DIAGNOSTICS_WRITE_OPS', ["'bisect-start'", "'replace-create'"]],
    timeouts: ['vcDiagnosticsReadTimeoutMs', 'vcDiagnosticsWriteTimeoutMs'],
    mounts: [['src/host/versionControlDiagnosticsMount.ts', ['wf.gitDiagnosticsRead', 'wf.gitDiagnosticsCheck', 'wf.gitDiagnosticsWrite']]],
  },
  {
    name: '远端',
    check: ['/api/v1/vc.remote.check', 'handleGitRemoteCheck'],
    exec: [
      ['/api/v1/vc.remote.add', 'handleGitRemoteAdd'],
      ['/api/v1/vc.remote.rename', 'handleGitRemoteRename'],
      ['/api/v1/vc.remote.remove', 'handleGitRemoteRemove'],
      ['/api/v1/vc.remote.setUrl', 'handleGitRemoteSetUrl'],
      ['/api/v1/vc.remote.online', 'handleGitRemoteOnline'],
    ],
    guard: ['src/host/versionControlRemoteCheck.ts', 'remoteWriteActionOf('],
    ops: ['src/shared/version-control/src/remote.ts', 'export const REMOTE_WRITE_ACTIONS', ["'add'", "'rename'"]],
    timeouts: ['vcRemoteTimeoutMs', 'vcRemoteOnlineTimeoutMs', 'vcRemoteWriteTimeoutMs'],
    mounts: [['src/host/versionControlRemote.ts', ['handleGitRemoteList', 'handleGitRemoteCheck', 'handleGitRemoteAdd', 'handleGitRemoteRename', 'handleGitRemoteRemove', 'handleGitRemoteSetUrl', 'handleGitRemoteOnline']]],
  },
  {
    name: '平台段',
    check: ['/api/v1/vc.platform.check', 'handleGitPlatformCheck'],
    exec: [
      ['/api/v1/vc.platform.run', 'handleGitPlatformRun'],
      ['/api/v1/vc.platform.requestPull', 'handleGitRequestPull'],
      ['/api/v1/vc.platform.patchFiles', 'handleGitPatchFiles'],
    ],
    guard: ['src/host/versionControlPlatform.ts', 'taskArgsFor(VC_PLATFORM_PATCH_OP'],
    timeouts: ['vcRunTimeoutMs'],
    mounts: [['src/host/versionControlPlatformMount.ts', ['wf.gitPlatformCheck', 'wf.gitPlatformRun', 'wf.gitPlatformRead', 'wf.gitRequestPull', 'wf.gitPatchFiles']]],
  },
]

/**
 * 判据本体：给一族源码，回每一小项的对错与说明。
 * over 只在反证里用：它带着「被改坏的那一份副本」，其余文件照常从磁盘读，
 * 这样反证与正式判据跑的是同一段逻辑，不会出现「反证过了、真判据另有一套」。
 */
function familyAssertions(f, over) {
  const text = function (rel) { return over && typeof over[rel] === 'string' ? over[rel] : read(rel) }
  const out = []
  const routes = text('src/shared/api-contract/vc-routes.ts')
  const reg = (pair) => routes.indexOf("'" + pair[0] + "': '" + pair[1] + "'") >= 0
  if (f.check) out.push([reg(f.check), '预检路由在契约注册：' + f.check[0] + ' -> ' + f.check[1]])
  for (const p of f.exec) out.push([reg(p), '执行路由在契约注册：' + p[0] + ' -> ' + p[1]])
  const guardText = text(f.guard[0])
  out.push([guardText.indexOf(f.guard[1]) >= 0, '白名单/理由表有登记：' + shortName(f.guard[0]) + ' ← ' + f.guard[1]])
  if (f.ops) {
    const opsText = text(f.ops[0])
    out.push([opsText.indexOf(f.ops[1]) >= 0, '共享动作表有登记：' + shortName(f.ops[0]) + ' ← ' + f.ops[1]])
    for (const one of f.ops[2]) out.push([opsText.indexOf(one) >= 0, '共享动作表登记着动作：' + one])
  }
  const yaml = text('config/timeouts.yaml')
  for (const k of f.timeouts) out.push([yaml.indexOf(k + ':') >= 0, '超时配置在 YAML：' + k])
  for (const pair of (f.mounts || [])) for (const p of pair[1]) out.push([new RegExp("['\"]" + p + "['\"]|\\b" + p + "\\b").test(text(pair[0])), '宿主挂载壳日志接线：' + shortName(pair[0]) + ' → ' + p])
  return out
}

/** 从 vc-routes.ts 数出注册了多少条 /api/v1/vc.* 路由：计数来自契约真源，不写死旧数字。 */
function registeredRoutePaths(vcRoutes) {
  const found = Array.from(vcRoutes.matchAll(/'(\/api\/v1\/vc\.[^']+)':\s*'handleGit[^']+'/g)).map((m) => m[1])
  return new Set(found)
}

console.log('旧流程：七个登记点逐项查在不在')
for (const p of POINTS) for (const token of p.tokens) check(SOURCES[p.file].indexOf(token) >= 0, p.point + ' 登记在 ' + p.file + '：' + token)

console.log('')
console.log('27 票新增写动作族：逐族查预检路由 / 执行路由 / 白名单 / 超时 / 挂载接线')
for (const f of FAMILIES) {
  for (const [ok, label] of familyAssertions(f)) check(ok, f.name + '：' + label)
}

const routeSet = registeredRoutePaths(SOURCES.vcRoutes)
const listedRoutes = new Set()
for (const f of FAMILIES) { if (f.check) listedRoutes.add(f.check[0]); for (const p of f.exec) listedRoutes.add(p[0]) }
for (const p of ['/api/v1/vc.write.check', '/api/v1/vc.stage', '/api/v1/vc.unstage', '/api/v1/vc.commit', '/api/v1/vc.pull', '/api/v1/vc.fetch', '/api/v1/vc.push']) listedRoutes.add(p)
check(routeSet.size === 69 && Array.from(listedRoutes).every((r) => routeSet.has(r)), 'vc-routes.ts 注册的 /api/v1/vc.* 路由精确为 ' + routeSet.size + ' 条，完全覆盖本门禁登记的 ' + listedRoutes.size + ' 条写链路路由')

console.log('')
console.log('反证：各改一份副本的一处，同一判据必须只报出那一处缺')
const proof = function (label, rel, from, to, familyName, expectText) {
  const mutated = {}
  mutated[rel] = read(rel).split(from).join(to)
  const family = FAMILIES.filter(function (x) { return x.name === familyName })[0]
  const bad = familyAssertions(family, mutated).filter(function (x) { return !x[0] })
  check(bad.length === 1 && bad[0][1].indexOf(expectText) >= 0, '反证：' + label + ' → 判据正好报出这一处缺（' + (bad.length ? bad[0][1] : '没有报缺') + '）')
}
proof('把改动页执行路由的契约映射改掉', 'src/shared/api-contract/vc-routes.ts', "'/api/v1/vc.changes.write': 'handleGitChangesWrite'", "'/api/v1/vc.changes.write': 'handleGitChangesWriteX'", '改动页', '执行路由在契约注册')
proof('把工作树宿主挂载壳里的执行电话名改掉', 'src/host/versionControlWorktreesMount.ts', "'wf.gitWorktreeRun'", "'wf.gitWorktreeRunX'", '工作树', '宿主挂载壳日志接线')
proof('把维护页写超时键改名', 'config/timeouts.yaml', 'vcMaintenanceWriteTimeoutMs:', 'vcMaintenanceWriteTimeoutMsX:', '维护', '超时配置在 YAML：vcMaintenanceWriteTimeoutMs')
proof('把改动页预检里的白名单函数名改掉', 'src/host/versionControlChangesCheck.ts', 'changesOpMetaOf(op)', 'changesOpMetaOfX(op)', '改动页', '白名单/理由表有登记')

console.log('')
if (failed) console.log('存在失败 — ' + GATE + ' 未通过')
else console.log('全部通过 — 老七处登记点一处不漏，新增写动作族逐族五查（' + total + ' 项断言）')
printGateResult(GATE, total, failed ? 1 : 0)
process.exit(failed ? 1 : 0)
