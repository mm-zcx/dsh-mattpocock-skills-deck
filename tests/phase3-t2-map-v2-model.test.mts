/**
 * tests/phase3-t2-map-v2-model.test.mts
 *
 * 阶段三波次一票 #02《探索地图 V2 全部 7 份纯函数模型零重写去闭包迁入（src/web/features/map-v2/model）》验收单测：
 *   1. 静态边界门禁：零 declare function、零 src/client/、零 react、零 node:* 导入；
 *   2. 容器档案差异：探索地图（map）与规格容器（spec）在 kind、计数词条键、目的地、徽标与错误截断上的差异；
 *   3. 五类馈送态（ticketFeedOf + mapFeedSegmentsOf）：按需成功合并与截断（capped/missing）、异常 real 短路、
 *      报错截断 120 字与 unsupported、空桶（含已关闭快照带 stats.total > 0 场景）、加载中占位；
 *   4. 卡片刻画、动作门与适配层（ticketFactsContextOf / ticketCardFactsOf / cardPropsListOf / detailTopGate）：
 *      九种动作映射、跨容器阻塞引用态（OPEN/CLOSED/未知/MERGED/mergedAt）、在办优先与 BUG 三角互斥、
 *      双向阻塞引用、四处属性改名与五个回调绑定；
 *   5. 60+ 子票大地图全页模型（mapDetailPageModelOf / orderTicketBoard / boardCountsOf）：
 *      profile/counts 与 cards.open/closed/sequence 张数 100% 严格一致，在办→可接→被挡（按主阻塞者聚拢）→已完成
 *      顺序不变量、输入乱序不变性、以及函数式 handlers 工厂回传。
 */

import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  CARD_ACTION_BY_SOURCE,
  CARD_STATUS_COPY_KEY,
  MAP_PROFILE_CAPPED_LIMIT,
  boardCountsOf,
  cardActionOf,
  cardPropsListOf,
  cardPropsOf,
  containerKindOfRow,
  detailTopGate,
  mapDetailPageModelOf,
  mapErrorTextOf,
  mapFeedSegmentsOf,
  mapProfileOf,
  mapProgressPercentOf,
  orderClosedTickets,
  orderOpenTickets,
  orderTicketBoard,
  rowCardIdOf,
  ticketCardFactsOf,
  ticketCardStatusOf,
  ticketFactsContextOf,
  ticketFeedOf,
  ticketLabelNamesOf,
  ticketNumberOf,
  ticketTypeOf,
  updatedTextOf,
  type MapRowContent,
  type MapTicketRow,
  type SourceActionKind,
  type TicketFactsEnv,
} from '../src/web/features/map-v2/model/index.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MODEL_DIR = path.join(REPO_ROOT, 'src', 'web', 'features', 'map-v2', 'model')

function stubActionOf(row: MapTicketRow): SourceActionKind {
  const raw = row.labels || []
  const names = raw.map((item) => (typeof item === 'string' ? item : String(item?.name || '')))
  if (names.includes('bug')) return 'fix'
  if (names.includes('wayfinder:task')) return 'implement'
  if (names.includes('wayfinder:research')) return 'research'
  if (names.includes('wayfinder:prototype')) return 'prototype'
  if (names.includes('wayfinder:grilling')) return 'discuss'
  if (names.includes('ready-for-human')) return 'takeover'
  if (names.includes('needs-info')) return 'supplement'
  if (names.includes('needs-triage')) return 'diagnose'
  return 'execute'
}

function stubTextOf(key: string, params?: Record<string, string | number>): string {
  if (!params) return key
  const suffix = Object.entries(params)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(',')
  return `${key}(${suffix})`
}

function makeEnv(prefix = 'w1-m9'): TicketFactsEnv {
  return {
    cardIdPrefix: prefix,
    colorOf: {
      'wayfinder:task': '#3b82f6',
      'wayfinder:research': '#a855f7',
    },
    actionOf: stubActionOf,
    textOf: stubTextOf,
  }
}

