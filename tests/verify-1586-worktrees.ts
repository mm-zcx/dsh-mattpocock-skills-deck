// 门禁归属: src/client/views/versionControl/vcWorktreesPage.ts
// 门禁归属: src/client/views/versionControl/vcWorktreesView.ts
// 门禁归属: src/client/views/versionControl/vcWorktreesData.ts
// 门禁归属: src/client/views/versionControl/vcWorktreesOps.ts
// 门禁归属: src/shared/version-control/src/worktree-ops.ts
// 门禁归属: config/copy/vcworktrees.yaml
// verify-1586-worktrees.ts —— 工作树页域九八条的门禁（规格 #1586 之 T17 #1752；#1904 补原型 93–97 的三张表单）。
//
// 这一扇守三件事，缺一条都算没过：
//   ① 八条能力（9.1 列表 / 9.2 新建 / 9.3 用已有分支建 / 9.4 删除 / 9.5 清除失效登记 /
//      9.6 锁与解锁 / 9.7 移动 / 9.8 稀疏检出）在页面上各有一个真实动作，动作落到真正的 git 子命令上；
//   ② 安全边界：不信 --force 与 -f -f 那两个口子，危险动作（删 / 清 / 移 / 写稀疏规则）先预检再确认，
//      锁必须写原因，版本不够时给替代做法而不是硬画一个点不动的按钮；
//   ③ 一份数据：页面与首屏聚合读的是同一份 worktrees 片，版本门读的是同一份 version 片里的 switches，
//      判定调的是共享层 worktreeJudge 这同一个纯函数 —— 界面不另写一份；
//   ④ #1904：新建（新建分支带 -b / 已有分支）、移动、稀疏检出三条入口按原型 93–97 落在页脚与展开行，
//      三种新建表单错误留在表单里；旧的能力入口清单与稀疏计划面已拆，界面不留第二条路。
//
// 做法：先读真源码文本（页面 / 处理层 / 数据层 / 宿主叶子 / 挂载点 / 构建登记 / 词表），按组断言；
// 再直接加载共享层的真模块（worktree-ops.ts 无 import，可以直接 import）跑纯函数，
// 断言八条动作的 argv、判定与清单行模型；最后用「把某一处故意改坏」的副本反证每组判据真的会红。
// 跑法：node --import ./scripts/ts-hook.mts tests/verify-1586-worktrees.ts
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')
const { printGateResult } = require('./lib/gate-result.ts')

