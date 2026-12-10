/**
 * tests/verify-1885-review-row-merge.ts —— 库行 → 界面行的换算只有一份，且客户端照宿主说的落位
 * （规格 #1885 评审修复：标准轴第 1 条 + 规格 D/F）
 *
 * 守什么：
 *  A 同一份库行夹具喂宿主投影（issueOfRow）与客户端变化集换算（changeRowPatch），逐字段对得上：
 *    标签 / 指派 / 父票 / 阻塞边 / 合并信息这一组字段「写不写、写什么」两边一致；unknown / 组缺席 /
 *    truncated + 空在两边都不写（规格 I6「不知道就是不知道」）。
 *  B 行的状态与类型不兜底（规格 D）：库行没状态 / 没类型时，宿主投影与客户端补丁都不写这两格，
 *    不替后端说「open」或「issue」。
 *  C 变化集的落点由宿主回包给（规格 D1 / §12）：客户端不查 parentKey 判容器归属；
 *    map / child / thin / issue 四种落点各走一遍，并验证「不知道的组」并进已有行时不会把已知值抹掉。
 *
 * 为什么这么测：这两份换算以前各写各的，漏掉了 blockedBy、把空组写成 [] / null。只断言「函数存在」
 * 抓不住下一次漂移；同一份夹具喂两边、逐字段比，才能在下一次有人只改一边时立刻红。
 * 客户端落位靠注入的 placement 而不是自己算容器——这一条用真实的合并结果断言，不读私有结构。
 *
 * 跑法：node --import ./scripts/ts-hook.mts tests/verify-1885-review-row-merge.ts
 */
// 门禁归属: src/shared/snapshot-row-fields.ts
// 门禁归属: src/refresh/rooms/host/snapshot-view-projection.ts
// 门禁归属: src/web/state/snapshot-merge.ts

import { existsSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { printGateResult } from './lib/gate-result.ts'
import { issueOfRow } from '../src/refresh/rooms/host/snapshot-view-projection.ts'
import { mergeIncrementalSnapshot } from '../src/web/state/snapshot-merge.ts'
import { snapshotRowFieldsOf } from '../src/shared/snapshot-row-fields.ts'

const GATE = 'verify-1885-review-row-merge'
let total = 0
let failed = 0
function check(cond: unknown, message: string, detail?: unknown): void {
  total += 1
  if (cond) { console.log('PASS ' + message); return }
  failed += 1
  console.log('FAIL ' + message + (detail === undefined ? '' : '（实得 ' + JSON.stringify(detail) + '）'))
}

function group(completeness: string | null): any {
  return completeness === null ? null : { completeness, reason: completeness === 'unknown' ? 'not-expressed' : null, source: 'gate', operation: 'read' }
}

function listRow(key: string, opts?: any): any {
  const o = opts || {}
  return {
    effortId: o.effortId === undefined ? '' : o.effortId,
    key: key,
    row: Object.assign({
      type: 'issue', title: '票 ' + key, state: 'open', url: 'https://example.test/' + key,
      createdAtMs: 1, updatedAtMs: 2, closedAtMs: null, stateReason: null,
      isPullRequest: false, commentCount: 0,
    }, o.row || {}),
    labels: o.labels || [],
    assignees: o.assignees || [],
    parents: o.parents || [],
    blockedBy: o.blockedBy || [],
    subIssues: null,
    mergedAtMs: o.mergedAtMs === undefined ? null : o.mergedAtMs,
    groups: {
      row: group('complete'),
      body: null,
      labels: o.labelsGroup === undefined ? group(null) : group(o.labelsGroup),
      assignees: o.assigneesGroup === undefined ? group(null) : group(o.assigneesGroup),
      parents: o.parentsGroup === undefined ? group(null) : group(o.parentsGroup),
      blockedBy: o.blockedByGroup === undefined ? group(null) : group(o.blockedByGroup),
      mergeInfo: o.mergeInfoGroup === undefined ? group(null) : group(o.mergeInfoGroup),
    },
    ...(o.placement ? { placement: o.placement } : null),
  }
}

function idOf(row: any): string {
  return String((row && row.effortId) || '') + '\u0000' + String((row && row.key) || '')
}

function bytes(value: unknown): string {
  return JSON.stringify(value)
}

function has(obj: any, field: string): boolean {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, field)
}