describe('map-v2 model: 静态边界与去闭包合规检查', () => {
  it('模型目录内 8 份 TS 源码零 declare function、零 src/client/、零 react、零 node: 导入', () => {
    const expectedFiles = [
      'mapDetailTypes.ts',
      'mapProfile.ts',
      'ticketFeed.ts',
      'ticketCardFacts.ts',
      'ticketBoard.ts',
      'cardPropsOf.ts',
      'mapDetailPageModel.ts',
      'index.ts',
    ]
    const actualFiles = fs.readdirSync(MODEL_DIR).sort()
    assert.deepEqual(actualFiles, [...expectedFiles].sort())

    for (const file of expectedFiles) {
      const src = fs.readFileSync(path.join(MODEL_DIR, file), 'utf8')
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
      assert.equal(/\bdeclare\s+function\b/.test(codeOnly), false, `${file} 不得包含 declare function`)
      assert.equal(/\bglobalThis\b/.test(codeOnly), false, `${file} 不得包含 globalThis`)
      assert.equal(/src\/client\//.test(codeOnly), false, `${file} 不得包含 src/client/ 引用`)
      assert.equal(/from\s+['"]react['"]/.test(codeOnly), false, `${file} 不得导入 react`)
      assert.equal(/from\s+['"]node:/.test(codeOnly), false, `${file} 不得导入 node:*`)
      assert.equal(/\benum\s+[A-Za-z_]/.test(codeOnly), false, `${file} 不得使用不可剥离的 enum`)
    }
  })

  it('动作映射表与状态词条表完整覆盖 9 种动作与 4 种状态', () => {
    assert.deepEqual(CARD_ACTION_BY_SOURCE, {
      diagnose: 'diagnose',
      takeover: 'claim',
      supplement: 'supplement',
      fix: 'fix',
      discuss: 'grill',
      research: 'research',
      prototype: 'proto',
      execute: 'execute',
      implement: 'implement',
    })
    assert.equal(cardActionOf('unknown-action'), 'execute')
    assert.deepEqual(CARD_STATUS_COPY_KEY, {
      ready: 'card.pickReady',
      doing: 'card.doing',
      blocked: 'card.blockedCount',
      closed: 'card.closedState',
    })
  })
})

describe('map-v2 model: 探索地图与规格容器档案差异（mapProfile）', () => {
  it('区分 map 与 spec 容器类型、计数词条键、目的地空态、徽标回退与 160 字错误截断', () => {
    const longError = 'E'.repeat(210)
    const mapRow: MapRowContent = {
      type: 'map',
      key: '01-explore',
      number: 1,
      title: '  探索地图标题  ',
      destination: '  抵达彼岸  ',
      error: { error: longError },
    }
    const specRow: MapRowContent = {
      type: 'spec',
      number: 42,
      title: '规格容器标题',
      destination: '   ',
    }
    const readyFeed = ticketFeedOf({ mode: 'real', items: [], total: 4, capped: true, missing: 2 }, { tickets: [], stats: { total: 4, closed: 1 } })
    const counts = { total: 4, closed: 1, ready: 1, doing: 1, blocked: 1 }

    const mapProf = mapProfileOf(mapRow, readyFeed, counts, '01-effort')
    assert.equal(containerKindOfRow(mapRow), 'map')
    assert.equal(mapProf.kind, 'map')
    assert.equal(mapProf.title, '探索地图标题')
    assert.equal(mapProf.destination, '抵达彼岸')
    assert.equal(mapProf.hasDestination, true)
    assert.equal(mapProf.progressPercent, 25)
    assert.equal(mapProf.badgeKey, '01-explore')
    assert.equal(mapProf.badgeEffortId, '01-effort')
    assert.equal(mapErrorTextOf(mapRow).length, 160)
    assert.equal(mapProf.errorText, 'E'.repeat(160))
    assert.deepEqual(mapProf.feedSegments, [
      { key: 'map.subCount', params: { n: 4, c: 1 } },
      { key: 'map.subCountCapped', params: { n: MAP_PROFILE_CAPPED_LIMIT } },
      { key: 'map.subCountShort', params: { n: 2 } },
    ])

    const specProf = mapProfileOf(specRow, readyFeed, { total: 0, closed: 0, ready: 0, doing: 0, blocked: 0 }, null)
    assert.equal(containerKindOfRow(specRow), 'spec')
    assert.equal(specProf.kind, 'spec')
    assert.equal(specProf.hasDestination, false)
    assert.equal(specProf.progressPercent, 0)
    assert.equal(specProf.badgeKey, 42)
    assert.equal(specProf.badgeEffortId, '')
    assert.equal(specProf.feedSegments[0]?.key, 'map.specSubCount')
  })
})

describe('map-v2 model: 五类馈送态（ticketFeedOf & mapFeedSegmentsOf）', () => {
  const snapRow1: MapTicketRow = { key: '1', number: 1, title: '快照旧标题', state: 'OPEN' }
  const snapRow2: MapTicketRow = { key: '2', number: 2, title: '快照保留行', state: 'OPEN' }

  it('1) 按需取数成功（ready/requested）：增量合并保留快照未返回行并透传 capped/missing/total', () => {
    const feed = ticketFeedOf(
      {
        mode: 'real',
        items: [
          { key: '1', number: 1, title: '取回新标题', state: 'CLOSED' },
          { key: '3', number: 3, title: '新增行', state: 'OPEN' },
        ],
        stats: { total: 1005, closed: 500 },
        total: 1005,
        capped: true,
        missing: 5,
      },
      { tickets: [snapRow1, snapRow2], stats: { total: 2, closed: 0 } },
    )
    assert.equal(feed.state, 'ready')
    assert.equal(feed.source, 'requested')
    assert.equal(feed.total, 1005)
    assert.equal(feed.capped, true)
    assert.equal(feed.missing, 5)
    assert.equal(feed.empty, false)
    assert.deepEqual(
      feed.rows.map((r) => [r.number, r.title]),
      [
        [1, '取回新标题'],
        [2, '快照保留行'],
        [3, '新增行'],
      ],
    )
  })

  it('2) 局部异常（mode=real 但 items 非数组）与无桶首屏快照', () => {
    const malformed = ticketFeedOf(
      { mode: 'real', items: null },
      { tickets: [snapRow1], stats: { total: 1, closed: 0 } },
    )
    assert.equal(malformed.state, 'failed')
    assert.equal(malformed.source, 'snapshot')
    assert.equal(malformed.empty, false)
    assert.equal(malformed.rows.length, 1)

    const initialSnapshot = ticketFeedOf(null, { tickets: [snapRow1], stats: { total: 1, closed: 0 } })
    assert.equal(initialSnapshot.state, 'ready')
    assert.equal(initialSnapshot.source, 'snapshot')
    assert.equal(initialSnapshot.rows.length, 1)
    assert.equal(initialSnapshot.empty, false)
  })

  it('3) 报错（failed 截断 120 字）与后端不支持（unsupported 清空提示段）', () => {
    const longMsg = 'X'.repeat(180)
    const failed = ticketFeedOf(
      { mode: 'err', error: { kind: 'network', message: longMsg } },
      { tickets: [], stats: null },
    )
    assert.equal(failed.state, 'failed')
    assert.equal(failed.failedMessage, 'X'.repeat(120))
    assert.equal(failed.empty, false)
    assert.deepEqual(mapFeedSegmentsOf(failed, 'map'), [{ key: 'map.subCountFail', params: { msg: 'X'.repeat(120) } }])

    const unsupported = ticketFeedOf(
      { mode: 'err', error: { kind: 'unsupported', message: 'should hide' } },
      { tickets: [snapRow1], stats: { total: 1, closed: 0 } },
    )
    assert.equal(unsupported.state, 'unsupported')
    assert.equal(unsupported.failedMessage, '')
    assert.deepEqual(mapFeedSegmentsOf(unsupported, 'map'), [])
  })

  it('4) 空桶判定：仅 ready + 0 行 + stats 未声称有票时 empty 为 true', () => {
    const trulyEmpty = ticketFeedOf({ mode: 'real', items: [], stats: { total: 0, closed: 0 } }, { tickets: [] })
    assert.equal(trulyEmpty.empty, true)

    const closedMapSnapshotWithoutRows = ticketFeedOf(null, { tickets: [], stats: { total: 8, closed: 8 } })
    assert.equal(closedMapSnapshotWithoutRows.empty, false)
    assert.equal(mapProgressPercentOf({ total: 8, closed: 8, ready: 0, doing: 0, blocked: 0 }), 100)
  })

  it('5) 加载中态（loading）：无 stats.total 时用短横占位，有 stats.total 时直接用真数', () => {
    const loadingNoStats = ticketFeedOf({ mode: 'loading' }, { tickets: [], stats: null })
    assert.equal(loadingNoStats.state, 'loading')
    assert.equal(loadingNoStats.empty, false)
    assert.deepEqual(mapFeedSegmentsOf(loadingNoStats, 'spec'), [
      { key: 'map.specSubCount', params: { n: '–', c: '–' } },
    ])

    const loadingWithStats = ticketFeedOf({ mode: 'loading' }, { tickets: [], stats: { total: 12, closed: 5 } })
    assert.deepEqual(mapFeedSegmentsOf(loadingWithStats, 'map'), [
      { key: 'map.subCount', params: { n: 12, c: 5 } },
    ])
  })
})

describe('map-v2 model: 卡片刻画、动作门与适配层（ticketCardFacts & cardPropsOf）', () => {
  it('覆盖九种动作、补零阻塞归一化、跨容器引用态、在办与 BUG 互斥、MERGED/mergedAt 动作门与属性改名', () => {
    const rows: MapTicketRow[] = [
      { key: '01', number: 1, title: '基石任务', state: 'OPEN', updatedAt: '2026-12-01T10:00:00Z', labels: ['wayfinder:task'] },
      {
        key: '02',
        number: 2,
        title: '被 01 阻塞的任务',
        state: 'OPEN',
        blockedBy: ['01', '1'],
        labels: ['bug', { name: 'wayfinder:research', color: '#ff00aa' }],
      },
      {
        key: '03',
        number: 3,
        title: '在办且带 bug 但优先画在办角标',
        state: 'OPEN',
        claimedBy: { login: 'alice' } as unknown as string,
        blockedBy: [1],
        labels: ['bug'],
      },
      {
        key: '04',
        number: 4,
        title: '图外阻塞者明确 CLOSED → 可接',
        state: 'OPEN',
        blockedBy: [901],
        blockedByRefs: [{ key: 901, title: '图外已关', state: 'CLOSED' }],
      },
      {
        key: '05',
        number: 5,
        title: '图外阻塞者未知（无 refs）→ 卡片被挡但动作门保持可点',
        state: 'OPEN',
        blockedBy: [902],
      },
      {
        key: '06',
        number: 6,
        title: '已合并行（state=OPEN + mergedAt）',
        state: 'OPEN',
        mergedAt: '2026-12-05T08:00:00Z',
        closedAt: '2026-12-05T08:00:00Z',
        blockedBy: [1],
        labels: ['bug'],
      },
    ]

    const env = makeEnv('pane1-map7')
    const ctx = ticketFactsContextOf(rows, env)
    const facts = rows.map((r) => ticketCardFactsOf(r, ctx))
    const byNo = new Map(facts.map((f) => [f.number, f]))

    // #1：挡住 #2（不指向在办的 #3，也不指向已结案的 #6）
    const f1 = byNo.get(1)!
    assert.equal(f1.status, 'ready')
    assert.equal(f1.action, 'implement')
    assert.equal(f1.updatedText, '12-01')
    assert.deepEqual(f1.blocks, { no: '2', title: '被 01 阻塞的任务', cardId: 'pane1-map7-2-02' })
    assert.equal(f1.cardId, 'pane1-map7-1-01')

    // #2：被 #1 阻塞，去重后 blockedNumbers 只列 [1]
    const f2 = byNo.get(2)!
    assert.equal(f2.status, 'blocked')
    assert.equal(f2.bug, true)
    assert.deepEqual(f2.tags, [{ text: 'type.research', color: '#ff00aa' }])
    assert.deepEqual(f2.blockedBy, { no: '1', title: '基石任务', cardId: 'pane1-map7-1-01' })
    assert.deepEqual(f2.actionGate, { clickable: false, reason: 'blocked', blockedNumbers: [1] })
    assert.equal(f2.actionTip, 'tip.detailBlockedBy(n=#1)')
    assert.equal(f2.pickCorner, null)

    // #3：在办优先（status==='doing'），不画 blockedBy 且不画 BUG 三角，但动作门仍受明确开着的 #1 制约
    const f3 = byNo.get(3)!
    assert.equal(f3.status, 'doing')
    assert.equal(f3.claimedBy, 'alice')
    assert.equal(f3.bug, false)
    assert.equal(f3.blockedBy, null)
    assert.equal(f3.pickCorner, 'doing')
    assert.deepEqual(f3.actionGate, { clickable: false, reason: 'blocked', blockedNumbers: [1] })

    // #4：图外阻塞者明确 CLOSED → 可接
    const f4 = byNo.get(4)!
    assert.equal(f4.status, 'ready')
    assert.equal(f4.actionGate.clickable, true)

    // #5：图外阻塞者未知 → 安全侧判 blocked，但 detailTopGate 保持 clickable=true
    const f5 = byNo.get(5)!
    assert.equal(f5.status, 'blocked')
    assert.deepEqual(f5.blockedBy, { no: '902', title: '', cardId: null })
    assert.equal(f5.actionGate.clickable, true)
    assert.equal(f5.actionGate.reason, 'none')
    assert.equal(f5.actionTip, '')

    // #6：OPEN + mergedAt → 已结案，清空阻塞与认领，保留 bug 三角，动作门为 closed
    const f6 = byNo.get(6)!
    assert.equal(f6.status, 'closed')
    assert.equal(f6.bug, true)
    assert.equal(f6.blockedBy, null)
    assert.equal(f6.blocks, null)
    assert.equal(f6.claimedBy, '')
    assert.equal(f6.pickCorner, null)
    assert.deepEqual(f6.actionGate, { clickable: false, reason: 'closed', blockedNumbers: [] })
    assert.equal(f6.actionTip, 'tip.detailClosedReadonly')

    // 额外直测导出子函数
    assert.equal(ticketNumberOf({ key: '07' }), 7)
    assert.deepEqual(ticketLabelNamesOf({ labels: ['bug', { name: 'bug' }, { name: 'a' }] }), ['bug', 'a'])
    assert.equal(ticketCardStatusOf({ state: 'OPEN', blockedBy: [999] }, {}), 'blocked')
    assert.equal(ticketTypeOf({ type: 'spec' }), 'spec')
    assert.equal(updatedTextOf({ updatedAt: '2026-99-99' }), '')
    assert.equal(rowCardIdOf('p', '1', '01'), 'p-1-01')
    assert.equal(detailTopGate({ state: 'MERGED' }, [{ number: 1, state: 'OPEN' }]).reason, 'closed')

    // 适配层改名与 5 回调绑定
    const calls: string[] = []
    const propsList = cardPropsListOf([f1, f2, f6], {
      onMain: (f) => calls.push(`main:${f.noText}`),
      onNew: (f) => calls.push(`new:${f.noText}`),
      onCopy: (f) => calls.push(`copy:${f.noText}`),
      onOpen: (f) => calls.push(`open:${f.noText}`),
      onCard: (f) => calls.push(`card:${f.noText}`),
    }, env.colorOf)

    assert.equal(propsList[0].blocksChip?.no, '2')
    assert.equal(propsList[1].bugCorner, true)
    assert.equal(propsList[1].footActionText, 'card.blockedCount')
    assert.equal(propsList[1].actionGate?.disabled, true)
    assert.equal(propsList[2].closed, true)

    propsList[0].onMain?.()
    propsList[0].onNew?.()
    propsList[1].onCopy?.()
    propsList[1].onOpen?.()
    propsList[2].onCard?.()
    assert.deepEqual(calls, ['main:#1', 'new:#1', 'copy:#2', 'open:#2', 'card:#6'])

    const bareProps = cardPropsOf(f1)
    assert.equal(bareProps.onMain, null)
    assert.equal(bareProps.note, undefined)
  })
})

describe('map-v2 model: 60+ 子票大地图与全页组合不变量（mapDetailPageModelOf）', () => {
  it('64 张混合子票：profile/counts 与 cards.open/closed/sequence 100% 一致，排序与乱序不变性成立', () => {
    const rows: MapTicketRow[] = []

    // 10 张在办（doing）：编号 101..110
    for (let i = 1; i <= 10; i += 1) {
      rows.push({
        key: String(100 + i),
        number: 100 + i,
        title: `在办子票 ${i}`,
        state: 'OPEN',
        claimedBy: `dev${i}`,
        labels: ['wayfinder:task'],
      })
    }

    // 18 张可接（ready）：编号 201..218（其中前几张还挡住被挡票）
    for (let i = 1; i <= 18; i += 1) {
      rows.push({
        key: String(200 + i),
        number: 200 + i,
        title: `可接子票 ${i}`,
        state: 'OPEN',
        labels: i % 2 === 0 ? ['bug'] : [],
      })
    }

    // 16 张被挡（blocked）：编号 301..316
    // 前 10 张分别被本图开放票 #202 和 #201 挡住（故意让 #202 的被挡票先出现，检验按挡路者编号 201 < 202 聚拢），
    // 后 6 张被外部未完成票 #950（OPEN）或未知外部票 #951 挡住
    for (let i = 1; i <= 16; i += 1) {
      if (i <= 5) {
        rows.push({
          key: String(300 + i),
          number: 300 + i,
          title: `被202挡 ${i}`,
          state: 'OPEN',
          blockedBy: [202],
        })
      } else if (i <= 10) {
        rows.push({
          key: String(300 + i),
          number: 300 + i,
          title: `被201挡 ${i}`,
          state: 'OPEN',
          blockedBy: [201],
        })
      } else {
        rows.push({
          key: String(300 + i),
          number: 300 + i,
          title: `跨容器被挡 ${i}`,
          state: 'OPEN',
          blockedBy: [950],
          blockedByRefs: [{ key: 950, title: '外部阻塞者', state: 'OPEN' }],
        })
      }
    }

    // 20 张已完成（closed）：编号 401..420，结案时间按编号递增（故倒序后 420 在最前）
    for (let i = 1; i <= 20; i += 1) {
      const day = String(i).padStart(2, '0')
      rows.push({
        key: String(400 + i),
        number: 400 + i,
        title: `已完成子票 ${i}`,
        state: i === 20 ? 'MERGED' : 'CLOSED',
        mergedAt: i === 20 ? `2026-11-${day}T12:00:00Z` : null,
        closedAt: `2026-11-${day}T12:00:00Z`,
      })
    }

    assert.equal(rows.length, 64)

    const mapRow: MapRowContent = {
      type: 'map',
      key: '88',
      number: 88,
      title: '大型探索地图',
      destination: '完成全部 64 张子票',
      tickets: rows,
      stats: { total: 64, closed: 20 },
    }

    let receivedRowsCount = -1
    const model = mapDetailPageModelOf({
      map: mapRow,
      bucket: { mode: 'real', items: rows, stats: { total: 64, closed: 20 }, total: 64 },
      cardIdPrefix: 'big-88',
      effortId: 'main-effort',
      colorOf: { 'wayfinder:task': '#2563eb' },
      actionOf: stubActionOf,
      textOf: stubTextOf,
      handlers: (resolvedRows) => {
        receivedRowsCount = resolvedRows.length
        return {
          onMain: () => {},
        }
      },
    })

    // 1. 计数与卡片张数 100% 严格一致
    assert.equal(receivedRowsCount, 64)
    assert.deepEqual(model.counts, { total: 64, closed: 20, ready: 18, doing: 10, blocked: 16 })
    assert.deepEqual(model.profile.counts, model.counts)
    assert.equal(model.cards.open.length, 44)
    assert.equal(model.cards.closed.length, 20)
    assert.equal(model.cards.sequence.length, 64)
    assert.equal(model.board.open.length + model.board.closed.length, model.counts.total)
    assert.equal(model.profile.progressPercent, Math.round((20 / 64) * 100))

    // 2. 分段顺序：doing(10) -> ready(18) -> blocked(16，其中 201 在 202 之前，202 在 950 之前) -> closed(20，420 在最前)
    const openStatuses = model.board.open.map((f) => f.status)
    assert.deepEqual(openStatuses.slice(0, 10), Array(10).fill('doing'))
    assert.deepEqual(openStatuses.slice(10, 28), Array(18).fill('ready'))
    assert.deepEqual(openStatuses.slice(28, 44), Array(16).fill('blocked'))

    const blockedNumbers = model.board.open.slice(28).map((f) => f.number)
    assert.deepEqual(blockedNumbers, [
      306, 307, 308, 309, 310, // blockedBy #201
      301, 302, 303, 304, 305, // blockedBy #202
      311, 312, 313, 314, 315, 316, // blockedBy #950
    ])

    const closedNumbers = model.board.closed.map((f) => f.number)
    assert.equal(closedNumbers[0], 420)
    assert.equal(closedNumbers[19], 401)

    // 3. sequence 与 open + closed 严格对齐，且每张卡只出现一次
    const seqNoTexts = model.cards.sequence.map((c) => c.noText)
    const expectedSeqNoTexts = model.cards.open.concat(model.cards.closed).map((c) => c.noText)
    assert.deepEqual(seqNoTexts, expectedSeqNoTexts)
    assert.equal(new Set(seqNoTexts).size, 64)
    assert.equal(model.cards.sequence[44].closed, true)
    assert.equal(model.cards.sequence[44].noText, '#420')

    // 4. 输入乱序（反转输入数组）后，输出顺序与计数完全一致
    const reversedRows = rows.slice().reverse()
    const reversedModel = mapDetailPageModelOf({
      map: { ...mapRow, tickets: reversedRows },
      bucket: { mode: 'real', items: reversedRows, stats: { total: 64, closed: 20 }, total: 64 },
      cardIdPrefix: 'big-88',
      effortId: 'main-effort',
      actionOf: stubActionOf,
      textOf: stubTextOf,
    })
    assert.deepEqual(
      reversedModel.cards.sequence.map((c) => c.noText),
      seqNoTexts,
    )
    assert.deepEqual(reversedModel.counts, model.counts)

    // 5. 单独导出函数 orderOpenTickets / orderClosedTickets / orderTicketBoard / boardCountsOf 一致性
    const allFacts = model.board.open.concat(model.board.closed)
    assert.deepEqual(boardCountsOf(allFacts), model.counts)
    assert.deepEqual(
      orderTicketBoard(allFacts).open.map((f) => f.number),
      orderOpenTickets(allFacts).map((f) => f.number),
    )
    assert.deepEqual(
      orderTicketBoard(allFacts).closed.map((f) => f.number),
      orderClosedTickets(allFacts).map((f) => f.number),
    )
  })
})