const ROOT = path.resolve(__dirname, '..')
const GATE = 'verify-1586-worktrees'
let failed = false
let total = 0
const check = (ok: any, msg: string): void => { total += 1; if (!ok) failed = true; console.log((ok ? '  PASS ' : '  FAIL ') + msg) }
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const raw = (text: string): string => String(text).split('\r\n').join('\n')
// 只看代码、不看注释：注释里写明「不提供 --force」「绝不用 data-cap-primary」是说明，不算真的用了。
// 块注释与行注释都去掉；字符串里的「不提供 --force」这类人话仍会留下，所以判开关用「整段就是那个开关」的字面量匹配。
const codeOnly = (text: string): string => raw(text).replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map(function (line: string): string {
  const at = line.indexOf('//')
  return at < 0 ? line : line.slice(0, at)
}).join('\n')
const FORCE_TOKEN_RE = /['"](?:--force|-f|-ff|--force-with-lease)['"]/

/** 宿主叶子 / 挂载点 / Sidecar 路由与装配 / 词表：全部读真源文本，不读旧客户端闭包与产物。 */
const SRC = {
  hostLeaf: raw(read('src/host/versionControlWorktrees.ts')),
  host: raw(read('src/host/versionControl.ts')),
  mount: raw(read('src/host/versionControlWorktreesMount.ts')),
  vcRoutes: raw(read('src/shared/api-contract/vc-routes.ts')),
  vcService: raw(read('src/server/services/version-control-service.ts')),
  assembly: raw(read('src/server/assembly.ts')),
  webRoutes: raw(read('src/server/http/web-routes.ts')),
  yaml: raw(read('config/copy/vcworktrees.yaml')),
}

/** 每一条判定：给一份源码表，回「这一组是否真的守住了」。反证靠把它们逐个改坏来验证。 */
const J = {
  // 两条电话：预检与执行，名字在 Sidecar 路由契约与挂载点一致，并完成服务层、装配根与 Web 分发器接线。
  phones: (s: any): boolean =>
    s.vcRoutes.indexOf("'/api/v1/vc.worktree.check': 'handleGitWorktreeCheck'") >= 0 &&
    s.vcRoutes.indexOf("'/api/v1/vc.worktree.run': 'handleGitWorktreeRun'") >= 0 &&
    s.vcService.indexOf('VC_ROUTE_HANDLERS') >= 0 &&
    s.assembly.indexOf('createVersionControl(') >= 0 &&
    s.webRoutes.indexOf('buildVcDispatcherEntries') >= 0 &&
    s.mount.indexOf("'wf.gitWorktreeCheck'") >= 0 &&
    s.mount.indexOf("'wf.gitWorktreeRun'") >= 0,
  // 长任务走 T05 的通道（wf.gitTask*），工作树这八条是本地短写，一条都不许落过去。
  noLongTask: (s: any): boolean => codeOnly(s.hostLeaf).indexOf('wf.gitTask') < 0,
  // 宿主叶子只借父文件的 runPinned 起进程，不自己碰 subprocess。
  pinnedOnly: (s: any): boolean => s.hostLeaf.indexOf('runPinned(') >= 0 && s.hostLeaf.indexOf('child_process') < 0 && s.hostLeaf.indexOf('spawn(') < 0,
  // 票据：有上限、有到期、六类过期与变化理由都翻成人话而不是静默重跑。
  ticketFlow: (s: any): boolean => ['TICKET_MAX', 'expiresAtMs', 'ticket-missing', 'ticket-expired', 'worktrees-changed', 'target-changed'].every(function (t: string): boolean { return s.hostLeaf.indexOf(t) >= 0 }),
  // 词表：中英两段都得有这些键（理由标识符 / 动作名 / 替代做法 / 三张表单与结果条）。
  words: (s: any): boolean => {
    const at = s.yaml.indexOf('\nen:')
    if (at < 0) return false
    const zh = s.yaml.slice(0, at)
    const en = s.yaml.slice(at)
    const keys: string[] = []
    for (const r of REASONS) keys.push('vc.wt.why.' + r)
    for (const a of ['list', 'add', 'add-branch', 'remove', 'prune', 'lock', 'unlock', 'move', 'sparse-list', 'sparse-set']) keys.push('vc.wt.action.' + a)
    for (const c of ['9.4', '9.5', '9.6', '9.7', '9.8']) keys.push('vc.wt.alt.' + c)
    // #1904 的三张表单与结果条：每个键都可能是单独出现的一句提示，两段缺一个就会在切换语言时露英文键名。
    for (const k of ['vc.wt.create.open', 'vc.wt.create.title', 'vc.wt.create.path', 'vc.wt.create.pathPlaceholder',
      'vc.wt.create.branch', 'vc.wt.create.branchPlaceholder', 'vc.wt.create.modeNew', 'vc.wt.create.modeExisting',
      'vc.wt.create.hintNew', 'vc.wt.create.hintExisting', 'vc.wt.create.recent', 'vc.wt.create.submit',
      'vc.wt.create.cancel', 'vc.wt.create.emptyPath', 'vc.wt.create.emptyBranch', 'vc.wt.create.noBranch',
      'vc.wt.create.taken', 'vc.wt.create.failed', 'vc.wt.move.title', 'vc.wt.move.label', 'vc.wt.move.hint',
      'vc.wt.move.submit', 'vc.wt.move.empty', 'vc.wt.move.taken', 'vc.wt.move.same', 'vc.wt.sparse.title',
      'vc.wt.sparse.hint', 'vc.wt.sparse.save', 'vc.wt.sparse.cancel', 'vc.wt.sparse.empty', 'vc.wt.sparse.current',
      'vc.wt.sparse.noDirs', 'vc.wt.sparse.keep', 'vc.wt.sparse.unkeep', 'vc.wt.result.tag', 'vc.wt.result.close',
      'vc.wt.result.closeGlyph', 'vc.wt.result.created', 'vc.wt.result.createdNewDetail',
      'vc.wt.result.createdExistingDetail', 'vc.wt.result.moved', 'vc.wt.result.movedDetail',
      'vc.wt.result.sparseSaved', 'vc.wt.result.sparseAll', 'vc.wt.result.sparseDetail',
      'vc.wt.result.sparseAllDetail', 'vc.wt.result.failed', 'vc.wt.listSep']) keys.push(k)
    return keys.every(function (k: string): boolean { return zh.indexOf('\n  ' + k + ':') >= 0 && en.indexOf('\n  ' + k + ':') >= 0 })
  },
}

/** 八条能力的动作合同（能力号 / 动作 / 强度 / 要哪些输入 / 要不要确认 / 是不是破坏性）。 */
const CONTRACTS: any[] = [
  ['list', '9.1', '读', '', false, false],
  ['add', '9.2', '写', 'path', true, false],
  ['add-branch', '9.3', '写', 'path,branch', true, false],
  ['remove', '9.4', '毁', 'path', true, true],
  ['prune', '9.5', '写', '', true, true],
  ['lock', '9.6', '写', 'path,reason', true, false],
  ['unlock', '9.6', '写', 'path', true, false],
  ['move', '9.7', '写', 'path,dest', true, true],
  ['sparse-list', '9.8', '读', 'path', false, false],
  ['sparse-set', '9.8', '写', 'path,dirs', true, true],
]
/** 理由标识符的固定表（新增理由必须先登记，界面按它取词；少一条就会掉回「未知」）。 */
const REASONS: string[] = ['ok', 'path-blank', 'path-bad', 'path-exists', 'path-missing', 'path-same', 'path-occupied', 'dest-blank', 'dest-bad', 'branch-blank', 'branch-bad', 'branch-missing', 'reason-blank', 'reason-bad', 'dirs-blank', 'dirs-bad', 'worktree-not-listed', 'worktree-is-current', 'worktree-locked', 'worktree-not-locked', 'worktree-dirty', 'nothing-to-prune', 'version-too-old', 'version-unknown', 'confirm-required', 'worktrees-changed', 'target-changed', 'ticket-missing', 'ticket-expired']

/** 清单行的样板：当前这一棵 + 一棵普通工作树 + 一棵锁着的 + 一棵待清理的。 */
const rowOf = (over: any): any => Object.assign({ path: 'D:/w/repo/.wt/a', display: 'a', head: 'a'.repeat(40), branch: 't/a', detached: false, bare: false, current: false, locked: false, lockReason: '', lockUnknown: false, prunable: false, prunableReason: '' }, over || {})
const ROWS: any[] = [rowOf({ path: 'D:/w/repo', display: 'repo', branch: 'main', current: true }), rowOf({}), rowOf({ path: 'D:/w/repo/.wt/locked', display: 'locked', locked: true, lockReason: '演示' }), rowOf({ path: 'D:/w/repo/.wt/gone', display: 'gone', prunable: true, prunableReason: '目录不在了' })]

async function main(): Promise<void> {
  const mod = await import(pathToFileURL(path.join(ROOT, 'src/shared/version-control/src/worktree-ops.ts')).href)
  const loc = await import(pathToFileURL(path.join(ROOT, 'src/web/generated/locale-data.ts')).href)
  console.log('工作树页域九八条门禁（#1752：入口与真实动作 / 危险确认 / 版本门 / 一份数据 / 构建挂载 / 反证）')

  // ---------- 一、共享动作层：八条能力 → 十个动作 → 真实 argv ----------
  check(JSON.stringify(mod.WORKTREE_CAP_IDS) === JSON.stringify(['9.1', '9.2', '9.3', '9.4', '9.5', '9.6', '9.7', '9.8']), '一·1 八条能力号就是规格域九的 9.1–9.8，次序逐字一致')
  const got = (mod.WORKTREE_ACTIONS as any[]).map(function (a: any): string { return [a.id, a.capId, a.level, (a.needs || []).join(','), a.confirm, a.danger].join('|') })
  const want = CONTRACTS.map(function (c: any[]): string { return c.join('|') })
  check(got.length === want.length && got.every(function (g: string, i: number): boolean { return g === want[i] }), '一·2 十个动作的合同逐条一致（能力号 / 强度 / 输入 / 确认 / 破坏性），实得 ' + got.length + ' 条')
  for (const c of CONTRACTS) {
    const a = (mod.WORKTREE_ACTIONS as any[]).filter(function (x: any): boolean { return x.id === c[0] })[0]
    check(!!a && a.capId === c[1] && (a.needs || []).join(',') === c[3] && a.confirm === c[4] && a.danger === c[5], '一·3 动作 ' + c[0] + ' 归在能力 ' + c[1] + '，要输入 [' + c[3] + ']，确认 ' + c[4] + '，破坏性 ' + c[5])
  }
  check(JSON.stringify(mod.WORKTREE_REASONS) === JSON.stringify(REASONS), '一·4 理由标识符固定表 ' + REASONS.length + ' 条，一条不多一条不少（界面按它取词）')
  const ARGV: any[] = [
    ['list', {}, ['worktree', 'list', '--porcelain', '-z']],
    ['list-plain', {}, ['worktree', 'list', '--porcelain']],
    ['add', { path: 'D:/w/x' }, ['worktree', 'add', 'D:/w/x']],
    // #1904：原型 93 / 97 的「新建分支」是 git worktree add -b <分支> <目录>；不带分支名的旧形态一个字节不变。
    ['add', { path: 'D:/w/x', branch: 't/x' }, ['worktree', 'add', '-b', 't/x', 'D:/w/x']],
    ['add-branch', { path: 'D:/w/x', branch: 't/x' }, ['worktree', 'add', 'D:/w/x', 't/x']],
    ['remove', { path: 'D:/w/x' }, ['worktree', 'remove', 'D:/w/x']],
    ['prune-preview', {}, ['worktree', 'prune', '--dry-run', '--verbose']],
    ['prune', {}, ['worktree', 'prune', '--verbose']],
    ['lock', { path: 'D:/w/x', reason: '演示' }, ['worktree', 'lock', '--reason', '演示', 'D:/w/x']],
    ['unlock', { path: 'D:/w/x' }, ['worktree', 'unlock', 'D:/w/x']],
    ['move', { path: 'D:/w/x', dest: 'D:/w/y' }, ['worktree', 'move', 'D:/w/x', 'D:/w/y']],
    ['sparse-list', { path: 'D:/w/x' }, ['sparse-checkout', 'list']],
    ['sparse-candidates', {}, ['ls-tree', '-d', '--name-only', 'HEAD']],
    ['sparse-rule-dir', {}, ['rev-parse', '--git-dir']],
    ['sparse-set', { dirs: ['src', 'docs'] }, ['sparse-checkout', 'set', '--cone', 'src', 'docs']],
  ]
  let argvBad = 0
  for (const a of ARGV) {
    const gotA = mod.worktreeArgsOf(a[0], a[1])
    const ok = JSON.stringify(gotA) === JSON.stringify(a[2]) && mod.worktreeForbiddenFlagIn(gotA) === ''
    if (!ok) argvBad += 1
    check(ok, '一·5 动作 ' + a[0] + ' 的 argv 逐字对：' + JSON.stringify(a[2]))
  }
  const forceLeaks = ['hostLeaf', 'page', 'ops'].filter(function (k: string): boolean { return FORCE_TOKEN_RE.test(codeOnly((SRC as any)[k])) })
  check(argvBad === 0 && forceLeaks.length === 0, '一·6 十六个 argv 一个都不带 --force / -f / -ff，宿主叶子与界面的代码里也没有这些开关的字面量（边界：不提供强删；漏在 ' + (forceLeaks.join('、') || '哪都没有') + '）')
  check(mod.worktreeCmdNameOf('remove') === 'git worktree remove' && mod.worktreeCmdNameOf('sparse-set') === 'git sparse-checkout' && mod.worktreeCmdNameOf('prune') === 'git worktree prune', '一·7 结果卡只显示 git 子命令名（remove / sparse-set / prune 三个都翻对）')

  // ---------- 二、判定：版本门、目标状态、危险动作与票据前置 ----------
  const av = (state: string, needed?: string, alternative?: string): any => ({ state: state, needed: needed || '', alternative: alternative || '' })
  const J_CASES: any[] = [
    ['九·1 旧版本 2.17 以下，9.4 删除被版本门挡下', 'remove', { rows: ROWS, targetPath: 'D:/w/repo/.wt/a', availability: av('hidden', '2.17', '终端删') }, 'block', 'version-too-old'],
    ['九·2 版本读不到（未知）按不知道拦，不冒充能用', 'add', { rows: ROWS, targetPath: 'D:/w/new', availability: null }, 'block', 'version-unknown'],
    ['九·3 2.31 以下锁标记读不到：锁定动作照常但带一条提醒', 'lock', { rows: ROWS, targetPath: 'D:/w/repo/.wt/a', availability: av('degraded'), reason: '演示' }, 'warn', 'version-unknown'],
    ['九·4 列表动作在版本可用时放行', 'list', { rows: ROWS, availability: av('full') }, 'allow', 'ok'],
    ['九·5 新建的路径已经被占了', 'add', { rows: ROWS, targetPath: 'D:/w/new', targetExists: true, availability: av('full') }, 'block', 'path-exists'],
    ['九·6 新建路径空', 'add', { rows: ROWS, targetPath: '', availability: av('full') }, 'block', 'path-blank'],
    ['九·7 用已有分支建但分支名空', 'add-branch', { rows: ROWS, targetPath: 'D:/w/new', branch: '', availability: av('full') }, 'block', 'branch-blank'],
    ['九·8 用已有分支建但那个分支不存在', 'add-branch', { rows: ROWS, targetPath: 'D:/w/new', branch: 't/none', branchMissing: true, availability: av('full') }, 'block', 'branch-missing'],
    ['九·9 删当前这一棵被拒（边界：不改主工作树）', 'remove', { rows: ROWS, targetPath: 'D:/w/repo', availability: av('full') }, 'block', 'worktree-is-current'],
    ['九·10 删锁定的那一棵被拒（先解锁再删）', 'remove', { rows: ROWS, targetPath: 'D:/w/repo/.wt/locked', availability: av('full') }, 'block', 'worktree-locked'],
    ['九·11 删有未提交改动的那一棵：放行但提醒先贮藏', 'remove', { rows: ROWS, targetPath: 'D:/w/repo/.wt/a', dirtyCount: 3, availability: av('full') }, 'warn', 'worktree-dirty'],
    ['九·12 清单里没有的目标路径', 'unlock', { rows: ROWS, targetPath: 'D:/w/typo', availability: av('full') }, 'block', 'worktree-not-listed'],
    ['九·13 待清理的登记一项都没有', 'prune', { rows: ROWS, prunableCount: 0, availability: av('full') }, 'block', 'nothing-to-prune'],
    ['九·14 清不掉是因为清单读不出来', 'prune', { rows: ROWS, prunableCount: -1, availability: av('full') }, 'block', 'worktree-not-listed'],
    ['九·15 有得清就放行', 'prune', { rows: ROWS, prunableCount: 2, availability: av('full') }, 'allow', 'ok'],
    ['九·16 锁一个已经锁着的树被拒', 'lock', { rows: ROWS, targetPath: 'D:/w/repo/.wt/locked', reason: '演示', availability: av('full') }, 'block', 'worktree-locked'],
    ['九·17 锁必须写原因', 'lock', { rows: ROWS, targetPath: 'D:/w/repo/.wt/a', reason: '', availability: av('full') }, 'block', 'reason-blank'],
    ['九·18 解锁一棵没锁的树被拒', 'unlock', { rows: ROWS, targetPath: 'D:/w/repo/.wt/a', availability: av('full') }, 'block', 'worktree-not-locked'],
    ['九·19 锁标记读不到时允许解锁（按未知状态处理）', 'unlock', { rows: ROWS.map(function (r: any): any { return r.path === 'D:/w/repo/.wt/a' ? rowOf({ lockUnknown: true }) : r }), targetPath: 'D:/w/repo/.wt/a', availability: av('full') }, 'allow', 'ok'],
    ['九·20 移动目的地空', 'move', { rows: ROWS, targetPath: 'D:/w/repo/.wt/a', dest: '', availability: av('full') }, 'block', 'dest-blank'],
    // #1904 真机复验抓到的：行内「移动」按钮当时按 move 的规则判，新目录还没填就落到 dest-blank，
    //   按钮一上来就是禁用，表单永远打不开。开表单与真的移动必须分开判。
    ['九·20b 开移动表单不算一次移动：新目录还没填也放行', 'move-open', { rows: ROWS, targetPath: 'D:/w/repo/.wt/a', availability: av('full') }, 'allow', 'ok'],
    ['九·20c 当前工作区不能移动，也不给开移动表单', 'move-open', { rows: ROWS, targetPath: ROWS[0].path, availability: av('full') }, 'block', 'worktree-is-current'],
    ['九·21 移动目的地的写法非法', 'move', { rows: ROWS, targetPath: 'D:/w/repo/.wt/a', dest: '-bad', availability: av('full') }, 'block', 'dest-bad'],
    ['九·22 移动目的地就是它自己', 'move', { rows: ROWS, targetPath: 'D:/w/repo/.wt/a', dest: 'D:/w/repo/.wt/a/', availability: av('full') }, 'block', 'path-same'],
    ['九·23 移动目的地已经被占了', 'move', { rows: ROWS, targetPath: 'D:/w/repo/.wt/a', dest: 'D:/w/occupied', destExists: true, availability: av('full') }, 'block', 'path-exists'],
    ['九·24 稀疏检出要勾目录，一个都没勾', 'sparse-set', { rows: ROWS, targetPath: 'D:/w/repo/.wt/a', dirs: [], availability: av('full') }, 'block', 'dirs-blank'],
    ['九·25 勾了目录就放行', 'sparse-set', { rows: ROWS, targetPath: 'D:/w/repo/.wt/a', dirs: ['src'], availability: av('full') }, 'allow', 'ok'],
    ['九·26 稀疏规则读出来是只读动作，不确认', 'sparse-list', { rows: ROWS, targetPath: 'D:/w/repo/.wt/a', availability: av('full') }, 'allow', 'ok'],
    ['九·27 新建分支时分支名不合法（-b 分支也要过形状检查）', 'add', { rows: ROWS, targetPath: 'D:/w/new', branch: '-bad', availability: av('full') }, 'block', 'branch-bad'],
    ['九·28 新建分支时分支名合法，路径也空着就放行', 'add', { rows: ROWS, targetPath: 'D:/w/new', branch: 't/new', availability: av('full') }, 'allow', 'ok'],
  ]
  for (const c of J_CASES) {
    const d = mod.worktreeJudge(c[1], c[2])
    check(d.decision === c[3] && d.reasons[0] === c[4], c[0] + '（判定 ' + c[3] + '，首条理由 ' + c[4] + '）')
  }

  // ---------- 三、清单行 / 待清理 / 稀疏规则：界面与宿主共用的形状 ----------
  const rows = mod.worktreeRowsOf([ROWS[1], ROWS[2], ROWS[3]], ROWS[0])
  check(rows.length === 4 && rows[0].current === true && rows[1].path <= rows[2].path, '三·1 清单行当前这一棵排最前，其余按路径稳定排序（两次读数顺序一致）')
  check(rows[3].locked === true && rows[3].lockReason === '演示' && rows[3].lockUnknown === false, '三·2 锁着的行带原因；锁标记读不到时由 lockUnknown 单独标出，不冒充没锁')
  const prune = mod.worktreePruneEntriesOf(rows)
  check(prune.length === 1 && prune[0].path === 'D:/w/repo/.wt/gone', '三·3 待清理清单只留目录不在、非当前、非锁定的登记项（其余一项都不碰）')
  check(mod.worktreeSparseRulePathOf('D:/w/repo/.wt/a', 'D:/w/repo/.git/worktrees/a') === 'D:/w/repo/.git/worktrees/a/info/sparse-checkout', '三·4 稀疏检出的规则文件路径拼在 git 目录下（details 里能把「将更新哪个文件」说清）')
  check(mod.worktreeSparseRulePathOf('D:/w/repo/.wt/a', '../../.git') === 'D:/w/repo/.git/info/sparse-checkout', '三·4b --git-dir 给相对路径时先拼到目标工作树再折叠「..」（两种输出都指同一个文件）')
  check(JSON.stringify(mod.worktreeSparseCandidatesOf('src\ndocs\nsrc\n\n')) === JSON.stringify(['docs', 'src']), '三·5 稀疏目录候选去空行、去重、排序（读数稳定）')
  const digestA = mod.worktreeDigestOf(rows)
  const digestB = mod.worktreeDigestOf(rows.map(function (r: any): any { return r.path === 'D:/w/repo/.wt/a' ? rowOf({ locked: true }) : r }))
  check(digestA !== digestB && digestA.length > 0, '三·6 清单摘要随锁定状态变化（宿主凭它发现预检之后清单变了）')
  check(mod.worktreeSamePathOf('D:/w/x/', 'd:/w/x') === true && mod.worktreeSamePathOf('D:/w/x', 'D:/w/X') === false, '三·7 路径比较只归一盘符大小写与末尾斜杠，其余按原样比（免得把两棵不同的树认成一棵）')

  // ---------- 四、宿主电话：真进程只走 runPinned，票据与重验一个不少 ----------
  for (const name of ['phones', 'noLongTask', 'pinnedOnly', 'ticketFlow']) check((J as any)[name](SRC), '四·' + name + ' 宿主与 Sidecar 路由约定守住了（' + name + '）')
  check(SRC.hostLeaf.indexOf('createWorktreePhones') >= 0 && SRC.hostLeaf.indexOf('handleGitWorktreeCheck: handleGitWorktreeCheck') >= 0 && SRC.hostLeaf.indexOf('handleGitWorktreeRun: handleGitWorktreeRun') >= 0, '四·6 宿主叶子导出两条处理函数并原样装配返回（定义了却没装配出去也算缺）')
  check(SRC.host.indexOf('createWorktreesMount(') >= 0 && SRC.host.indexOf('versionControlWorktreesMount.js') >= 0, '四·7 父文件把两条电话的装配壳接进返回对象（父文件只留一行调用，实现搬去同层壳）')
  check(SRC.mount.indexOf("import('./versionControlWorktrees.js')") >= 0 && SRC.mount.indexOf('handleGitWorktreeCheck') >= 0 && SRC.mount.indexOf('handleGitWorktreeRun') >= 0 && SRC.mount.indexOf("'wf.gitWorktreeCheck'") >= 0 && SRC.mount.indexOf("'wf.gitWorktreeRun'") >= 0 && SRC.mount.indexOf('loggedPhone') >= 0, '四·7b 装配壳首次调用时才 import 叶子，两条电话都包上日志再交出去（载入失败回明确失败）')
  check(SRC.hostLeaf.indexOf('capabilityAvailability(cap,') >= 0, '四·8 宿主的版本门用共享层 capabilityAvailability 算，不自己写一份版本比较')
  // #1904 真机复验抓到的：git 2.4x 在「不是稀疏检出」时回的是退出码 128 + 「fatal: this worktree is not sparse」，
  //   旧写法只认退出码 1，于是普通工作树的稀疏面板一打开就报失败，永远进不去。
  check(SRC.hostLeaf.indexOf("indexOf('not sparse')") >= 0 && SRC.hostLeaf.indexOf('rulesRes.exitCode === 1') >= 0, '四·11 「这棵工作树不是稀疏检出」按空规则处理：退出码 1 与 128 两种回法都认（否则稀疏面板打不开）')

  // ---------- 四·9 / 四·10 票据的边界时刻与容量：真宿主叶子 + 假 git 现场 ----------
  // 为什么要加载宿主叶子：过期判据与容量上限写在 sweep 与执行电话里，只读源码文本看不出「恰好到期算不算过期」。
  // 这里的现场全来自假 route、时间全来自 clock，所以边界时刻能精确到毫秒；同一份清单读两次摘要不变，重验才放行。
  const wtLeaf: any = await import(pathToFileURL(path.join(ROOT, 'src/host/versionControlWorktrees.ts')).href)
  const T0 = 1800000000000
  const clock: any = { t: T0 }
  let seq = 0
  const OID_A = 'a'.repeat(40)
  const OID_B = 'b'.repeat(40)
  const WT_LISTING = 'worktree D:/w/repo\u0000HEAD ' + OID_A + '\u0000branch refs/heads/main\u0000\u0000worktree D:/w/repo/.wt/a\u0000HEAD ' + OID_B + '\u0000branch refs/heads/t/a\u0000\u0000'
  const mkDeps = (): any => ({
    resolveGitExecutable: async (): Promise<any> => 'git',
    resolveRepoRoot: async (): Promise<any> => ({ ok: true, root: 'D:/w/repo', gitDir: 'D:/w/repo/.git' }),
    runPinned: async (exe: any, dir: any, argv: any, opts?: any): Promise<any> => {
      if (argv[0] === '--version') return { kind: 'ok', stdout: 'git version 2.30.0\n' }
      if (argv[0] === 'worktree' && argv[1] === 'list') return { kind: 'ok', stdout: WT_LISTING }
      return { kind: 'ok', stdout: '' }
    },
    failPhone: (kind: any, message: any, extra?: any): any => Object.assign({ ok: false, error: { kind: kind, message: message } }, extra || {}),
    firstLine: (s: any): string => String(s === undefined || s === null ? '' : s).split(/\r?\n/)[0],
    failureFromExec: (res: any, what: any): any => (res && res.kind === 'ok') ? null : { ok: false, error: { kind: 'git-failed', message: String(what) } },
    cwdOf: (a: any): string => 'D:/w/repo',
    pathExists: async (): Promise<boolean> => false,
    nowMs: (): number => clock.t,
    randomId: (): string => 'r' + (++seq),
  })
  const mintWt = async (phones: any, p: string): Promise<any> => phones.handleGitWorktreeCheck({ op: 'add', path: p })
  const runWt = async (phones: any, ticketId: string, requestId: string, p: string): Promise<any> => phones.handleGitWorktreeRun({ op: 'add', ticketId: ticketId, requestId: requestId, path: p, confirm: true })

  const phonesA: any = wtLeaf.createWorktreePhones(mkDeps())
  clock.t = T0
  const mintEarly: any = await mintWt(phonesA, 'D:/w/repo/.wt/fresh')
  check(mintEarly.ok === true && !!mintEarly.ticket && mintEarly.ticket.expiresAtMs === T0 + 120000, '四·9 预检签出的票据有效期是 120000 毫秒（下面两条毫秒边界的前提）')
  clock.t = T0 + 119999
  const early: any = await runWt(phonesA, mintEarly.ticket.id, 'req-early', 'D:/w/repo/.wt/fresh')
  check(early.ok === true, '四·9a 还差 1 毫秒到期时票据仍有效，动作照常执行')
  clock.t = T0
  const mintLate: any = await mintWt(phonesA, 'D:/w/repo/.wt/late')
  clock.t = T0 + 120000
  const late: any = await runWt(phonesA, mintLate.ticket.id, 'req-late', 'D:/w/repo/.wt/late')
  // 恰好到期的这一刻，票据必须已经不在表里：sweep 在查找之前按「now < expiresAtMs 才算有效」清掉它，
  // 所以理由是 ticket-missing。旧写法 expiresAtMs < t 会把它留到下一毫秒，放行这次执行（那时会回 ok:true）。
  check(late.ok === false && late.error.kind === 'ticket-missing', '四·9b 恰好到期的那一刻票据已经作废，凭它执行被拒（旧写法在这一毫秒还会放行）')

  clock.t = T0
  const phonesB: any = wtLeaf.createWorktreePhones(mkDeps())
  const capIds: string[] = []
  for (let i = 0; i < 201; i += 1) {
    const m: any = await mintWt(phonesB, 'D:/w/repo/.wt/new-' + i)
    if (m.ok === true && m.ticket) capIds.push(m.ticket.id)
  }
  check(capIds.length === 201, '四·10 连续预检 201 次都拿到票据（容量上界断言的前提）')
  const oldest: any = await runWt(phonesB, capIds[0], 'req-new-0', 'D:/w/repo/.wt/new-0')
  check(oldest.ok === false && oldest.error.kind === 'ticket-missing', '四·10a 票据表只留 200 张：第 201 张签出后最旧的一张已被淘汰，凭它执行被拒')
  const second: any = await runWt(phonesB, capIds[1], 'req-new-1', 'D:/w/repo/.wt/new-1')
  const mid: any = await runWt(phonesB, capIds[100], 'req-new-100', 'D:/w/repo/.wt/new-100')
  check(second.ok === true && mid.ok === true, '四·10b 第 2 张与第 101 张仍在表里、照常执行（容量若退回 64，这两张早被淘汰）')

  // ---------- 五、旧客户端三层渲染检查已随阶段四 #05 退役，由 #02/#04 原生 VC 测试接管 ----------
  // ---------- 六、Sidecar 路由契约与词表生成物 ----------
  check(J.words(SRC), '六·words 工作树词表约定守住了')
  const LOCW = loc.L_VCWORKTREES
  const need: string[] = REASONS.map(function (r: string): string { return 'vc.wt.why.' + r })
  const missZh = need.filter(function (k: string): boolean { return !LOCW.zh[k] || String(LOCW.zh[k]).length === 0 })
  const missEn = need.filter(function (k: string): boolean { return !LOCW.en[k] || String(LOCW.en[k]).length === 0 })
  check(missZh.length === 0 && missEn.length === 0, '六·5 真字典里 ' + need.length + ' 条判定理由中英都有非空说法（' + (missZh.concat(missEn).join('、') || '一条不缺') + '）')
  const altKeys: string[] = ['9.4', '9.5', '9.6', '9.7', '9.8'].map(function (c: string): string { return 'vc.wt.alt.' + c })
  check(altKeys.every(function (k: string): boolean { return LOCW.zh[k] && LOCW.en[k] }), '六·6 五条被版本门管住的能力，中英都写明「这个版本以下怎么办」的替代做法')
  const actionKeys: string[] = ['list', 'add', 'add-branch', 'remove', 'prune', 'lock', 'unlock', 'move', 'sparse-list', 'sparse-set'].map(function (a: string): string { return 'vc.wt.action.' + a })
  check(actionKeys.every(function (k: string): boolean { return LOCW.zh[k] && LOCW.en[k] }), '六·7 十个动作的中英说法都有（确认卡与结果卡按动作名说人话）')
  const formKeys: string[] = ['vc.wt.create.emptyPath', 'vc.wt.create.emptyBranch', 'vc.wt.create.noBranch', 'vc.wt.create.taken',
    'vc.wt.move.empty', 'vc.wt.move.taken', 'vc.wt.move.same', 'vc.wt.sparse.empty', 'vc.wt.sparse.current',
    'vc.wt.result.created', 'vc.wt.result.moved', 'vc.wt.result.sparseSaved', 'vc.wt.result.sparseAll', 'vc.wt.result.tag']
  check(formKeys.every(function (k: string): boolean { return LOCW.zh[k] && LOCW.en[k] }), '六·8 三张表单的三种错误与四类结果说法中英都有（错误留下来才改得动，结果条才说得清）')
  const placeholderKeys: string[] = ['vc.wt.create.failed', 'vc.wt.move.empty', 'vc.wt.result.created', 'vc.wt.result.createdNewDetail',
    'vc.wt.result.moved', 'vc.wt.result.movedDetail', 'vc.wt.result.sparseSaved', 'vc.wt.sparse.current', 'vc.wt.sparse.keep']
  const placeholdersOf = function (text: string): string[] {
    const out: string[] = []
    const reg = /\{(\w+)\}/g
    let m: any = reg.exec(text)
    while (m) { out.push(String(m[1])); m = reg.exec(text) }
    return out.join(',')
  }
  check(placeholderKeys.every(function (k: string): boolean { return placeholdersOf(String(LOCW.zh[k] || '')) === placeholdersOf(String(LOCW.en[k] || '')) }), '六·9 表单与结果词条的中英占位符一字不差（少一个占位符，切到英文就会把原文里的花括号印出来）')

  // ---------- 七、反证：把宿主/Sidecar/词表的一处故意改坏，对应判据必须当场变红 ----------
  const ANTI: any[] = [
    ['Sidecar 路由契约表删掉工作树执行路由', 'vcRoutes', function (t: string): string { return t.replace("'/api/v1/vc.worktree.run': 'handleGitWorktreeRun'", "'/api/v1/vc.worktree.run': 'handleGitWorktreeBroken'") }, 'phones'],
    ['宿主叶子自己起进程（绕过 runPinned）', 'hostLeaf', function (t: string): string { return t.split('runPinned(').join('spawnGit(') }, 'pinnedOnly'],
    ['宿主不再区分「预检之后清单变了」', 'hostLeaf', function (t: string): string { return t.split("'worktrees-changed'").join("'changed'") }, 'ticketFlow'],
    ['词表中文段删掉一条判定理由', 'yaml', function (t: string): string { return t.replace('\n  vc.wt.why.ok:', '\n  vc.wt.why.removed:') }, 'words'],
  ]
  for (const a of ANTI) {
    const before = SRC[a[1]]
    const after = a[2](before)
    const applied = after !== before
    const broke = applied && (J as any)[a[3]](Object.assign({}, SRC, { [a[1]]: after })) === false
    check(applied, '七·自证 ' + a[0] + '：这一处改法真的改到了源码（改不中就等于没证）')
    check(broke, '七·反证 ' + a[0] + '：改坏之后「' + a[3] + '」那条判据当场变红')
  }

  console.log('')
  if (failed) console.log('存在失败 — ' + GATE + ' 未通过')
  else console.log('全部通过 — 工作树页八条能力入口、真实动作、危险确认、版本门与一份数据都钉住了（' + total + ' 项断言）')
  printGateResult(GATE, total, failed ? 1 : 0)
  process.exit(failed ? 1 : 0)
}

main().catch(function (e: any): void { console.error('门禁执行异常：' + ((e && e.stack) || e)); process.exit(1) })
