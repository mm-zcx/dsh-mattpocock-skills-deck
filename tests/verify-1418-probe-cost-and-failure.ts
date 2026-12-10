// tests/verify-1418-probe-cost-and-failure.ts —— 门禁：#1418 探测每拍被整页拒绝，且失败在界面上看不见
//
// 现场（2026-10-24 实测）：刷新后台每拍探测都去翻「全仓票索引」，每页向 GitHub 要 200 条；
// 而 issues / pullRequests 两条 GraphQL 连接自己只肯给 100 条一页，多要的话整页回
//   Requesting 200 records on the `issues` connection exceeds the `first` limit of 100 records.
// 于是探测自那天 16:15 起每一拍都失败。更糟的是客户端那一侧只留了一行日志就 return ——
// 面板看起来和「没有变化」一模一样，用户只会觉得刷新坏了、却看不到任何原因。
//
// 本门禁量五组事：
//   A. 发给远端的 first 一定不超过连接上限（界面仍可以要 200 行，那是分页契约的口径）；
//      since 窗口真的进了 argv 与查询文本（服务端只回更新过的票，稳态不用整仓翻页）；
//      实测那句拒绝原文归「不支持」档 —— 重试无用，不许被兜底说成网络问题让人等一会儿再试。
//   B. 刷新后台的索引扫描把窗口交给会话、单页条数跟随契约；非法的窗口串不往房间塞；
//      窗口内的票进索引、窗口外的被挡掉（服务端筛 + 本地再比一次，两道都在）。
//   C. 探测失败要看得见：本组会话进入 err 且带原因、旧快照不被丢弃；同样的失败不重复渲染；
//      恢复那一拍撤掉标记；别的失败（取数 / 配额）不被探测成功抹掉；别的会话不被误伤。
//   D. 失败判档要能读出来（核心日志）：宿主回包带 errorKind；客户端那行 host.call.fail 写出 errorKind。
//   E. P1 起探测只跟「人正在看的那个工作区」：不再逐个轮询所有工作区；连续无变化时后台拍与活跃拍
//      各按自己的正常间隔逐级拉长；两桶裁决按「这次操作真正会出的通道（含前置读）」分——建票两族
//      都要（写 REST、建前锚回查 GraphQL），改票 / 关票 / 父子边只看 GraphQL，评论与阻塞边两条路任一；
//      见底文案点名缺的是哪种额度、还剩多少、大概什么时候恢复。
//
// 判据不是「源码里出现过某段字符串」，而是把真源码加载起来喂输入，看它发出什么命令、改出什么状态。
//
// 门禁归属: src/tracker/rooms/github/read/page.ts
// 门禁归属: src/tracker/rooms/github/channels/graphql/queries.ts
// 门禁归属: src/tracker/rooms/github/support/errors.ts
// 门禁归属: src/refresh/rooms/host/issue-list-fetch.ts
// 门禁归属: src/web/state/store.ts
// 门禁归属: src/web/state/sync-controller.ts
// 门禁归属: src/refresh/rooms/host/probe-handler.ts
// 门禁归属: src/refresh/kernel/budget-admission.ts
// 门禁归属: src/tracker/rooms/github/support/read-log.ts
// 门禁归属: src/host/namingGuardian.ts
//
// 跑法（在插件根目录；不需要先构建，本门禁跑的是真源码）：
//   node --import ./scripts/ts-hook.mts tests/verify-1418-probe-cost-and-failure.ts
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { sourceText } from './lib/source-text.ts'
import { PAGINATION } from '../src/tracker/contract/pagination.js'
import { ERROR_KIND } from '../src/tracker/contract/vocabulary.js'
import { listIssuesPage } from '../src/tracker/rooms/github/read/page.js'
import { LIST_PAGE_QUERY, LIST_PAGE_QUERY_WITH_LABELS } from '../src/tracker/rooms/github/channels/graphql/queries.js'
import { ghVerdictOf } from '../src/tracker/rooms/github/support/errors.js'
import { createIssueList } from '../src/refresh/rooms/host/issue-list-fetch.js'
import { createProbeHandler } from '../src/refresh/rooms/host/probe-handler.js'
import { decideByBudget } from '../src/refresh/kernel/budget-admission.js'
import { refusalTextRef } from '../src/refresh/rooms/host/refusal-messages.js'
import { createClientStore } from '../src/web/state/store.js'
import { createSyncController } from '../src/web/state/sync-controller.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

let failed = false
let total = 0
const check = function (ok: any, msg: string, got?: any): void {
  total += 1
  console.log((ok ? '  PASS ' : '  FAIL ') + msg + (got === undefined ? '' : '（实得 ' + String(got) + '）'))
  if (!ok) failed = true
}
const tick = function (): Promise<void> {
  return new Promise(function (resolve) { setTimeout(resolve, 0) })
}
const noop = function (): void {}

// 一次 gh 回包里「一页票」的最小形状（page.ts 只读三层：errors / data.repository.issues）。
const pageJson = function (opts?: any): string {
  const bag: any = opts || {}
  const items = bag.items || []
  const next = bag.next || null
  return JSON.stringify({
    data: { repository: { issues: {
      nodes: items,
      totalCount: typeof bag.total === 'number' ? bag.total : items.length,
      pageInfo: { hasNextPage: !!next, endCursor: next },
    } } },
  })
}
// gh 参数里找某个「前缀=值」那一格，返回它的值；找不到回 null。
const argValueOf = function (args: string[], prefix: string): string | null {
  for (let i = 0; i < args.length; i++) {
    if (typeof args[i] === 'string' && args[i].indexOf(prefix + '=') === 0) return args[i].slice(prefix.length + 1)
  }
  return null
}
// 某个「前缀=值」那一格前面挂的是 -F（类型推断）还是 -f（原始字符串）。
const flagOf = function (args: string[], prefix: string): string {
  for (let i = 0; i < args.length; i++) {
    if (typeof args[i] === 'string' && args[i].indexOf(prefix + '=') === 0) return i > 0 ? args[i - 1] : ''
  }
  return ''
}