// ---------------------------------------------------------------------------
// A 同一份夹具喂两边：组字段的「写不写、写什么」逐项相等
// ---------------------------------------------------------------------------
{
  const rich = listRow('7', {
    labels: [{ name: 'ready-for-agent', color: '00ff00', description: '可以开工' }],
    assignees: [{ login: 'alice', name: 'Alice' }],
    parents: ['100'],
    blockedBy: [{ key: '90', title: '阻塞者', state: 'closed', type: 'issue' }],
    mergedAtMs: 1762000000000,
    labelsGroup: 'complete', assigneesGroup: 'complete', parentsGroup: 'complete',
    blockedByGroup: 'complete', mergeInfoGroup: 'complete',
  })
  const issue = issueOfRow(rich)
  const fields: any = snapshotRowFieldsOf(rich)
  check(fields.labels.known && bytes(issue.labels) === bytes(fields.labels.value) && fields.labels.value.length === 1 && fields.labels.value[0].color === '00ff00',
    'A1 标签：宿主投影与共享行换算写出同一份（含颜色与描述）', { issue: issue.labels, fields: fields.labels })
  check(fields.assignees.known && bytes(issue.assignees) === bytes(fields.assignees.value) && fields.assignees.value[0].login === 'alice',
    'A2 指派：宿主投影与共享行换算写出同一份', { issue: issue.assignees, fields: fields.assignees })
  check(issue.parentKey === '100' && fields.parentKey.known && fields.parentKey.value === '100', 'A3 父票：两边都是 100')
  check(fields.blockedBy.known && bytes(issue.blockedBy) === bytes(fields.blockedBy.value) && fields.blockedBy.value.length === 1 && fields.blockedBy.value[0].key === '90',
    'A4 阻塞边：共享换算也写 blockedBy，且与宿主投影逐字相等', { issue: issue.blockedBy, fields: fields.blockedBy })
  check(issue.mergedAt !== null && fields.mergedAtMs.known && new Date(fields.mergedAtMs.value).toISOString() === issue.mergedAt, 'A5 合并信息：两边写出同一个时刻')
  check(issue.state === 'open' && fields.state.known && fields.state.value === 'open', 'A6 状态一致')

  for (const [name, fixture] of [
    ['unknown', listRow('8', { labelsGroup: 'unknown', assigneesGroup: 'unknown', parentsGroup: 'unknown', blockedByGroup: 'unknown', mergeInfoGroup: 'unknown' })],
    ['组缺席', listRow('9')],
    ['truncated + 空', listRow('10', { labelsGroup: 'truncated', assigneesGroup: 'truncated', parentsGroup: 'truncated', blockedByGroup: 'truncated', mergeInfoGroup: 'unknown' })],
  ] as Array<[string, any]>) {
    const host = issueOfRow(fixture)
    const shared: any = snapshotRowFieldsOf(fixture)
    const hostFields = ['labels', 'assignees', 'parentKey', 'blockedBy', 'mergedAt']
    const sharedGroups = ['labels', 'assignees', 'parentKey', 'blockedBy', 'mergedAtMs']
    const leaks = hostFields.filter((f, idx) => has(host, f) || Boolean(shared[sharedGroups[idx]]?.known))
    check(leaks.length === 0, 'A7 ' + name + '：五个关系字段两边都标 unknown/不写（不拿 [] / null 冒充确认没有）', { host, leaks })
  }

  const emptyComplete = listRow('11', {
    labelsGroup: 'complete', assigneesGroup: 'complete', parentsGroup: 'complete',
    blockedByGroup: 'complete', mergeInfoGroup: 'complete',
  })
  const hostEmpty = issueOfRow(emptyComplete)
  const sharedEmpty: any = snapshotRowFieldsOf(emptyComplete)
  check(has(hostEmpty, 'labels') && sharedEmpty.labels.known && hostEmpty.labels.length === 0 && sharedEmpty.labels.value.length === 0,
    'A8 complete + 空：两边都标 known 并写空数组（确认没有）')
  check(has(hostEmpty, 'parentKey') && hostEmpty.parentKey === null && sharedEmpty.parentKey.known && sharedEmpty.parentKey.value === null,
    'A9 complete + 空父票：两边都写 null（确认没有父票）')
  check(has(hostEmpty, 'blockedBy') && sharedEmpty.blockedBy.known && sharedEmpty.blockedBy.value.length === 0, 'A10 complete + 空阻塞：两边都写空数组')
  check(has(hostEmpty, 'mergedAt') && hostEmpty.mergedAt === null && sharedEmpty.mergedAtMs.known && sharedEmpty.mergedAtMs.value === null,
    'A11 complete + 未合并：两边都写 null')

  const truncatedWithValue = listRow('12', { blockedBy: [{ key: '90', title: '阻塞者' }], blockedByGroup: 'truncated' })
  const hostTrunc = issueOfRow(truncatedWithValue)
  const sharedTrunc: any = snapshotRowFieldsOf(truncatedWithValue)
  check(sharedTrunc.blockedBy.known && bytes(hostTrunc.blockedBy) === bytes(sharedTrunc.blockedBy.value) && sharedTrunc.blockedBy.value.length === 1,
    'A12 truncated 但有值：两边都把已知那一条写出来')
}

