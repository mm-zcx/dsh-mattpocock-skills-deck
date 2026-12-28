/**
 * tests/markdown-header-and-map-hygiene.test.mts
 *
 * 回归门禁：覆盖三项基于微枢真实取证的本地 Markdown 缺陷修复：
 *   1. `originalWords` 写入时跳过全部 `<!-- DSH-* -->` 文件头注释，读侧对前置 `## 维护者原话`
 *      的存量文件容错恢复标题、标签、状态与创建时间，且绝不扫进围栏代码块或正文深处；
 *   2. `mtimeIsoOfStat` 统一兼容 `mtime` / `mtimeMs` / `ctime`，修复原生精简 `stat`（仅 `mtimeMs`）
 *      下全部地图 `updatedAt: ""` 与排序失效，并校验 `thinMapRowsToIssues` 透传 `updatedAt`；
 *   3. `deck_issue_patch` 关闭父容器下最后一张子票时追加闭图/闭规格提醒（不阻断写回执），
 *      以及空工作区兜底探测不再误报 `list:map-read-fail` / `listPage:map-read-fail`。
 *
 * 运行：node --import ./scripts/ts-hook.mts tests/markdown-header-and-map-hygiene.test.mts
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { replaceOriginalWordsSection } from '../src/shared/issue-file/src/original-words.ts'
import {
  dshFormatOf,
  headerEndIndex,
  hiddenCommentOf,
  isSupportedDshFormat,
  upsertHiddenComment,
} from '../src/tracker/rooms/markdown/original-fields.ts'
import {
  createdStampFromFile,
  hiddenHeaderValue,
  parentKeyFromFile,
  parseMd,
} from '../src/tracker/rooms/markdown/parse.ts'
import { mtimeIsoOfStat } from '../src/tracker/rooms/markdown/read.ts'
import { enumerateIssueRows, getIssue, listIssues } from '../src/tracker/rooms/markdown/issues-read.ts'
import { listMaps } from '../src/tracker/rooms/markdown/maps.ts'
import { listIssuesPage } from '../src/tracker/rooms/markdown/page.ts'
import { thinMapRowsToIssues } from '../src/deck/tools/issue-list.ts'
import { createDeckIssuePatch } from '../src/deck/tools/issue-patch.ts'
import { createLedger } from '../src/refresh/rooms/host/quota-ledger.ts'
import { createGate } from '../src/refresh/rooms/host/refresh-gate.ts'
import { createRegistry } from '../src/tracker/registry/core.ts'
import { markdownModule } from '../src/tracker/rooms/markdown/index.ts'
import * as budget from '../src/refresh/kernel/host-budget.js'
import * as toolCost from '../src/refresh/kernel/tool-call-budget.js'
import { makeDecideStub, chooseWorkspace } from './lib/deck-decide-stub.js'

const FENCE = '`'.repeat(3)
let failed = false
let total = 0
function check(ok: unknown, msg: string): void {
  total += 1
  if (ok) console.log('  PASS ' + msg)
  else {
    failed = true
    console.error('  FAIL ' + msg)
  }
}

type LogEntry = { level: string; event: string; fields: Record<string, unknown> }

function makeFsCtx(
  cwd: string,
  opts: { mtimeMsOnly?: boolean; unreadableFiles?: string[]; denyRead?: (p: string) => boolean } = {},
) {
  const events: LogEntry[] = []
  const toStat = (p: string) => {
    try {
      const s = fs.statSync(p)
      if (opts.mtimeMsOnly) return { size: s.size, mtimeMs: s.mtimeMs, isFile: () => s.isFile(), isDirectory: () => s.isDirectory() }
      return s
    } catch {
      return null
    }
  }
  const plat = {
    path: path.posix,
    fs: {
      async resolve(p: string) { return String(p).replace(/\\/g, '/') },
      async readText(p: string) {
        const name = String(p).split(/[\\/]/).pop() || ''
        if ((opts.unreadableFiles || []).includes(name) || (opts.denyRead && opts.denyRead(String(p)))) {
          const e = new Error('EACCES: permission denied, open ' + p) as Error & { code?: string }
          e.code = 'EACCES'
          throw e
        }
        return fs.readFileSync(p, 'utf8')
      },
      async writeText(p: string, c: string) {
        fs.mkdirSync(path.dirname(p), { recursive: true })
        fs.writeFileSync(p, c, 'utf8')
      },
      async lstat(p: string) { return toStat(p) },
      async stat(p: string) { return toStat(p) },
      async listDir(p: string) {
        try { return fs.readdirSync(p) } catch (e) { throw e }
      },
    },
  }
  return {
    platform: plat,
    fs: plat.fs,
    cwd: cwd.replace(/\\/g, '/'),
    opId: 'test-hygiene',
    events,
    logEvent(level: string, event: string, fields: Record<string, unknown>) { events.push({ level, event, fields }) },
    isEnabled() { return true },
    get(k: string) { return k === 'fs' ? plat.fs : undefined },
  }
}

async function main() {
  console.log('== 一、写侧：originalWords 跳过全部 DSH-* 文件头注释 ==')
  {
    const cleanMap = [
      '<!-- DSH-FORMAT: md-v1 -->',
      '<!-- DSH-TITLE: Wayfinder Map: 测试地图（demo-map） -->',
      '<!-- DSH-STATUS: ready-for-agent -->',
      '<!-- DSH-LABELS: wayfinder:map -->',
      '<!-- DSH-IDEMPOTENCY-KEY: deck-plan-demo-map-v1-map -->',
      '<!-- DSH-CREATED: 2026-12-25T05:57:52.051Z -->',
      '',
      '## Destination',
      '',
      '目标说明。',
      '',
    ].join('\n')
    const written = replaceOriginalWordsSection(cleanMap, {
      text: '先建图调研再修',
      source: '本会话（2026-12-28T10:00+08:00）',
    })
    check(written.startsWith('<!-- DSH-FORMAT: md-v1 -->'), '新写入的原话区没有挤到 DSH-FORMAT 前面')
    check(written.indexOf('<!-- DSH-CREATED: 2026-12-25T05:57:52.051Z -->') < written.indexOf('## 维护者原话'), '原话区落在整个 DSH-* 文件头注释块之后')
    check(written.indexOf('## 维护者原话') < written.indexOf('## Destination'), '原话区落在正文首个段标题 ## Destination 之前')
    const parsed = parseMd(written, { key: '00', isMap: true, effortId: 'demo-map', url: '/tmp/map.md' })
    check(parsed.title === 'Wayfinder Map: 测试地图（demo-map）', '写后解析标题仍完整：' + parsed.title)
    check(parsed.labels.some((l) => l.name === 'wayfinder:map'), '写后解析标签仍含 wayfinder:map')

    const cleanTicket = [
      '<!-- DSH-FORMAT: md-v1 -->',
      '<!-- DSH-PARENT: 00 -->',
      '<!-- DSH-LABELS: bug -->',
      '# 01: 示例票',
      '',
      '正文内容。',
      '',
    ].join('\n')
    const tWritten = replaceOriginalWordsSection(cleanTicket, { text: '原话', source: '本会话' })
    check(tWritten.startsWith('<!-- DSH-FORMAT: md-v1 -->'), '票文件写入原话区不挤走 DSH-FORMAT')
    check(tWritten.indexOf('# 01: 示例票') < tWritten.indexOf('## 维护者原话'), '票文件写入原话区仍在一级标题之后')
  }

  console.log('\n== 二、读侧容错：前置 ## 维护者原话 存量文件恢复文件头且不扫围栏/正文 ==')
  {
    const legacyCodeReview = [
      '## 维护者原话',
      '',
      '出处：本会话（2026-12-25 13:55）',
      '> /wayfinder 先进行建图',
      '> /swarm',
      '',
      '<!-- DSH-FORMAT: md-v1 -->',
      '<!-- DSH-TITLE: Wayfinder Map: 全仓代码审查（code-review-20261225） -->',
      '<!-- DSH-STATUS: ready-for-agent -->',
      '<!-- DSH-LABELS: wayfinder:map -->',
      '<!-- DSH-PARENT: 00 -->',
      '<!-- DSH-CREATED: 2026-12-25T05:57:52.051Z -->',
      '',
      '## Destination',
      '',
      '目标。',
      '',
    ].join('\n')
    check(dshFormatOf(legacyCodeReview) === 'md-v1' && isSupportedDshFormat(legacyCodeReview), 'dshFormatOf 跳过前置原话区识别 md-v1')
    check(hiddenHeaderValue(legacyCodeReview, 'DSH-TITLE') === 'Wayfinder Map: 全仓代码审查（code-review-20261225）', 'hiddenHeaderValue 恢复 DSH-TITLE')
    check(hiddenHeaderValue(legacyCodeReview, 'DSH-LABELS') === 'wayfinder:map', 'hiddenHeaderValue 恢复 DSH-LABELS')
    check(parentKeyFromFile(legacyCodeReview).found && parentKeyFromFile(legacyCodeReview).value === '00', 'parentKeyFromFile 恢复 DSH-PARENT')
    check(createdStampFromFile(legacyCodeReview).found && createdStampFromFile(legacyCodeReview).value === '2026-12-25T05:57:52.051Z', 'createdStampFromFile 恢复 DSH-CREATED')
    check(hiddenCommentOf(legacyCodeReview, 'DSH-STATUS').value === 'ready-for-agent', 'hiddenCommentOf 恢复 DSH-STATUS')
    const parsedLegacy = parseMd(legacyCodeReview, { key: '00', isMap: true, effortId: 'code-review-20261225', url: '/x/code-review-20261225/map.md' })
    check(parsedLegacy.title === 'Wayfinder Map: 全仓代码审查（code-review-20261225）', 'parseMd 恢复存量地图标题：' + parsedLegacy.title)
    check(parsedLegacy.labels.some((l) => l.name === 'wayfinder:map'), 'parseMd 恢复存量地图 wayfinder:map 标签')
    check(parsedLegacy.createdAt === '2026-12-25T05:57:52.051Z', 'parseMd 恢复存量地图 createdAt')

    const closedTop = upsertHiddenComment(legacyCodeReview, 'DSH-STATUS', 'closed')
    check((closedTop.match(/DSH-STATUS:/g) || []).length === 1 && closedTop.includes('<!-- DSH-STATUS: closed -->'), 'upsertHiddenComment 原地更新被挤下的 DSH-STATUS，不重复插入')

    // 模拟 atlas-status-fix/map.md：顶部已有 DSH-STATUS: closed，下方还有第二条出处与旧 DSH-STATUS: ready-for-agent。
    const atlasShaped = [
      '<!-- DSH-STATUS: closed -->',
      '## 维护者原话',
      '',
      '出处：本会话（2026-12-16 11:18）',
      '> 发现 BUG',
      '',
      '<!-- DSH-FORMAT: md-v1 -->',
      '<!-- DSH-TITLE: 议题图谱状态筛选修复地图（atlas-status-fix） -->',
      '<!-- DSH-STATUS: ready-for-agent -->',
      '<!-- DSH-LABELS: wayfinder:map -->',
      '<!-- DSH-CREATED: 2026-12-16T03:28:15.394Z -->',
      '',
      '出处：本会话（2026-12-16 11:27）',
      '> 同意按推荐方案',
      '',
      '## Destination',
      '',
    ].join('\n')
    const parsedAtlas = parseMd(atlasShaped, { key: '00', isMap: true, effortId: 'atlas-status-fix', url: '/x/atlas-status-fix/map.md' })
    check(parsedAtlas.state === 'closed', '顶部更新的 DSH-STATUS: closed 优先于下方旧 ready-for-agent')
    check(parsedAtlas.title === '议题图谱状态筛选修复地图（atlas-status-fix）', '同时恢复下方 DSH-TITLE')
    check(parsedAtlas.labels.some((l) => l.name === 'wayfinder:map'), '同时恢复下方 wayfinder:map 标签')

    // CRLF 文件兼容。
    const crlfLegacy = legacyCodeReview.replace(/\n/g, '\r\n')
    check(hiddenHeaderValue(crlfLegacy, 'DSH-LABELS') === 'wayfinder:map', 'CRLF 存量文件同样能恢复 DSH-LABELS')

    // 防误扫边界：围栏代码块和正文深处里的注释绝不识别。
    const fencedTrap = [
      '## 维护者原话',
      '',
      '出处：示例',
      '> 示例引用',
      '',
      FENCE + 'md',
      '<!-- DSH-FORMAT: md-v1 -->',
      '<!-- DSH-LABELS: fake-label -->',
      '<!-- DSH-TITLE: fake-title -->',
      FENCE,
      '',
      '## Destination',
      '',
    ].join('\n')
    check(headerEndIndex(fencedTrap) === 0, '围栏代码块里的 DSH-FORMAT 不触发前置原话区跳过')
    check(hiddenHeaderValue(fencedTrap, 'DSH-LABELS') === '', '围栏代码块里的 DSH-LABELS 绝不被误读')

    const bodyTrap = [
      '## 维护者原话',
      '',
      '出处：示例',
      '> 示例引用',
      '',
      '普通正文段落。',
      '',
      '<!-- DSH-FORMAT: md-v1 -->',
      '<!-- DSH-TITLE: body-fake -->',
      '',
    ].join('\n')
    check(hiddenHeaderValue(bodyTrap, 'DSH-TITLE') === '', '普通正文段落之后的 DSH-TITLE 绝不被误读')

    const noHeadingLong = Array.from({ length: 20 }, (_, i) => i === 18 ? '<!-- DSH-PARENT: 99 -->' : '普通行 ' + i).join('\n')
    check(parentKeyFromFile(noHeadingLong).found === false, '无标题坏文件仍受前 10 行截断限制')
  }

  console.log('\n== 三、mtimeIsoOfStat 与原生 mtimeMs stat 下地图 updatedAt/排序 ==')
  {
    const d = new Date('2026-12-28T08:00:00.000Z')
    check(mtimeIsoOfStat({ mtime: d }) === d.toISOString(), 'mtimeIsoOfStat 支持 Date 型 mtime')
    check(mtimeIsoOfStat({ mtimeMs: d.getTime() }) === d.toISOString(), 'mtimeIsoOfStat 支持纯数字 mtimeMs')
    check(mtimeIsoOfStat({ ctime: d }) === d.toISOString(), 'mtimeIsoOfStat 回落支持 ctime')
    check(mtimeIsoOfStat(null) === '' && mtimeIsoOfStat({ mtimeMs: Number.NaN }) === '' && mtimeIsoOfStat({ mtime: 'not-a-date' }) === '', '非法/空 stat 返回空串不抛错')

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-hygiene-time-'))
    const oldDir = path.join(tmp, '.scratch', 'alpha')
    const newDir = path.join(tmp, '.scratch', 'beta')
    const specDir = path.join(tmp, '.scratch', 'gamma')
    fs.mkdirSync(oldDir, { recursive: true })
    fs.mkdirSync(newDir, { recursive: true })
    fs.mkdirSync(specDir, { recursive: true })
    fs.writeFileSync(path.join(oldDir, 'map.md'), '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-TITLE: 旧地图 -->\n<!-- DSH-LABELS: wayfinder:map -->\n\n## Destination\n', 'utf8')
    fs.writeFileSync(path.join(newDir, 'map.md'), '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-TITLE: 新地图 -->\n<!-- DSH-LABELS: wayfinder:map -->\n\n## Destination\n', 'utf8')
    fs.writeFileSync(path.join(specDir, 'spec.md'), '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-TITLE: 规格 -->\n\n## Problem Statement\n', 'utf8')
    const tOld = new Date('2026-12-01T00:00:00.000Z')
    const tNew = new Date('2026-12-28T00:00:00.000Z')
    fs.utimesSync(path.join(oldDir, 'map.md'), tOld, tOld)
    fs.utimesSync(path.join(newDir, 'map.md'), tNew, tNew)
    fs.utimesSync(path.join(specDir, 'spec.md'), tNew, tNew)

    const ctx = makeFsCtx(tmp, { mtimeMsOnly: true })
    const repo = { backend: 'markdown', refId: '', name: '', url: '' }
    const listed = await listIssues(ctx as never, repo as never, {})
    check(listed.ok === true, 'mtimeMs-only stat 下 listIssues 成功')
    if (listed.ok) {
      const alpha = listed.data.find((r) => r.effortId === 'alpha')
      const beta = listed.data.find((r) => r.effortId === 'beta')
      const gamma = listed.data.find((r) => r.effortId === 'gamma')
      check(alpha?.updatedAt === tOld.toISOString() && beta?.updatedAt === tNew.toISOString(), 'listIssues 地图行从 mtimeMs 正确填出 updatedAt')
      check(gamma?.updatedAt === tNew.toISOString(), 'listIssues 规格行从 mtimeMs 正确填出 updatedAt')
    }
    const gotMap = await getIssue(ctx as never, { ...repo, effortId: 'beta' } as never, '00')
    check(gotMap.ok && gotMap.data.updatedAt === tNew.toISOString(), 'getIssue(00) 地图从 mtimeMs 正确填出 updatedAt')
    const gotSpec = await getIssue(ctx as never, { ...repo, effortId: 'gamma', mdScene: 'feature' } as never, '00')
    check(gotSpec.ok && gotSpec.data.updatedAt === tNew.toISOString(), 'getIssue(00) 规格从 mtimeMs 正确填出 updatedAt')

    const mapList = await listMaps(ctx as never, repo as never)
    check(mapList.ok && mapList.data.rows.length === 2 && mapList.data.rows[0].title === '新地图', 'listMaps 在 mtimeMs-only stat 下按更新时间倒序排列（新地图在前）')

    const mapped = thinMapRowsToIssues([
      { key: '00', title: '带时间', state: 'open', url: 'u1', updatedAt: tNew.toISOString() },
      { key: '00', title: '无时间', state: 'open', url: 'u2' },
    ], { state: 'all' })
    check(mapped[0].updatedAt === tNew.toISOString() && mapped[1].updatedAt === '', 'thinMapRowsToIssues 透传已有 updatedAt，缺失时回空串')
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  console.log('\n== 四、空工作区兜底不再误报 list:map-read-fail，真坏文件仍如实告警 ==')
  {
    const emptyWs = fs.mkdtempSync(path.join(os.tmpdir(), 'md-hygiene-empty-'))
    fs.mkdirSync(path.join(emptyWs, '.scratch'), { recursive: true })
    const emptyCtx = makeFsCtx(emptyWs)
    const repo = { backend: 'markdown', refId: '', name: '', url: '' }
    const lRes = await listIssues(emptyCtx as never, repo as never, {})
    const pRes = await listIssuesPage(emptyCtx as never, repo as never, {}, {})
    const emptyDegraded = emptyCtx.events.filter((e) => e.event === 'read.degraded')
    check(lRes.ok && lRes.data.length === 0 && pRes.ok && pRes.data.items.length === 0, '空工作区 list/listPage 正常回空')
    check(emptyDegraded.length === 0, '空工作区不误报 map-read-fail → 实得 ' + JSON.stringify(emptyDegraded.map((e) => e.fields.reason)))
    fs.rmSync(emptyWs, { recursive: true, force: true })

    const rootBadWs = fs.mkdtempSync(path.join(os.tmpdir(), 'md-hygiene-badroot-'))
    fs.mkdirSync(path.join(rootBadWs, '.scratch'), { recursive: true })
    fs.writeFileSync(path.join(rootBadWs, '.scratch', 'map.md'), '# 坏根地图\n', 'utf8')
    const badCtx = makeFsCtx(rootBadWs, { unreadableFiles: ['map.md'] })
    await listIssues(badCtx as never, repo as never, {})
    check(badCtx.events.some((e) => e.event === 'read.degraded' && e.fields.reason === 'list:map-read-fail'), '真实存在但不可读的 map.md 仍如实报 list:map-read-fail')
    fs.rmSync(rootBadWs, { recursive: true, force: true })
  }

  console.log('\n== 五、deck_issue_patch 关闭容器最后一张子票时追加闭图/闭规格提醒 ==')
  {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'md-hygiene-close-'))
    const wsPosix = ws.replace(/\\/g, '/')
    const mapDir = path.join(ws, '.scratch', 'demo-map', 'issues')
    fs.mkdirSync(mapDir, { recursive: true })
    fs.writeFileSync(
      path.join(ws, '.scratch', 'demo-map', 'map.md'),
      '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-TITLE: 收口提醒测试地图 -->\n<!-- DSH-STATUS: ready-for-agent -->\n<!-- DSH-LABELS: wayfinder:map -->\n\n## Destination\n\n测试\n',
      'utf8',
    )
    fs.writeFileSync(path.join(mapDir, '01-first.md'), '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-PARENT: 00 -->\n# 01: 子票一\n\nType: task\nStatus: claimed\n\n## Question\n\n问题一\n', 'utf8')
    fs.writeFileSync(path.join(mapDir, '02-second.md'), '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-PARENT: 00 -->\n# 02: 子票二\n\nType: task\nStatus: claimed\n\n## Question\n\n问题二\n', 'utf8')

    const ctx = makeFsCtx(ws)
    const clock = 1700000000000
    const ledger = createLedger({ now: () => clock })
    const gate = createGate({ ledger, now: () => clock })
    const registry = createRegistry(Object.assign({ logEvent: () => {}, isEnabled: () => false }, ctx) as never, { matchesTimeout: 200 })
    const dispose = registry.register(markdownModule)
    chooseWorkspace(wsPosix, 'markdown')
    const patchTool = createDeckIssuePatch({
      gate,
      registry,
      budget,
      estimate: toolCost.estimateToolCost,
      costInputFrom: toolCost.toolCostInputFrom,
      backendCtx: ctx,
      handleFor: () => ({ cwd: wsPosix, refId: '.scratch/demo-map' }),
      log: { fire: () => {} },
      now: () => clock,
      invalidate: () => {},
      decideBackend: makeDecideStub(registry),
    })
    const exec = { agent: { session: { id: 's-hygiene', cwd: wsPosix } } }

    const r1 = await patchTool.run(exec, { key: '01', effort: 'demo-map', close: true, closeReason: '完成一' }) as { status: string; notes: string[] }
    check(r1.status === 'ok', '关闭第一张子票成功')
    check(!r1.notes.some((n) => n.includes('已经全部关闭')), '仍有未关子票时不追加闭图提醒')

    const r2 = await patchTool.run(exec, { key: '02', effort: 'demo-map', close: true, closeReason: '完成二' }) as { status: string; notes: string[] }
    check(r2.status === 'ok', '关闭最后一张子票成功')
    check(r2.notes.some((n) => n.includes('已经全部关闭') && n.includes('deck_issue_patch') && n.includes('#00')), '关闭最后一张子票后 notes 追加闭图提醒：' + JSON.stringify(r2.notes))

    // 规格容器提醒中应提示带 comment。
    const specDir = path.join(ws, '.scratch', 'demo-spec', 'issues')
    fs.mkdirSync(specDir, { recursive: true })
    fs.writeFileSync(path.join(ws, '.scratch', 'demo-spec', 'spec.md'), '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-TITLE: 收口提醒测试规格 -->\n<!-- DSH-STATUS: ready-for-agent -->\n\n## Problem Statement\n\n测试\n', 'utf8')
    fs.writeFileSync(path.join(specDir, '01-impl.md'), '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-PARENT: 00 -->\n# 01: 实施票\n\n**Status:** ready-for-agent\n\n**What to build:** 做\n', 'utf8')
    const rs = await patchTool.run(exec, { key: '01', feature: 'demo-spec', close: true }) as { status: string; notes: string[] }
    check(rs.status === 'ok' && rs.notes.some((n) => n.includes('规格') && n.includes('comment')), '关闭规格最后一张实施票后提醒带 comment 闭规格：' + JSON.stringify(rs.notes))

    // 父容器已经 closed 时不再提醒。
    await patchTool.run(exec, { key: '00', effort: 'demo-map', close: true })
    fs.writeFileSync(path.join(mapDir, '03-extra.md'), '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-PARENT: 00 -->\n# 03: 追加子票\n\nType: task\nStatus: claimed\n\n## Question\n\n补充\n', 'utf8')
    const r3 = await patchTool.run(exec, { key: '03', effort: 'demo-map', close: true, closeReason: '完成三' }) as { status: string; notes: string[] }
    check(r3.status === 'ok' && !r3.notes.some((n) => n.includes('已经全部关闭')), '父容器已经 closed 时不重复提醒闭图')

    // 若父容器读取失败/抛错，绝不阻断写回执。
    const stubExec = { agent: { session: { id: 's-hygiene-stub', cwd: wsPosix } } }
    const stubTracker = {
      get: async (_r: unknown, k: string) => k === '01'
        ? { ok: true, data: { key: '01', state: 'closed', parentKey: '00', type: 'issue' } }
        : Promise.reject(new Error('模拟容器查询故障')),
      close: async () => ({ ok: true }),
      list: async () => Promise.reject(new Error('模拟列表故障')),
    }
    const stubRegistry = createRegistry(Object.assign({ logEvent: () => {}, isEnabled: () => false }, ctx) as never, { matchesTimeout: 200 })
    const disposeStub = stubRegistry.register({
      ...markdownModule,
      create: () => stubTracker as never,
    } as never)
    const stubPatch = createDeckIssuePatch({
      gate,
      registry: stubRegistry,
      budget,
      estimate: toolCost.estimateToolCost,
      costInputFrom: toolCost.toolCostInputFrom,
      backendCtx: ctx,
      handleFor: () => ({ cwd: wsPosix, refId: '.scratch/demo-map' }),
      log: { fire: () => {} },
      now: () => clock,
      invalidate: () => {},
      decideBackend: makeDecideStub(stubRegistry),
    })
    const rsErr = await stubPatch.run(stubExec, { key: '01', close: true }) as { status: string; text?: string }
    check(rsErr.status === 'ok', '父容器检查抛错时绝不阻断关闭写回执（实得 ' + rsErr.status + '：' + String(rsErr.text || '') + '）')

    try { disposeStub.dispose() } catch {}
    try { dispose.dispose() } catch {}
    fs.rmSync(ws, { recursive: true, force: true })
  }

  console.log('\n== 六、微枢真实工作区只读核验（如存在） ==')
  const weishuRoot = 'D:/Code/WeiShu_main'
  if (fs.existsSync(path.join(weishuRoot, '.scratch', 'code-review-20261225', 'map.md'))) {
    const wCtx = makeFsCtx(weishuRoot, { mtimeMsOnly: true })
    const res = await enumerateIssueRows(wCtx as never, { backend: 'markdown', refId: '', name: '', url: '' } as never, {}, { op: 'list' })
    const cr = res.rows.find((r) => r.effortId === 'code-review-20261225' && r.key === '00')
    check(!!cr && cr.title.includes('全仓代码审查'), 'WeiShu_main code-review-20261225 恢复真实标题：' + String(cr && cr.title))
    check(!!cr && cr.labels.some((l) => l.name === 'wayfinder:map'), 'WeiShu_main code-review-20261225 恢复 wayfinder:map 标签')
    check(!!cr && cr.updatedAt !== '', 'WeiShu_main code-review-20261225 恢复非空 updatedAt：' + String(cr && cr.updatedAt))
    const maps = res.rows.filter((r) => r.type === 'map')
    check(maps.length > 0 && maps.every((m) => !!m.updatedAt), 'WeiShu_main 全部 ' + maps.length + ' 张地图 updatedAt 均非空')
    const mapFailLogs = wCtx.events.filter((e) => e.event === 'read.degraded' && String(e.fields.reason).includes('map-read-fail'))
    check(mapFailLogs.length === 0, 'WeiShu_main 枚举 0 次 map-read-fail 误报 → 实得 ' + mapFailLogs.length)
  } else {
    console.log('  SKIP 未找到 D:/Code/WeiShu_main，跳过真仓只读核验')
  }

  console.log('\n共 ' + total + ' 条，' + (failed ? '存在失败' : '全部通过'))
  process.exit(failed ? 1 : 0)
}

main().catch((err) => { console.error(err); process.exit(1) })