// ---------------------------------------------------------------------------------------------
// A. 发给远端的单页条数与 since 窗口；实测拒绝原文的判档
// ---------------------------------------------------------------------------------------------
const partA = async function (): Promise<void> {
  console.log('#1418 A. 单页条数不超过连接上限、since 窗口进 argv、整页拒绝归不支持档')

  // 房间的出站能力由宿主注入 ctx.outbound（#1159）；夹具挂生产那一份，证明注入进来的端口真能用。
  const outboundMod: any = await import(pathToFileURL(path.join(ROOT, 'src/refresh/rooms/host/outbound-control.ts')).href)
  const outbound = outboundMod.createOutboundControl()
  const calls: any[] = []
  let nextResult: any = null
  // A8 要用「第一次被拒、第二次成功」这两拍：队列里排好的回包优先于 nextResult。
  let execQueue: any[] = []
  // 降级那一行 read.degraded 要能看到字段：把 ctx 的日志口接到这个数组上。
  const logged: any[] = []
  const fakeExec = async function (cmd: any, args: any, execOpts: any): Promise<any> {
    calls.push({ cmd: cmd, args: Array.prototype.slice.call(args), execOpts: execOpts })
    if (execQueue.length) return execQueue.shift()
    return nextResult || { stdout: pageJson(), stderr: '', code: 0 }
  }
  const ctx: any = {
    outbound: outbound,
    platform: { resolveExecutable: async function (): Promise<string> { return 'gh' } },
    exec: fakeExec,
    cwd: '.',
    logEvent: function (level: string, event: string, fields: any): void { logged.push({ level: level, event: event, fields: fields }) },
    isEnabled: function (): boolean { return false },
  }
  const repo: any = { backend: 'github', refId: 'FeatherHunter/dsh-mattpocock-skills-deck', name: 'dsh-mattpocock-skills-deck', url: '' }

  // 查询文本本身先钉两处：窗口变量已声明、filterBy 真的用它（变量声明了却没用，等于没窗口）。
  check(LIST_PAGE_QUERY.indexOf('$since:DateTime') >= 0, 'A、整仓列表查询声明了 $since:DateTime')
  check(LIST_PAGE_QUERY.indexOf('filterBy:{since:$since}') >= 0, 'A、整仓列表查询用 filterBy.since 把窗口交给服务端')
  check(LIST_PAGE_QUERY_WITH_LABELS.indexOf('$since:DateTime') >= 0 && LIST_PAGE_QUERY_WITH_LABELS.indexOf('labels:$labels, since:$since') >= 0,
    'A、带标签筛的那条查询同样带 since 窗口（两条路不能一条有、一条没有）')

  // A1. 界面按分页契约要 200 行，发给远端的 first 必须是契约页大小（连接上限是硬顶，页大小只许比它小）。
  calls.length = 0
  let r: any = await listIssuesPage(repo, undefined, { limit: PAGINATION.github.limitMax }, ctx)
  check(r && r.ok === true, 'A、limit=200 的那一页取数仍按正常回包返回', r && r.error && r.error.message)
  const firstArgs: string[] = calls.length ? calls[calls.length - 1].args : []
  check(argValueOf(firstArgs, 'first') === String(PAGINATION.github.listPageSize),
    'A、界面要 200 行时发给远端的 first 夹到连接上限 ' + PAGINATION.github.listPageSize, argValueOf(firstArgs, 'first'))
  check(flagOf(firstArgs, 'first') === '-F', 'A、first 仍用 -F（整型字段，不做字符串归一）')
  check(flagOf(firstArgs, 'owner') === '-f', 'A、owner 用 -f（#1375：纯数字账号不许被发成 JSON 数字）')

  // A2. since 窗口真的进了 argv，并且转成 UTC ISO 串再给远端。
  calls.length = 0
  r = await listIssuesPage(repo, { since: '2026-10-24T08:00:00+08:00' }, { limit: 100 }, ctx)
  const sinceArgs: string[] = calls.length ? calls[calls.length - 1].args : []
  check(argValueOf(sinceArgs, 'since') === '2026-10-24T00:00:00.000Z',
    'A、since 窗口进了 argv 且归一成 UTC ISO 串', argValueOf(sinceArgs, 'since'))
  check(flagOf(sinceArgs, 'since') === '-F', 'A、since 用 -F（DateTime 变量）')
  check(!!r && r.ok === true, 'A、带窗口的一页取数正常返回')

  // A3. 非法的窗口串不往房间塞：整页报错是故障，多翻几页是浪费，这里选后者。
  calls.length = 0
  await listIssuesPage(repo, { since: 'not-a-date' }, {}, ctx)
  const badSinceArgs: string[] = calls.length ? calls[calls.length - 1].args : []
  check(argValueOf(badSinceArgs, 'since') === null, 'A、非法 since 不发给远端（当作不设窗口）', argValueOf(badSinceArgs, 'since'))
  check(!!argValueOf(badSinceArgs, 'first'), 'A、没给 limit 时仍按契约缺省 50 发一页')

  // A4. 标签筛与状态筛走另一条查询，窗口同样跟着。
  calls.length = 0
  await listIssuesPage(repo, { labels: ['bug'], state: 'open', since: '2026-10-24T00:00:00.000Z' }, {}, ctx)
  const labelArgs: string[] = calls.length ? calls[calls.length - 1].args : []
  const labelQuery = argValueOf(labelArgs, 'query')
  check(labelQuery === LIST_PAGE_QUERY_WITH_LABELS, 'A、带标签筛时用带 labels 的那条查询')
  check((labelArgs || []).indexOf('states[]=OPEN') >= 0 && (labelArgs || []).indexOf('states[]=CLOSED') < 0,
    'A、state=open 只带 OPEN 一种状态')
  check((labelArgs || []).indexOf('labels[]=bug') >= 0, 'A、标签名进 labels[] 参数')
  check(argValueOf(labelArgs, 'since') === '2026-10-24T00:00:00.000Z', 'A、带标签筛时窗口照样进 argv')

  // A5. 回包里的游标与总数如实交回；下一页的游标原样进 after。
  calls.length = 0
  nextResult = { stdout: pageJson({ items: [], next: 'cursor-1', total: 42 }), stderr: '', code: 0 }
  r = await listIssuesPage(repo, undefined, { limit: 100 }, ctx)
  check(!!r && r.ok === true && r.data.nextCursor === 'cursor-1', 'A、回包说有下一页时把游标交回', r && r.data && r.data.nextCursor)
  check(!!r && r.ok === true && r.data.total === 42, 'A、回包里的总数原样交回', r && r.data && r.data.total)
  calls.length = 0
  await listIssuesPage(repo, undefined, { limit: 100, cursor: 'cursor-1' }, ctx)
  const cursorArgs: string[] = calls.length ? calls[calls.length - 1].args : []
  check(argValueOf(cursorArgs, 'after') === 'cursor-1', 'A、翻下一页时游标原样进 after')

  // A6. 实测那句整页拒绝：按退出码路径判档，必须归「不支持」档（重试无用）。
  const measured = 'gh: Requesting 200 records on the `issues` connection exceeds the `first` limit of 100 records.'
  nextResult = { stdout: '', stderr: measured, code: 1 }
  calls.length = 0
  r = await listIssuesPage(repo, undefined, { limit: 200 }, ctx)
  check(!!r && r.ok === false, 'A、整页被拒时取数如实失败')
  check(!!r && r.ok === false && r.error && r.error.kind === ERROR_KIND.UNSUPPORTED,
    'A、实测拒绝原文归「不支持」档（界面不该说「稍后再试」）', r && r.error && r.error.kind)
  check(!!r && r.ok === false && String((r.error && r.error.message) || '').indexOf('exceeds') >= 0,
    'A、失败回执里保留原话，人自己能看出是被拒了')
  nextResult = null

  // 判档表本身：实测样本必须正好落在它声明的档位；无关失败的档位不许被这条规则抢走。
  check(ghVerdictOf({ code: 1, text: measured }).kind === ERROR_KIND.UNSUPPORTED,
    'A、实测原文直接喂判档表 → 不支持档')
  check(ghVerdictOf({ text: 'EXCESSIVE_PAGINATION: Requesting 200 records' }).kind === ERROR_KIND.UNSUPPORTED,
    'A、GitHub 的 EXCESSIVE_PAGINATION 写法同样归不支持档')
  check(ghVerdictOf({ code: 1, text: 'HTTP 500: Internal Server Error' }).kind !== ERROR_KIND.UNSUPPORTED,
    'A、无关的 500 不被这条规则抢走（判据只认单页上限那句）')
  // #1571：GraphQL 变量类型对不上的两句真原话（-F 把纯数字 owner 发成 JSON 数字）→ 解析档，
  // 不许掉进兜底网络档；两句分别断言，将来只认一句也看得出来。
  check(ghVerdictOf({ code: 1, text: 'gh: Variable $owner of type String! was provided invalid value' }).kind === ERROR_KIND.PARSE,
    'A、变量类型不符的原文归解析档（#1571）')
  check(ghVerdictOf({ code: 1, text: 'Could not coerce value 654970 to String' }).kind === ERROR_KIND.PARSE,
    'A、值转不成 String 的原文归解析档（#1571）')
  check(ghVerdictOf({ code: 1, text: 'Could not resolve to a Repository with the name \'nope/nope\'.' }).kind === ERROR_KIND.NOTFOUND,
    'A、新规则不抢「解析不到仓库」的判档（顺序与归属没被破坏）')

  // A7. 连接上限只有一个真源：page.ts 的夹取值来自契约的分页表，不在房里另写一个数。
  const pageSrc = sourceText('src/tracker/rooms/github/read/page.ts')
  check(pageSrc.indexOf('PAGINATION.github.listPageSize') >= 0, 'A、单页上限取自契约分页表（listPageSize）')

  // A8. 远端说「一次要多了」时的分页降级：换更小的 first 重发、记住这个上限、下一拍直接按学到的上限发。
  //     这一组必须放在 A 组最后：学到上限之后进程内会一直按它发，前面的 A1–A4 都假定起点是契约页大小。
  const rejectPayload = JSON.stringify({ errors: [{ type: 'EXCESSIVE_PAGINATION', message: 'Requesting 50 records on the `issues` connection exceeds the `first` limit of 25 records.' }] })
  execQueue = [
    { stdout: rejectPayload, stderr: '', code: 0 },
    { stdout: pageJson({ items: [], next: null, total: 0 }), stderr: '', code: 0 },
  ]
  calls.length = 0
  r = await listIssuesPage(repo, undefined, { limit: 200 }, ctx)
  check(!!r && r.ok === true, 'A、远端只肯给更小的一页时，换小 first 重发后这一页能取回来', r && r.error && r.error.message)
  check(calls.length === 2, 'A、降级只重发一次（不是撞到同一条错就无限重试）', calls.length)
  const degradeArgs0: string[] = calls.length > 0 ? calls[0].args : []
  const degradeArgs1: string[] = calls.length > 1 ? calls[1].args : []
  check(argValueOf(degradeArgs0, 'first') === '50' && argValueOf(degradeArgs1, 'first') === '25',
    'A、第一次发 50、第二次按远端说的上限 25 重发', argValueOf(degradeArgs0, 'first') + '→' + argValueOf(degradeArgs1, 'first'))

  // 学到上限之后：新的一次调用一开始就发 25，不再拿 50 去撞一次。
  calls.length = 0
  r = await listIssuesPage(repo, undefined, { limit: 200 }, ctx)
  const learnedArgs: string[] = calls.length ? calls[0].args : []
  check(calls.length === 1 && argValueOf(learnedArgs, 'first') === '25',
    'A、这一页失败过一次之后，下一拍直接用学到的上限（不再重撞）', argValueOf(learnedArgs, 'first') + '/' + calls.length)

  // 降级这一趟必须落一行 read.degraded：reason、判档、前后条数四样都要读得出来。
  const degradeRow: any = logged.filter(function (l: any): boolean { return l && l.event === 'read.degraded' && l.fields && l.fields.reason === 'listPage:page-size' })[0]
  check(!!degradeRow, 'A、换页大小这一趟落了 read.degraded（listPage:page-size）')
  check(!!degradeRow && degradeRow.fields.kind === ERROR_KIND.UNSUPPORTED,
    'A、降级那行的判档写出 unsupported（重试无用、要换页大小）', degradeRow && degradeRow.fields && degradeRow.fields.kind)
  check(!!degradeRow && degradeRow.fields.limitBefore === 50 && degradeRow.fields.limitAfter === 25,
    'A、降级那行写出前后单页条数 50→25', degradeRow && degradeRow.fields && (degradeRow.fields.limitBefore + '→' + degradeRow.fields.limitAfter))
}

