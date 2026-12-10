// tests/verify-counts-honesty.ts —— 计数诚实（#1698 起步；#1887 改成「数字从库来」的新口径）
//
// 守什么（#1887 之后）：
//   ① 六个数字只有一份形状：库的 readCounts 交上来的六个数 + 完整度；缺一格、负数、小数、
//      认不出的完整度都整份不采信 —— 不拿剩下的拼一个数，也不补 0。
//   ② 挂 deck 时不保留上一次的旧数字：这一趟读数坏了就把 deck.counts 清掉，界面说「未知」，
//      而不是拿旧数字冒充新数字。
//   ③ 客户端只认这一份：deckCountsOf 读六个数与完整度；老的三数形状、坏形状一律回 null；
//      带筛选时回 null（全仓数字不冒充筛过的数字）。
//   ④ KPI 三枚数字直接取库的可接/阻塞/已关闭；拿不到时退回手上这份池子的派生值，并如实标
//      complete=false —— 那是「已知」的下界，不是全仓数字。
//   ⑤ 旧口径退场：宿主不再向后端要 counts，源码里不再有 countsPending / planDeckCounts /
//      openRowsOf，「待校准」文案中英两份都删掉；库没取全时列表页说「已知 N 张（未取全）」。
//
// 反例（写代码时最常犯的两个错）：
//   - 拿不到库读数时返回 0/0/0 —— 界面会当成「真的没有票」；
//   - 只认三个数、把可接/阻塞/已认领当可选 —— 同一屏上几个数字来源不同，正是本票要消灭的。
//
// 运行：node --import ./scripts/ts-hook.mts tests/verify-counts-honesty.ts
// 门禁归属: src/tracker/deck-counts.ts
// 门禁归属: src/web/state/snapshot-merge.ts
import { existsSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { printGateResult } from './lib/gate-result.ts'
import * as deckCounts from '../src/tracker/deck-counts.ts'
import { summarizeWorkspaceCounts } from '../src/web/state/snapshot-merge.ts'
import { computeQuickCounts, filterBoardItems } from '../src/web/features/board/board-model.ts'
import { projectBoardItems } from '../src/web/features/board/board-snapshot.ts'
import { L_FLOW } from '../src/web/generated/locale-data.ts'

const GATE = 'verify-counts-honesty'
const ROOT = process.cwd()
let total = 0
let failed = 0
function check(ok: unknown, message: string, detail?: unknown): void {
  total += 1
  if (ok) { console.log('PASS ' + message); return }
  failed += 1
  console.log('FAIL ' + message + (detail === undefined ? '' : '（实得 ' + JSON.stringify(detail) + '）'))
}

const NOW = 1761900000000
const GOOD = { total: 680, open: 30, closed: 650, takeable: 12, blocked: 7, claimed: 3, completeness: 'complete' }
function stOf(counts: any): any { return { snapshot: { deck: counts ? { counts: counts } : null, issues: [] } } }
function sourceOf(rel: string): string { return readFileSync(path.join(ROOT, rel), 'utf8') }
function codeOnly(source: string): string {
  return String(source)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
}

// ────────────────────────────── A 形状：六个数 + 完整度，缺一格整份不采信 ──────────────────────────────
{
  const a = deckCounts.normalizeDeckCounts(GOOD)
  check(!!a && a.total === 680 && a.open === 30 && a.closed === 650 && a.takeable === 12 && a.blocked === 7 && a.claimed === 3,
    'A1 六个数字原样收下', a)
  check(!!a && a.completeness === 'complete', 'A2 完整度原样收下（complete）', a && a.completeness)
  check(!!deckCounts.normalizeDeckCounts(Object.assign({}, GOOD, { completeness: 'known' })), 'A3 known 也是合法完整度')
  check(deckCounts.normalizeDeckCounts({ total: 1, open: 1, closed: 0, takeable: 1, blocked: 0 }) === null,
    'A4 缺一个数字（claimed）→ 整份不采信（不拿剩下的拼一个数）')
  check(deckCounts.normalizeDeckCounts(Object.assign({}, GOOD, { open: -1 })) === null, 'A5 负数 → 整份不采信')
  check(deckCounts.normalizeDeckCounts(Object.assign({}, GOOD, { open: 1.5 })) === null, 'A6 小数 → 整份不采信')
  check(deckCounts.normalizeDeckCounts(Object.assign({}, GOOD, { completeness: 'maybe' })) === null, 'A7 认不出的完整度 → 整份不采信')
  check(deckCounts.normalizeDeckCounts(null) === null && deckCounts.normalizeDeckCounts('yes') === null, 'A8 奇形怪状 → null（不崩）')
}

// ────────────────────────────── B 挂 deck：坏读数清掉旧数字，不拿旧值冒充 ──────────────────────────────
{
  const deck: any = { counts: { stale: true } }
  const applied = deckCounts.applyDeckCounts(deck, GOOD)
  check(!!applied && deck.counts === applied && deck.counts.total === 680, 'B1 好读数挂上去（同一个对象）', deck.counts)
  const cleared = deckCounts.applyDeckCounts(deck, { total: 1 })
  check(cleared === null && !('counts' in deck), 'B2 读数不合格 → 把旧数字清掉（不保留上一次冒充这一次）', deck)
  check(deckCounts.applyDeckCounts(null, GOOD) !== null, 'B3 没有 deck 时也能收下这份读数（不崩）')
}

// ────────────────────────────── C 原生前端状态汇聚与筛选诚实：不伪造数字、不拿筛完冒充全仓 ──────────────────────────────
{
  const nullBucket: any = { snapshot: null, checks: null }
  const sNull = summarizeWorkspaceCounts(nullBucket)
  check(sNull.openTotal === 0 && sNull.closedTotal === 0 && sNull.ready === 0 && sNull.checksTotal === 0,
    'C1 没有快照时汇总全为 0（不编数字）', sNull)

  const snapRows = {
    issues: [
      { key: '1', number: 1, title: '可接', state: 'OPEN', labels: [{ name: 'ready-for-agent' }] },
      { key: '2', number: 2, title: '缺陷', state: 'OPEN', labels: [{ name: 'bug' }] },
      { key: '3', number: 3, title: '待分流', state: 'OPEN', labels: [{ name: 'needs-triage' }] },
      { key: '4', number: 4, title: '已关闭', state: 'CLOSED', labels: [] },
    ],
    maps: [],
  }
  const sKnown = summarizeWorkspaceCounts({ snapshot: snapRows, checks: { passed: 3, total: 5 } as any })
  check(sKnown.openTotal === 3 && sKnown.closedTotal === 1 && sKnown.ready === 1 && sKnown.bugs === 1 && sKnown.diagnostics === 1 && sKnown.checksPassed === 3 && sKnown.checksTotal === 5,
    'C2 从已知快照与检查汇总诚实得出开放/关闭/可接/缺陷/分流与检查比例', sKnown)

  const proj = projectBoardItems({ snapshot: snapRows, labelColors: [] } as any)
  const filtered = filterBoardItems(proj.items, {
    filterState: 'open',
    quickFilter: 'bug',
    filterLabels: [],
    searchQuery: '',
    selectedTicketKey: null,
    selectedMapId: null,
    showCreateForm: false,
    commentDraft: '',
  })
  const fullQuick = computeQuickCounts(proj.items, 'open')
  const filteredQuick = computeQuickCounts(filtered, 'open')
  check(fullQuick.total === 4 && fullQuick.open === 3 && filteredQuick.open === 1 && filteredQuick.total === 1,
    'C3 筛选后的列表（1 条）与全池统计（3 开 / 4 总）严格区分，不拿筛后冒充全仓', { fullQuick, filteredQuick })
}

// ────────────────────────────── D 旧口径退场 ──────────────────────────────
{
  check(!existsSync(path.join(ROOT, 'src/client')), 'D0 旧 src/client 壳已物理删除')
  const snapSrc = codeOnly(sourceOf('src/host/tracker/snapshot.ts'))
  check(snapSrc.indexOf('countsFromBackend') < 0 && snapSrc.indexOf('planDeckCounts') < 0,
    'D1 宿主编排层不再向后端要计数（countsFromBackend / planDeckCounts 已删）')
  check(snapSrc.indexOf('.counts(') < 0, 'D2 编排层不再调用后端的 counts 操作')
  check(!('planDeckCounts' in deckCounts) && !('openRowsOf' in deckCounts),
    'D3 deck-counts 里旧的两来源口径（planDeckCounts / openRowsOf）已删除')
  const files = ['src/host/tracker/snapshot.ts', 'src/tracker/deck-counts.ts', 'src/refresh/rooms/host/row-patch.ts', 'src/web/state/store.ts', 'src/web/features/board/BoardList.tsx']
  check(files.every((rel) => codeOnly(sourceOf(rel)).indexOf('countsPending') < 0),
    'D4 源码里不再有 countsPending 标记（待校准退场）',
    files.filter((rel) => codeOnly(sourceOf(rel)).indexOf('countsPending') >= 0))
  const flow = sourceOf('config/copy/flow.yaml')
  check(flow.indexOf('list.countsKnownPartial: 已知 {n} 张（未取全）') >= 0
    && flow.indexOf('list.countsKnownPartial: Known {n} (not fully fetched)') >= 0
    && flow.indexOf('list.countsPendingTitle') < 0,
    'D5 「已知 N 张（未取全）」中英两份都在词表里，「待校准」两条都删掉')
  check((L_FLOW.zh as Record<string, string>)['list.countsKnownPartial'] === '已知 {n} 张（未取全）'
    && (L_FLOW.en as Record<string, string>)['list.countsKnownPartial'] === 'Known {n} (not fully fetched)'
    && !('list.countsPendingTitle' in L_FLOW.zh),
    'D6 原生词表 L_FLOW 中英两份都同步「已知 N 张（未取全）」且无 countsPendingTitle')
}

console.log('')
console.log(failed ? 'FAIL：' + total + ' 条断言里有失败' : 'OK：' + total + ' 条断言全部通过')
printGateResult(GATE, total, failed)
process.exit(failed ? 1 : 0)
