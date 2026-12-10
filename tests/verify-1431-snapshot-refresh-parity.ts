// verify-1431-snapshot-refresh-parity.ts — #1431 建完规格与其子票后列表与看板阻塞边/计数一致
// 现场：本地 Markdown 房，规格 #01 下挂 02/03/04/05（键补零 '02'），03 被 02 阻塞、04 被 02 阻塞、05 被 03/04 阻塞。
// 阶段四适配：验证原生 Web Map V2（ticketFactsContextOf / ticketCardFactsOf / orderTicketBoard）与 Board（projectBoardItems），
// 以及宿主首屏与刷新两路（session-snapshot-cache.ts / session-refresh-schedule.ts）统计与数字阻塞边同形。
// 用法: node --import ./scripts/ts-hook.mts tests/verify-1431-snapshot-refresh-parity.ts
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ticketCardFactsOf, ticketFactsContextOf } from '../src/web/features/map-v2/model/ticketCardFacts.ts'
import { orderTicketBoard } from '../src/web/features/map-v2/model/ticketBoard.ts'
import { projectBoardItems } from '../src/web/features/board/board-snapshot.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')

async function main(): Promise<void> {
  let passed = 0
  const ok = (name: string) => { passed++; console.log('  PASS', name) }

  // —— 场景：#1431 现场（宿主已把阻塞边压成数字，票键保持补零字符串） ——
  const childRows = [
    { key: '02', number: 2, title: '源头定稿', state: 'OPEN', claimedBy: '', blockedBy: [] },
    { key: '03', number: 3, title: '中文5处', state: 'OPEN', claimedBy: '', blockedBy: [2] },
    { key: '04', number: 4, title: '英文4处', state: 'OPEN', claimedBy: '', blockedBy: [2] },
    { key: '05', number: 5, title: '对账加微信', state: 'OPEN', claimedBy: '', blockedBy: [3, 4] },
  ]
  const snap = {
    maps: [{
      key: '01', number: 1, title: '三群联系区块统一', state: 'OPEN', type: 'spec',
      tickets: childRows,
    }],
    issues: [],
  }

  // 1. 原生 Web Map V2 看板模型：数字阻塞边命中补零键（03/04/05 全判成 blocked，只剩 02 ready）
  const ctx = ticketFactsContextOf(childRows, {
    cardIdPrefix: 'parity-',
    actionOf: () => 'execute',
    textOf: (k) => k,
  })
  const facts = childRows.map((row) => ticketCardFactsOf(row, ctx))
  const blocked = facts.filter((f) => f.status === 'blocked')
  const ready = facts.filter((f) => f.status === 'ready')
  const board = orderTicketBoard(facts)
  assert.strictEqual(blocked.length, 3, 'Map V2 看板应识别 03/04/05 三张被阻塞')
  assert.strictEqual(ready.length, 1, 'Map V2 看板仅剩 02 可接')
  assert.strictEqual(board.open.length, 4, 'orderTicketBoard 四张开放子票全部排序输出')
  ok('Map V2 ticketCardFactsOf/orderTicketBoard：数字阻塞边命中补零键（blocked=3, ready=1）')

  // 2. 原生 Web Board 任务板投影：同样把 03/04/05 判成 isBlocked，02 可接
  const projected = projectBoardItems({
    canonicalCwd: 'D:/demo',
    rawCwd: 'D:/demo',
    rev: 1,
    backendId: 'markdown',
    snapshot: snap,
    checks: null,
    notifications: { items: [], unreadCount: 0 },
    labelColors: [],
    updatedAt: 1,
    syncState: 'idle',
    lastError: null,
  })
  const childBoardItems = projected.items.filter((it) => it.parentKey === '01')
  assert.strictEqual(childBoardItems.length, 4, 'Board 投影出 4 张子票')
  assert.strictEqual(childBoardItems.filter((it) => it.isBlocked).length, 3, 'Board 投影 blocked 为 3')
  assert.strictEqual(childBoardItems.filter((it) => it.isTakeable).length, 1, 'Board 投影仅 02 可接')
  ok('Board projectBoardItems：与 Map V2 同口径判 blocked=3 / takeable=1')

  // —— 静态：首屏快照的 composer 分支也要算分组计数（与刷新同口径），两条路阻塞边同形 ——
  const snapSrc: string = fs.readFileSync(path.join(ROOT, 'src', 'refresh', 'rooms', 'host', 'session-snapshot-cache.ts'), 'utf8')
  const refSrc: string = fs.readFileSync(path.join(ROOT, 'src', 'refresh', 'rooms', 'host', 'session-refresh-schedule.ts'), 'utf8')
  const snapComposer: string = snapSrc.slice(snapSrc.indexOf('if (useComposer)'), snapSrc.indexOf('// 统一契约'))
  assert.ok(/m\.stats\s*=/.test(snapComposer), '首屏 composer 分支给地图算 m.stats（首屏即有 0/4，不必等刷新）')
  ok('sessionSnapshot composer 分支算 m.stats')
  assert.ok(/parseInt/.test(snapComposer), '首屏 composer 分支阻塞边压成数字（与刷新同形）')
  assert.ok(/parseInt/.test(refSrc), '刷新 composer 分支阻塞边压成数字')
  ok('两条路阻塞边归一同形（数字）')
  assert.ok(!fs.existsSync(path.join(ROOT, 'src', 'client')), '旧客户端 src/client 已物理退役')
  ok('旧 src/client 已物理移除')

  console.log(`verify-1431-snapshot-refresh-parity: ${passed} passed`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