// ---------------------------------------------------------------------------------------------
// B. 刷新后台的索引扫描：窗口交给会话、单页条数跟随契约、窗口外的不进索引
// ---------------------------------------------------------------------------------------------
const partB = async function (): Promise<void> {
  console.log('#1418 B. 索引扫描把窗口交给会话、单页条数跟随契约')

  const seen: any[] = []
  const session: any = {
    listPage: async function (ref: any, filter: any, opts: any): Promise<any> {
      seen.push({ ref: ref, filter: filter, opts: opts })
      if (seen.length === 1) {
        return { ok: true, data: {
          items: [
            { key: '101', state: 'open', updatedAt: '2026-10-24T09:00:00.000Z' },
            // 窗口外的票：服务端按 since 筛过一轮，本地还要再比一次（两道都要在）。
            { key: '100', state: 'open', updatedAt: '2026-10-23T09:00:00.000Z' },
          ],
          nextCursor: 'p2', total: 2,
        } }
      }
      return { ok: true, data: { items: [{ key: '102', state: 'closed', updatedAt: '2026-10-24T10:00:00.000Z' }], nextCursor: null, total: 3 } }
    },
  }
  const deps: any = {
    openSession: async function (): Promise<any> { return { ok: true, backendId: 'github', call: async function (fn: any): Promise<any> { return fn(session, {}) } } },
    getRepoKey: async function (): Promise<any> { return { owner: 'FeatherHunter', name: 'dsh-mattpocock-skills-deck' } },
    setCache: noop, issueIndexFromSnapshot: function (): any { return null }, issueIndexChanged: function (): boolean { return false },
    rememberIssueIndex: noop, readDiskCache: function (): any { return null }, logCtx: {},
  }
  const list = createIssueList(deps)

  const sinceIso = '2026-10-24T08:00:00.000Z'
  let r: any = await list.fetchIssueIndex('/w', sinceIso)
  check(!!r && r.ok === true, 'B、带窗口的索引扫描正常返回', r && r.error && (r.error.error || r.error.kind))
  check(seen.length === 2, 'B、回包说有下一页就继续翻（两页都取了）', seen.length)
  check(!!seen[0] && !!seen[0].filter && seen[0].filter.since === sinceIso,
    'B、窗口原样交给会话（服务端只回更新过的票）', seen[0] && JSON.stringify(seen[0].filter))
  check(!!seen[0] && !!seen[0].opts && seen[0].opts.limit === PAGINATION.github.listPageSize,
    'B、单页条数跟随契约的 github.listPageSize（' + PAGINATION.github.listPageSize + '）', seen[0] && seen[0].opts && seen[0].opts.limit)
  check(!!seen[1] && !!seen[1].opts && seen[1].opts.cursor === 'p2', 'B、第二页把上一页的游标原样带上', seen[1] && seen[1].opts && seen[1].opts.cursor)
  check(!!r && r.ok === true && !!r.repo && r.repo.owner === 'FeatherHunter', 'B、回包带出仓库坐标（上层据此判串仓）')
  check(!!r && r.ok === true && Object.prototype.hasOwnProperty.call(r.index, '101'), 'B、窗口内的票进了索引')
  check(!!r && r.ok === true && !Object.prototype.hasOwnProperty.call(r.index, '100'), 'B、窗口外的票不进索引（本地再比一次）')
  check(!!r && r.ok === true && Object.prototype.hasOwnProperty.call(r.index, '102'), 'B、第二页的票也进索引')
  check(!!r && r.ok === true && r.index['102'] === 'CLOSED|2026-10-24T10:00:00.000Z', 'B、索引值仍是「状态|更新时间」的老口径')

  // 非法的窗口串不许往房间塞：多翻几页是浪费，整页报错是故障。
  seen.length = 0
  await list.fetchIssueIndex('/w', 'not-a-date')
  check(!!seen[0] && !!seen[0].filter && seen[0].filter.since === undefined,
    'B、非法窗口不交给房间（filter 里没有 since）', seen[0] && JSON.stringify(seen[0].filter))
  check(!!seen[0] && !!seen[0].opts && seen[0].opts.limit === PAGINATION.github.listPageSize,
    'B、没有窗口时单页条数仍是契约值')

  // 后台索引扫描另一处直接进房入口同样遵守契约页大小，不硬编码 limit: 200。
  // （原命名守护 src/host/namingGuardian.ts 已于阶段一随 DSH 壳退役，此处改为守护实际装配的 issue-list-fetch.ts。）
  const issueListSrc = sourceText('src/refresh/rooms/host/issue-list-fetch.ts')
  check(issueListSrc.indexOf('PAGINATION.github.listPageSize') >= 0,
    'B、issue-list-fetch.ts 索引扫描按契约页大小 PAGINATION.github.listPageSize 一页')
  check(issueListSrc.indexOf('limit: 200') < 0,
    'B、issue-list-fetch.ts 不向会话硬编码 limit: 200')
}

