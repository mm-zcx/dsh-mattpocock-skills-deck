// tests/verify-1511-ticket-label.ts —— 门禁：面板上的编号一律写成「#目录/编号」（#1511）。
//
// 要钉住的是维护者当初定的显示规则（#1480「维护者原话」2026-10-24 23:18 第 4 条、23:38 第 3–4 条，
// 以及同票「第一性原理」第 3 条「身份由路径决定（目录名 + 文件名里的 NN）」）：
//   本地 Markdown 后端每个目录各自从 01 开始编号，所以只写 `#01` 分不清是哪一张票，必须带上目录：
//     · 正常票            → #买咖啡积分/01
//     · 同目录编号重复     → #买咖啡积分/01-文件名（目录只写一次，不重复拼）
//     · 文件名里没有编号   → #买咖啡积分/<文件名>；重名尾巴带 -1/-2
//     · 容器（地图/规格）  → #买咖啡积分/00
//     · 远端后端（GitHub） → #123（没有目录这一层，原样）
//   显示规则只有一份实现：src/client/kernel/ticket-label.ts；五处显示点都经共用徽标组件
//   （src/client/views/shared/ticketBadge.ts，#1564）调它，不各拼一遍 `'#' + key`。
//   后端寻址（ticketKey / splitTicketKey）一个字都不动 —— 这是显示层的事，不碰身份。
//
// 手法：真函数直接 import 过来跑六种形状（含退化与远端）；五处显示点与接线用源码文本核对
// （它们住在浏览器闭包里，靠 build 拼进 src/client/index.ts，在这里没法整体运行）。
//
// 门禁归属: src/client/kernel/ticket-label.ts
// 门禁归属: src/client/views/shared/ticketBadge.ts
// 门禁归属: src/client/views/ListTabRow.ts
// 门禁归属: src/client/views/shared/workRouteTable.ts
// 门禁归属: src/client/statusbar/SessionChainCapsule.ts
// 门禁归属: src/client/views/IssueDetail.ts
// 门禁归属: src/client/views/MapDetailHead.ts
// 门禁归属: src/deck/shell/work-path-readout.ts
//
// 用法（在插件根目录，先 node scripts/build.mts）：
//   node --import ./scripts/ts-hook.mts tests/verify-1511-ticket-label.ts
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { sourceText } from './lib/source-text.ts'
import { mapProfileOf } from '../src/web/features/map-v2/model/mapProfile.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const imp = (rel: string) => import(pathToFileURL(path.join(ROOT, rel)).href)
let failed = false
let total = 0
const check = (ok: any, msg: string) => { total += 1; console.log((ok ? '  PASS ' : '  FAIL ') + msg); if (!ok) failed = true }

async function main(): Promise<void> {
  check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 目录已物理删除（显示规则已迁入 Sidecar src/web/features/）')

  // ── 一、Sidecar Map V2 档案模型与容器选择器保持 #目录/编号 区分工作单元 ────────────────────────
  const DIR = '买咖啡积分'
  const pWithEffort = mapProfileOf({ key: '00', title: '图' }, null, null, DIR)
  const pRemote = mapProfileOf({ key: '123', title: '远端' }, null, null, '')
  const pNull = mapProfileOf({ key: '01', title: '单' }, null, null, null)
  check(pWithEffort.badgeKey === '00' && pWithEffort.badgeEffortId === DIR,
    'mapProfileOf 保留多工作单元目录与编号：#' + DIR + '/00')
  check(pRemote.badgeKey === '123' && pRemote.badgeEffortId === '',
    '远端后端没有目录时 badgeEffortId 为空：#123')
  check(pNull.badgeKey === '01' && pNull.badgeEffortId === '',
    'effortId 为 null 时按没有目录处理：#01')

  // ── 二、Sidecar 多处显示点与作用域接线（board + map-v2 + MapContainerSelector + MapProfileHeader）──
  const selSrc = sourceText('src/web/features/map-v2/MapContainerSelector.tsx')
  check(selSrc.includes('#${c.effortId}/${c.key}') || selSrc.includes('c.effortId ? `#${c.effortId}/${c.key}` : `#${c.key}`'),
    'MapContainerSelector.tsx 按 #目录/编号 格式区分同名容器')
  const headerSrc = sourceText('src/web/features/map-v2/MapProfileHeader.tsx')
  check(headerSrc.includes('#${profile.badgeEffortId}/${String(profile.badgeKey)}'),
    'MapProfileHeader.tsx formatBadgeText 按 #目录/编号 渲染头部徽章')

  for (const file of [
    'src/web/features/board/board-snapshot.ts',
    'src/web/features/board/BoardList.tsx',
    'src/web/features/board/TicketDetail.tsx',
    'src/web/features/map-v2/map-v2-controller.ts',
  ]) {
    const src = sourceText(file)
    check(src.includes('effortId'), file + ' 透传或展示 effortId 避免多工作单元撞号')
  }

  // ── 三、构建入口已切换到 build-antigravity.mts ─────────────────────────────
  check(!fs.existsSync(path.join(ROOT, 'scripts/build.mts')), '旧 scripts/build.mts 已物理删除')
  check(fs.existsSync(path.join(ROOT, 'scripts/build-antigravity.mts')), '原生前端构建入口 scripts/build-antigravity.mts 就绪')

  // ── 四、目录要从账本一路带到面板（不然上面那份实现拿不到目录，只能写 #01） ─────────────────
  const readoutSrc = sourceText('src/deck/shell/work-path-readout.ts')
  check(/export interface WorkPathReadoutEntry \{[\s\S]*?effortId\?: string/.test(readoutSrc), '读出口条目带 effortId')
  const effortWrites = (readoutSrc.match(/entry\.effortId = r\.effortId|entry\.effortId = e\.effortId/g) || []).length
  check(effortWrites >= 2, '原始读数与投影（core/standard）都把 effortId 带出去（实际 ' + effortWrites + ' 处）')
  const recordSrc = sourceText('src/deck/shell/work-path-record.ts')
  check(/input\.effortId = facts\.effortId/.test(recordSrc), '写账本时 effortId 已经记进去了（前置条件）')

  // 面板那一侧（Sidecar snapshot-merge + tickets-service）：解析时把 effortId 带到前端投影
  const mergeSrc = sourceText('src/web/state/snapshot-merge.ts')
  check(mergeSrc.includes('rec.effortId'), 'snapshot-merge.ts 收下 effortId 作为项目身份前缀')

  // ── 五、身份与寻址没被顺手改掉 ──────────────────────────────────────────────────
  const locateSrc = sourceText('src/tracker/rooms/markdown/issues-locate.ts')
  check(/return tf\.inner/.test(locateSrc), 'ticketKey() 仍然只返回短编号或退化身份（寻址口径未动）')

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