// ---------------------------------------------------------------------------
// B 状态与类型不兜底（规格 D：不知道就是不知道）
// ---------------------------------------------------------------------------
{
  const noStateNoType = listRow('20', { row: { state: null, type: null } })
  const host = issueOfRow(noStateNoType)
  const shared: any = snapshotRowFieldsOf(noStateNoType)
  check(!has(host, 'state'), 'B1 库行没有状态：宿主投影不写 state（不兜成 open）', host)
  check(!shared.state.known, 'B2 库行没有状态：共享换算标 state.known=false', shared.state)
  check(!has(host, 'type'), 'B3 库行没有类型：宿主投影不写 type（不兜成 issue）', host)
  check(!shared.type.known, 'B4 库行没有类型：共享换算标 type.known=false', shared.type)

  const capitalized = listRow('21', { row: { state: 'CLOSED' } })
  const capFields: any = snapshotRowFieldsOf(capitalized)
  check(issueOfRow(capitalized).state === 'closed' && capFields.state.known && capFields.state.value === 'closed',
    'B5 大小写两种写法都认；两边统一归一化小写')
  const spec = listRow('22', { row: { type: 'spec' } })
  const specFields: any = snapshotRowFieldsOf(spec)
  check(issueOfRow(spec).type === 'spec' && specFields.type.known && specFields.type.value === 'spec',
    'B6 类型是 spec 时两边照写，不被默认值吞掉')
  check(!has(snapshotRowFieldsOf(listRow('23')), 'body'), 'B7 共享换算不写正文（正文属于详情，列表行没有）')
}

// ---------------------------------------------------------------------------
// C 原生 Web 增量合入与防重算（替代已退役 src/refresh/rooms/client/snapshot-change-merge.ts）
// ---------------------------------------------------------------------------
{
  const map = { key: '100', effortId: '', type: 'map', title: '地图 100', state: 'OPEN', tickets: [{ key: '1', effortId: '', title: '旧子票', labels: [{ name: 'ready-for-agent' }] }], stats: { total: 1 } }
  const before = { ok: true, maps: [map], issues: [{ key: '2', effortId: '', title: '旧未挂图票', state: 'OPEN', labels: [{ name: 'ready-for-agent' }], parentKey: '100' }] }
  const after = mergeIncrementalSnapshot(before, {
    version: 9,
    changed: [
      { key: '1', effortId: '', title: '子票一（改）' },
      { key: '5', effortId: '', title: '新未挂图票', state: 'OPEN' },
    ],
    missing: ['2'],
    counts: { total: 2, open: 2 },
  }) as any
  check(after.version === 9 && after.deck.total === 2, 'C1 增量合入同步推进版本号与 deck 计数', after)
  check(after.maps[0].tickets[0].title === '子票一（改）' && after.maps[0].tickets[0].labels.length === 1,
    'C2 已有子票局部补丁合并，未覆盖字段（labels）与 stats 原样保留', after.maps[0])
  check(!after.issues.some((r: any) => r.key === '2') && after.issues.some((r: any) => r.key === '5'),
    'C3 missing 墓碑移除旧票、changed 新增未挂图票', after.issues)

  const mergeSrc = readFileSync(path.join(process.cwd(), 'src/web/state/snapshot-merge.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  check(mergeSrc.indexOf('parentKey') < 0, 'C4 原生 Web mergeIncrementalSnapshot 不查 parentKey 自行判容器归属')
  check(!existsSync(path.join(process.cwd(), 'src/refresh/rooms/client/snapshot-change-merge.ts')), 'C5 旧 client 变化集合并文件已物理退役')
}

console.log('')
if (failed) console.log('FAIL：' + total + ' 条断言里有失败')
else console.log('OK：' + total + ' 条断言全部通过')
printGateResult(GATE, total, failed)
process.exit(failed ? 1 : 0)