// ---------------------------------------------------------------------------------------------
// C. 原生 Web 客户端：探测/变化集失败进入 degraded 并保留旧快照，恢复后清空；只轮询当前激活工作区
// ---------------------------------------------------------------------------------------------
const partC = async function (): Promise<void> {
  console.log('#1418 C. 原生 Web 客户端失败可见（degraded + 保留旧快照 + 恢复清空 + 只探激活工作区）')

  const wsA = 'D:\\ws1418'
  const wsB = 'D:\\ws-other'
  const store = createClientStore({ initialCwd: '' })
  const snapshotA = { ok: true, maps: [], issues: [{ key: '1', title: '保留工单', state: 'OPEN' }] }
  const snapshotB = { ok: true, maps: [], issues: [{ key: '2', title: 'B仓工单', state: 'OPEN' }] }

  store.applySnapshotRead(wsA, { cwd: wsA, backendId: 'github', rev: 5, snapshot: snapshotA, updatedAt: 100 })
  store.applySnapshotRead(wsB, { cwd: wsB, backendId: 'github', rev: 8, snapshot: snapshotB, updatedAt: 100 })

  const rejectMsg = 'gh: Requesting 200 records on the `issues` connection exceeds the `first` limit of 100 records.'
  let failChanges: string | null = rejectMsg
  const polledCwds: string[] = []
  let hidden = false
  let epoch = 1
  const timerIds = new Map<number, () => void>()
  let nextTid = 1

  const fakeApi: any = {
    getSwitchEpoch: () => epoch,
    advanceSwitchEpoch: () => { epoch += 1; return epoch },
    subscribeConnection: () => () => {},
    subscribeRecovered: () => () => {},
    call: async (route: string, body: any) => {
      if (route === '/api/v1/prefs.get') return { ok: true, data: { prefs: {} } }
      if (route === '/api/v1/workspace.list') return { ok: true, data: { workspaces: [], resolvedCwd: wsA } }
      if (route === '/api/v1/workspace.attention') return { ok: true, data: { ok: true } }
      if (route === '/api/v1/checks.list') return { ok: true, data: { cwd: body.cwd, backendId: 'github', items: [], passed: 0, total: 0 } }
      if (route === '/api/v1/workspace.labelColors.list') return { ok: true, data: { rows: [] } }
      if (route === '/api/v1/snapshot.read') {
        return { ok: true, data: { cwd: body.cwd, backendId: 'github', rev: 5, snapshot: snapshotA, updatedAt: 200 }, meta: { rev: 5, degraded: false } }
      }
      return { ok: true, data: {} }
    },
    snapshotChanges: async (req: any) => {
      polledCwds.push(req.cwd)
      if (failChanges) return { ok: false, error: { code: 'internal_error', message: failChanges } }
      return { ok: true, data: { cwd: req.cwd, rev: req.sinceRev, changed: false, unchanged: true, etag: 'e5' } }
    },
  }
  const fakeHost: any = {
    initWorkspaces: async () => [wsA],
    getWorkspaceUris: async () => [],
    getConversationId: () => '',
    subscribeWorkspaceChanges: () => () => {},
    setTabTitle: () => {},
  }
  const ctrl = createSyncController({
    api: fakeApi,
    store,
    host: fakeHost,
    windowObj: { innerWidth: 420, innerHeight: 680, addEventListener() {}, removeEventListener() {} } as any,
    documentObj: { get hidden() { return hidden }, addEventListener() {}, removeEventListener() {} } as any,
    ResizeObserverCtor: null,
    setIntervalImpl: (fn) => { const id = nextTid++; timerIds.set(id, fn); return id as any },
    clearIntervalImpl: (id) => { timerIds.delete(Number(id)) },
  })
  await ctrl.start()

  await ctrl.pollOnce()
  const bA = store.getWorkspaceBucket(wsA)!
  const bB = store.getWorkspaceBucket(wsB)!
  check(bA.syncState === 'degraded' && String(bA.lastError || '').indexOf('exceeds the `first` limit') >= 0,
    'C1 变化集探测失败时进入 degraded 并保存原因到 lastError', bA.syncState + '/' + bA.lastError)
  check(bA.snapshot === snapshotA, 'C2 探测失败不丢掉已有快照（界面不空白）')
  check(bB.syncState === 'idle' && !bB.lastError, 'C3 别的工作区不被误伤')
  check(polledCwds.length === 1 && polledCwds[0] === wsA, 'C4 一拍只探当前激活工作区（不轮询 wsB）', polledCwds)

  failChanges = null
  await ctrl.pollOnce()
  check(store.getWorkspaceBucket(wsA)?.syncState === 'idle' && store.getWorkspaceBucket(wsA)?.lastError === null,
    'C5 探测恢复后回到 idle 且清空 lastError')

  hidden = true
  ctrl.recheckVisibility()
  check(!ctrl.isVisible() && timerIds.size === 0, 'C6 隐藏后立刻停掉轮询定时器，隐藏态零新增请求')
  ctrl.stop()

  // D1. 宿主这层不许把判档丢掉：索引扫描回的是 {kind, error}，探针回包要原样带出 errorKind。
  const probeHandler: any = createProbeHandler({
    canonicalKey: async function (c: any): Promise<any> { return c },
    selectEarly: async function (): Promise<any> { return { backendId: 'github' } },
    isComposerSelection: function (): boolean { return false },
    getTrackerRegistry: async function (): Promise<any> { return { get: function (): any { return null } } },
    getPlatform: async function (): Promise<any> { return {} },
    ctx: { get: function (): any { return null } },
    fetchIssueIndexWindowed: async function (): Promise<any> { return { ok: false, error: { kind: 'unsupported', error: '整页被拒' } } },
    issueIndexChanged: function (): boolean { return false },
    rememberIssueIndex: noop, commitIssueIndex: noop,
    getCache: function (): any { return null }, setCache: noop,
    lastIssueIndexByRepo: {}, lastProbeAtByRepo: {},
    deltaRefresh: async function (): Promise<any> { return null },
    errText: function (e: any): string { return e && typeof e === 'object' ? String(e.message || e.error || '') : String(e) },
  })
  const probeRes: any = await probeHandler.handleProbe({ cwd: 'D:/ws1418' })
  check(!!probeRes && probeRes.ok === false, 'D、索引扫描失败时探针如实回报失败', probeRes && probeRes.error)
  check(!!probeRes && probeRes.errorKind === 'unsupported',
    'D、探针回包带出判档（宿主边界不许把 kind 压成一句话丢掉）', probeRes && probeRes.errorKind)
  check(!existsSync(path.join(ROOT, 'src', 'refresh', 'rooms', 'client')), 'D、旧客户端 src/refresh/rooms/client 已物理退役')

  // D4（#1753）：composer 选择（GitLab / markdown）走 list 探针时，房间上下文里必须带执行器。
  //   缺陷现场是 composer 分支只给了 cwd / platform / fs，glabClient 见到空 exec 直接按 127 回，
  //   外面又把 127 归成 network，界面于是每 5 秒重试并常驻「刷新失败，正在重试」。
  //   这一组同时钉住两头：接了执行器要真走到宿主那一根线；漏传时要报「装配缺件」（env），不许发请求。
  const composerExecCalls: any[] = []
  const mkComposerProbe = function (withExec: boolean): any {
    const listed: any[] = []
    const tracker: any = {
      list: function (ref: any, opts: any, opCtx: any): any {
        listed.push({ ref: ref, opts: opts, opCtx: opCtx })
        // 真 GitLab 房在 list 里会经 opCtx.exec 起 glab；桩照同一条线走，证明接上的就是这一根。
        return Promise.resolve(opCtx.exec('glab', ['api', 'projects/1/issues'], {})).then(function (res: any): any {
          if (res && res.code === 0) return { ok: true, data: [{ key: 1, state: 'opened' }] }
          return { ok: false, error: { kind: 'network', message: 'glab 失败' } }
        })
      },
    }
    const deps: any = {
      canonicalKey: async function (c: any): Promise<any> { return c },
      selectEarly: async function (): Promise<any> { return { backendId: 'gitlab' } },
      isComposerSelection: function (sel: any): boolean { return !!sel && sel.backendId === 'gitlab' },
      getTrackerRegistry: async function (): Promise<any> {
        return {
          get: function (): any { return tracker },
          describe: function (): any { return { backend: 'gitlab', refId: 'group/project', name: 'group/project', url: '' } },
        }
      },
      getPlatform: async function (): Promise<any> { return { resolveExecutable: async function (): Promise<string> { return 'glab' } } },
      ctx: { get: function (): any { return null } },
      fetchIssueIndexWindowed: async function (): Promise<any> { return { ok: false, error: { kind: 'unsupported', error: 'composer 选择不该走到 GitHub 那条路' } } },
      issueIndexChanged: function (): boolean { return false },
      rememberIssueIndex: noop, commitIssueIndex: noop,
      getCache: function (): any { return null }, setCache: noop,
      lastIssueIndexByRepo: {}, lastProbeAtByRepo: {},
      deltaRefresh: async function (): Promise<any> { return null },
      takeWritePatch: async function (): Promise<any> { return null },
      errText: function (e: any): string { return e && typeof e === 'object' ? String(e.message || e.error || '') : String(e) },
      detectionExec: async function (cmd: any, args: any, opts: any, via: any): Promise<any> {
        composerExecCalls.push({ cmd: cmd, args: args, opts: opts, via: via })
        return { stdout: '[]', stderr: '', code: 0 }
      },
    }
    if (!withExec) delete deps.detectionExec
    return { handler: createProbeHandler(deps), listed: listed }
  }
  const composerOk: any = mkComposerProbe(true)
  const okRes: any = await composerOk.handler.handleProbe({ cwd: 'D:/ws1753' })
  check(!!okRes && okRes.ok === true, 'D、composer 探针经执行器取数后回 ok:true', okRes && String(okRes.error || JSON.stringify(okRes).slice(0, 120)))
  const listedOk: any = composerOk.listed[0]
  check(!!listedOk && typeof listedOk.opCtx.exec === 'function',
    'D、composer 探针交给 list 的上下文里 exec 是函数（#1753 的缺口）', listedOk && typeof listedOk.opCtx.exec)
  check(composerExecCalls.length === 1 && composerExecCalls[0].cmd === 'glab' && composerExecCalls[0].via === 'probe',
    'D、list 里起的那条命令真走到宿主执行器，via 记 probe', composerExecCalls.map(function (c: any): string { return c.cmd + '/' + c.via }).join('|'))
  const composerNoExec: any = mkComposerProbe(false)
  const noExecRes: any = await composerNoExec.handler.handleProbe({ cwd: 'D:/ws1753' })
  check(!!noExecRes && noExecRes.ok === false && noExecRes.errorKind === 'env',
    'D、宿主漏传执行器时探针报 env 档（不把装配缺件说成网络故障）', noExecRes && (noExecRes.ok + '/' + noExecRes.errorKind))
  check(composerNoExec.listed.length === 0,
    'D、装配缺件时不发 list 请求（不在缺件时白打一趟）', composerNoExec.listed.length)

  // -------------------------------------------------------------------------------------------
  // E（#1418 P1）：按族裁决与见底文案（REST 见底不停读、只按真通道判与恢复时刻）
  // -------------------------------------------------------------------------------------------
  console.log('#1418 E. P1：按族裁决（REST 见底不停读）与恢复时刻')

  // E5. 按族裁决：按「这一次操作真正会出的通道」判，连前置读一起算——
  //   双渠道读两族任一有余即可、计划只剩哪族就走哪族（#1765）；单渠道读只看那一族；
  //   改票 / 关票 / 父子边只看 GraphQL；建票两族都要（写 REST、建前锚回查 GraphQL）；
  //   评论与阻塞边两条路任一。文案点名是哪种额度、还剩多少、约几点恢复；名单外的操作两族都看。
  const limitsE: any = {
    pluginShareOfRemaining: 0.35,
    hourlyAllowance: function (n: number): number { return n },
    writeReserve: function (a: number): number { return Math.floor(a * 0.3) },
    // #1527：AI 工具的保底线按服务端上限的 5% 算。
    aiToolFloor: function (n: number): number { return Math.floor(n * 0.05) },
    tierFor: function (): string { return 'green' },
  }
  const twoE: any = { kind: 'two-buckets', countsRequests: true, countsPoints: true, independentBuckets: true }
  const readingE = function (rest: number, graphql: number, restResetAt?: number): any {
    return { known: true, kind: 'two-buckets', buckets: {
      rest: { remaining: rest, limit: 5000, resetAt: restResetAt },
      graphql: { remaining: graphql, limit: 5000 },
    } }
  }
  // #1527：上限 5000 的保底是 250（服务端上限的 5%）；200 见底、1400 充足。
  const restDeadRead: any = decideByBudget({ op: 'list', budget: twoE, reading: readingE(200, 1400), canWrite: true }, limitsE)
  check(restDeadRead.allowed === true && JSON.stringify(restDeadRead.channels) === '["graphql"]',
    'E、REST 见底时双渠道读改走 GraphQL（#1765：计划只剩 GraphQL）', restDeadRead.reason + '/' + JSON.stringify(restDeadRead.channels))
  const restDeadWrite: any = decideByBudget({ op: 'create', budget: twoE, reading: readingE(200, 1400, 1790000000000), canWrite: true }, limitsE)
  check(restDeadWrite.allowed === false && String(restDeadWrite.message || '').indexOf('REST 请求') >= 0,
    'E、写操作被 REST 桶拦下，文案点名 REST 请求：' + String(restDeadWrite.message || ''))
  check(/约 \d\d:\d\d 恢复/.test(String(restDeadWrite.message || '')),
    'E、见底文案写出恢复时刻：' + String(restDeadWrite.message || ''))
  const graphqlDeadRead: any = decideByBudget({ op: 'get', budget: twoE, reading: readingE(1400, 200), canWrite: true }, limitsE)
  check(graphqlDeadRead.allowed === true && JSON.stringify(graphqlDeadRead.channels) === '["rest"]',
    'E、GraphQL 见底时双渠道读改走 REST（#1765 要修的主症状：不再整笔拦下）', graphqlDeadRead.reason + '/' + JSON.stringify(graphqlDeadRead.channels))
  const bothDeadRead: any = decideByBudget({ op: 'get', budget: twoE, reading: readingE(200, 200), canWrite: true }, limitsE)
  check(bothDeadRead.allowed === false && String(bothDeadRead.message || '').indexOf('两种额度都不够') >= 0,
    'E、两族都见底时双渠道读拦下，文案点名两种额度：' + String(bothDeadRead.message || ''))
  const graphqlOnlyDeadRead: any = decideByBudget({ op: 'listMaps', budget: twoE, reading: readingE(1400, 200), canWrite: true }, limitsE)
  check(graphqlOnlyDeadRead.allowed === false && String(graphqlOnlyDeadRead.message || '').indexOf('GraphQL 点数') >= 0,
    'E、只走 GraphQL 的读（地图清单）在 GraphQL 见底时拦下并点名 GraphQL 点数：' + String(graphqlOnlyDeadRead.message || ''))
  // 建票不只花 REST：写之前必跑幂等锚回查（gh search issues / gh issue list，都是 GraphQL），
  // 所以 GraphQL 见底时建票会卡在回查上，闸必须在放行前就拦住（复核第二轮补）。
  const graphqlDeadWrite: any = decideByBudget({ op: 'create', budget: twoE, reading: readingE(1400, 200), canWrite: true }, limitsE)
  check(graphqlDeadWrite.allowed === false && String(graphqlDeadWrite.message || '').indexOf('GraphQL 点数') >= 0,
    'E、GraphQL 见底时建票被拦下并点名 GraphQL 点数（建前锚回查走 GraphQL）', graphqlDeadWrite.reason + '/' + String(graphqlDeadWrite.message || ''))
  // #1418 P1 复核 c1：写操作的通道按真实出站算 —— 改票 / 关票 / 标签 / 认领走 gh issue edit（GraphQL），
  //   REST 见底时它们照做；评论、阻塞边还有退路，只有两条路都见底才拦。
  const restDeadEdit: any = decideByBudget({ op: 'update', budget: twoE, reading: readingE(200, 1400), canWrite: true }, limitsE)
  check(restDeadEdit.allowed === true, 'E、REST 见底时改票照常放行（gh issue edit 内部发 GraphQL）', restDeadEdit.reason)
  const restDeadComment: any = decideByBudget({ op: 'comment', budget: twoE, reading: readingE(200, 1400), canWrite: true }, limitsE)
  check(restDeadComment.allowed === true, 'E、REST 见底时评论照常放行（还能回落 gh issue comment 的 GraphQL 通道）', restDeadComment.reason)
  const graphqlDeadEdit: any = decideByBudget({ op: 'update', budget: twoE, reading: readingE(1400, 200), canWrite: true }, limitsE)
  check(graphqlDeadEdit.allowed === false && String(graphqlDeadEdit.message || '').indexOf('GraphQL 点数') >= 0,
    'E、改票只走 GraphQL：GraphQL 见底时拦下并点名 GraphQL 点数', graphqlDeadEdit.message)
  const bothDeadComment: any = decideByBudget({ op: 'comment', budget: twoE, reading: readingE(200, 200), canWrite: true }, limitsE)
  check(bothDeadComment.allowed === false && String(bothDeadComment.message || '').indexOf('两种额度都不够') >= 0,
    'E、两条通道都见底的评论拦下并如实说两种额度都不够', bothDeadComment.message)
  // 父子边：REST 退路只在老版本 gh 不认 --parent 时才走（graph.ts 的 unknown-flag 分支），配额耗尽不会换路，
  // 所以它是 GraphQL-only —— GraphQL 见底时 REST 再有余也得拦（复核第二轮补）。
  const restDeadLink: any = decideByBudget({ op: 'setParent', budget: twoE, reading: readingE(200, 1400), canWrite: true }, limitsE)
  check(restDeadLink.allowed === true, 'E、REST 见底时父子边照常放行（前置读与写都在 GraphQL 上）', restDeadLink.reason)
  const graphqlDeadLink: any = decideByBudget({ op: 'setParent', budget: twoE, reading: readingE(1400, 200), canWrite: true }, limitsE)
  check(graphqlDeadLink.allowed === false && String(graphqlDeadLink.message || '').indexOf('GraphQL 点数') >= 0,
    'E、GraphQL 见底时父子边被拦下（REST 退路不会因配额耗尽而换路）', graphqlDeadLink.reason + '/' + String(graphqlDeadLink.message || ''))
  // 评论：REST 主路失败会无条件回落 gh issue comment（GraphQL），所以 REST 见底、GraphQL 有余时照做。
  const graphqlDeadComment: any = decideByBudget({ op: 'comment', budget: twoE, reading: readingE(1400, 200), canWrite: true }, limitsE)
  check(graphqlDeadComment.allowed === true, 'E、GraphQL 见底时评论照常放行（先走 REST 主路）', graphqlDeadComment.reason)
  // 见底文案要写出还剩多少（与闸的拒绝文案同一个口径：额度 + 剩余 + 恢复时刻）。
  check(String(restDeadWrite.message || '').indexOf('还剩') >= 0,
    'E、见底文案写出还剩多少：' + String(restDeadWrite.message || ''))
  const unknownFam: any = decideByBudget({ op: 'switch-backend', budget: twoE, reading: readingE(200, 1400), canWrite: true }, limitsE)
  check(unknownFam.allowed === false, 'E、族不明的操作保守按两族都看（REST 见底就推迟）', unknownFam.reason)
  const noResetMsg: string = String(decideByBudget({ op: 'create', budget: twoE, reading: readingE(200, 1400), canWrite: true }, limitsE).message || '')
  check(noResetMsg.indexOf('恢复') < 0, 'E、读数没带恢复时刻时文案不编时刻：' + noResetMsg)

  // E6. 闸自己那条拒绝文案（不是裁决那一句）：见底时要写出缺的是哪一种额度、什么时候恢复、还剩多少。
  const refusal: string = refusalTextRef(
    { reason: 'ai-tool-below-remaining', points: 5, requests: 3, bucket: 'rest', resetAt: 1790000000000, now: 1790000000000 - 120000, floor: 250, limit: 5000, serverRemaining: 12 },
    { points: 0, requests: 0 },
    { shards: 2, perShard: 5 },
    { aiToolMaxPointsPerCall: 100, aiToolMaxRequestsPerCall: 100 },
  )
  check(refusal.indexOf('REST 请求') >= 0 && /约 [0-9][0-9]:[0-9][0-9] 恢复/.test(refusal) && refusal.indexOf('服务端还剩 12 条') >= 0,
    'E、闸拒绝文案点名缺的额度、恢复时刻与剩余量：' + refusal)
}

async function main(): Promise<void> {
  await partA()
  await partB()
  await partC()
}

main().then(function (): void {
  console.log('')
  if (failed) console.log('FAIL：' + total + ' 条断言里有失败')
  else console.log('OK：' + total + ' 条断言全部通过')
  if (failed) process.exitCode = 1
}).catch(function (e: any): void {
  console.log('FAIL：门禁自己抛错 —— ' + String((e && e.stack) || e))
  process.exitCode = 1
})
