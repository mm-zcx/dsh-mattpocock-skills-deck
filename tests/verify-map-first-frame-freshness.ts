// tests/verify-map-first-frame-freshness.ts —— #1696 门禁：地图详情首帧用快照已知数据画，加载与失败都不把已知画成空
// https://github.com/FeatherHunter/dsh-mattpocock-skills-deck/issues/1696
// 门禁归属: src/host/tracker/snapshotAssemble.ts
// 门禁归属: src/host/tracker/snapshot.ts
// 门禁归属: src/web/features/map-v2/index.tsx
// 门禁归属: src/web/features/map-v2/model/ticketFeed.ts
//
// 阶段四去 DSH 壳适配：直接运行原生 Sidecar `src/web/features/map-v2/model/` 组合投影模型
// (`mapDetailPageModelOf` + `ticketFeedOf` + `ticketCardFactsOf` + `orderTicketBoard`)，
// 并使用 `react-dom/server` 静态渲染原生 TSX 组件 `MapProfileHeader` + `TicketCardWall`；
// 产物验证切换至经典 IIFE 分包 `sidecars/deck_pane/web/tab-map-v2.js` 与零旧壳断言。
//
// 跑法：node --import ./scripts/ts-hook.mts tests/verify-map-first-frame-freshness.ts
import fs from 'node:fs'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { printGateResult } from './lib/gate-result.ts'
import { L_CARDS, L_FLOW, L_LABELS, L_PAGES, L_PANEL, L_WORD } from '../src/web/generated/locale-data.ts'
import { mapDetailPageModelOf } from '../src/web/features/map-v2/model/index.ts'
import { buildMapDetailPageModel } from '../src/web/features/map-v2/map-v2-controller.ts'

// 为导入原生 `.tsx` 组件注册按需 esbuild 转译与 `.js -> .tsx` 局部解析钩子
const esbuild = await import('esbuild')
registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith('.js') && context.parentURL) {
      const parentPath = fileURLToPath(context.parentURL)
      const base = path.resolve(path.dirname(parentPath), specifier.slice(0, -3))
      if (!fs.existsSync(base + '.ts') && !fs.existsSync(base + '.js') && fs.existsSync(base + '.tsx')) {
        return { url: pathToFileURL(base + '.tsx').href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.tsx')) {
      const src = fs.readFileSync(fileURLToPath(url), 'utf8')
      const transformed = esbuild.transformSync(src, {
        loader: 'tsx',
        jsx: 'automatic',
        format: 'esm',
        target: 'es2020',
        sourcefile: fileURLToPath(url),
      })
      return { format: 'module', source: transformed.code, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

const { MapProfileHeader } = await import('../src/web/features/map-v2/MapProfileHeader.tsx')
const { TicketCardWall } = await import('../src/web/features/map-v2/TicketCardWall.tsx')

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const GATE = 'verify-map-first-frame-freshness'

let total = 0
let failed = 0
function check(ok: any, msg: string, detail?: any): void {
  total += 1
  if (!ok) failed += 1
  console.log((ok ? '  PASS ' : '  FAIL ') + msg + (ok || detail === undefined ? '' : '（实得 ' + JSON.stringify(detail) + '）'))
}

// ---- 原生界面词表：合并 L_CARDS / L_FLOW / L_PAGES / L_PANEL 的中文真源 ----
const DICT_ZH: Record<string, string> = {
  ...(L_CARDS.zh as Record<string, string>),
  ...(L_FLOW.zh as Record<string, string>),
  ...(L_LABELS.zh as Record<string, string>),
  ...(L_PAGES.zh as Record<string, string>),
  ...(L_PANEL.zh as Record<string, string>),
  ...(L_WORD.zh as Record<string, string>),
}
const trFn = (key: any, params?: any): string => {
  const k = String(key)
  let s = Object.prototype.hasOwnProperty.call(DICT_ZH, k) ? DICT_ZH[k] : k
  if (params) s = s.replace(/\{(\w+)\}/g, (m: string, name: string) => (name in params ? String(params[name]) : m))
  return s
}

// ---- 假世界：真 assembleSnapshot + 真 carryOverMapTickets（宿主重建快照的同一段路） ----
const { assembleSnapshot, carryOverMapTickets } = await import('../src/host/tracker/snapshotAssemble.ts')

function issue(n: number, extra: any = {}) {
  return Object.assign({
    key: String(n), number: n, effortId: 'default', type: 'issue', title: '票 ' + n,
    state: 'OPEN', body: '', url: 'https://x/' + n, createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-20T00:00:00Z', closedAt: null, parentKey: null, labels: [], assignees: [],
    author: { login: 'me' }, blockedBy: [], comments: [], isPullRequest: false, mergedAt: null,
  }, extra)
}
// 容器 100：201 被 301 挡着，305 可接，401 已关闭；容器 500 已关闭（首帧子票为空是现行口径）。
function fullRows() {
  return [
    issue(100, { type: 'map', title: '地图 100' }),
    issue(201, { parentKey: '100', blockedBy: [{ key: '301' }], title: '子票 201' }),
    issue(301, { parentKey: '100', title: '阻塞者 301' }),
    issue(305, { parentKey: '100', title: '子票 305' }),
    issue(401, { parentKey: '100', state: 'CLOSED', title: '子票 401' }),
    issue(500, { type: 'map', state: 'CLOSED', title: '已关闭地图 500' }),
    issue(501, { parentKey: '500', state: 'CLOSED', title: '子票 501' }),
  ]
}
// 降级来源：REST 列表行没有父子边与依赖边（父边靠容器 sub_issues 兜底、依赖整份没表达），且只回了两行。
function degradedRows() {
  return [
    issue(100, { type: 'map', title: '地图 100' }),
    issue(201, { parentKey: '100', title: '子票 201（降级）', updatedAt: '2026-09-25T00:00:00Z' }),
  ]
}
const NOW = 1700000000000
const prevSnapshot: any = carryOverMapTickets(null, assembleSnapshot({ owner: 'o', name: 'r' }, fullRows()), { sourceComplete: true, nowMs: NOW - 60000 })
const firstSnapshot: any = carryOverMapTickets(prevSnapshot, assembleSnapshot({ owner: 'o', name: 'r' }, fullRows()), { sourceComplete: true, nowMs: NOW })
const degradedSnapshot: any = carryOverMapTickets(prevSnapshot, assembleSnapshot({ owner: 'o', name: 'r' }, degradedRows()), { sourceComplete: false, nowMs: NOW })
const rawSnapshot: any = assembleSnapshot({ owner: 'o', name: 'r' }, fullRows())

const mapOf = (snap: any, key = '100') => snap.maps.filter((m: any) => String(m.key) === key)[0]
const ticketOf = (snap: any, n: number) => (mapOf(snap).tickets || []).filter((t: any) => Number(t.number) === n)[0]

// ---- 原生模型 + 真 React 组件渲染入口（档案头 MapProfileHeader + 卡片墙 TicketCardWall） ----
function renderPage(snapshot: any, mapKey: string, bucket: any): string {
  const mapRow: any = mapOf(snapshot, mapKey)
  const model = mapDetailPageModelOf({
    map: mapRow || null,
    bucket: bucket || null,
    effortId: String(mapRow?.effortId ?? ''),
    cardIdPrefix: `m2-${String(mapRow?.effortId ?? 'default')}-${mapKey}-`,
    actionOf: () => 'execute',
    textOf: trFn,
  })
  const liveSyncing = Boolean(bucket && bucket.mode === 'loading')
  const feedErrorMessage = bucket && bucket.mode === 'err' && bucket.error
    ? (typeof bucket.error === 'string' ? bucket.error : String(bucket.error.message || ''))
    : ''
  return renderToStaticMarkup(
    React.createElement(
      'div',
      null,
      React.createElement(MapProfileHeader, {
        profile: model.profile,
        counts: model.counts,
        feed: model.feed,
        locale: 'zh',
        tr: trFn,
        liveSyncing,
        feedErrorMessage,
        feedPartial: false,
        feedSource: model.feed.source,
        containerActionLabel: trFn('card.act.execute'),
        hasSourceUrl: true,
        onRetry: () => {},
        onOpenContainerArchive: () => {},
        onOpenContainerSource: () => {},
        onTriggerContainerAction: () => {},
      }),
      React.createElement(TicketCardWall, { model, locale: 'zh', tr: trFn }),
    ),
  )
}
const countOf = (s: string, sub: string) => s.split(sub).length - 1
const blockedCountText = (html: string) => {
  const m = html.match(/data-testid="map-v2-count-blocked"[^>]*>([^<]*)</)
  return m ? m[1] : ''
}
const cardIds = (html: string) =>
  (html.match(/data-ticket-key="([^"]+)"/g) || []).map((x) => String(x).replace(/^data-ticket-key="([^"]+)"$/, '$1'))

// ---- A 快照层：归一化后的首帧形状 ----
{
  const map = mapOf(firstSnapshot)
  check(Array.isArray(map.tickets) && map.tickets.length === 4, 'A1 完整来源：容器首帧带四张子票（含已关闭那张）', map.tickets && map.tickets.length)
  check(map.tickets.every((t: any) => typeof t.number === 'number'), 'A2 子票票号是数字（客户端按数字查阻塞者）', map.tickets.map((t: any) => t.number))
  const blocked = ticketOf(firstSnapshot, 201)
  check(JSON.stringify(blocked.blockedBy) === JSON.stringify([301]), 'A3 阻塞边归一成数字票号', blocked.blockedBy)
  check((ticketOf(firstSnapshot, 301).blocks || []).indexOf(201) >= 0, 'A4 反向边 blocks 由阻塞关系推出来（被挡的那张挂在阻塞者上）', ticketOf(firstSnapshot, 301).blocks)
  check(map.stats && map.stats.total === 4 && map.stats.open === 3 && map.stats.closed === 1, 'A5 容器计数：四张、开着三张、关闭一张', map.stats)
  check(map.stats && map.stats.blocked === 1, 'A6 容器计数里有被挡一张', map.stats && map.stats.blocked)
  check(map.stats && Array.isArray(map.stats.levels) && map.stats.levels.length === 2, 'A7 层级随首帧一起算好（两层）', map.stats && map.stats.levels)
  check(Number(blocked.level) === 1 && map.stats.levelOf['201'] === 1, 'A8 被挡那张在第 1 层', { level: blocked.level, levelOf: map.stats.levelOf })
  check(Array.isArray(mapOf(firstSnapshot, '500').tickets) && mapOf(firstSnapshot, '500').tickets.length === 0, 'A9 已关闭容器首帧子票为空（现行口径不动）')
}

// ---- B 首帧渲染：没有按需取数桶时直接画快照行 ----
{
  const html = renderPage(firstSnapshot, '100', null)
  check(blockedCountText(html) === trFn('map.grpBlocked', { n: 1 }), 'B1 首帧计数：被阻塞 1（数字来自快照计数）', blockedCountText(html))
  check(html.indexOf(trFn('map.grpTakeable', { n: 2 })) >= 0, 'B2 首帧计数：可接 2')
  check(html.indexOf(trFn('map.subCount', { n: 4, c: 1 })) >= 0, 'B3 首帧子票那句用快照已知总数与已关闭数')
  check(html.indexOf('data-testid="map-v2-card-blocked-201"') >= 0 && html.indexOf('被 #301 阻塞') >= 0, 'B4 首帧画出被挡关系（被 #301 阻塞）')
  check(html.indexOf('data-testid="map-v2-card-201"') >= 0 && /data-testid="map-v2-card-201"[^>]*data-ticket-status="blocked"/.test(html), 'B5 被挡那张画成被挡态卡片')
  check(countOf(html, '<article ') === 4, 'B6 首帧画出四张子票卡', countOf(html, '<article '))
  const ids = cardIds(html)
  check(ids.indexOf('201') > ids.indexOf('305') && ids.indexOf('201') < ids.indexOf('401'), 'B7 排序在投影层：被挡的排在可接之后、已完成之前（在办→可接→被挡→已完成）', ids)
  check(html.indexOf('data-testid="map-v2-card-401"') >= 0, 'B8 已关闭那张也在首帧画出来（卡片流收在最后一段）')
}

// ---- C 失败：按需取数失败不清空已知 ----
{
  const errBucket = { mode: 'err', ts: NOW, error: 'boom', items: null, stats: null }
  const html = renderPage(firstSnapshot, '100', errBucket)
  check(blockedCountText(html) === trFn('map.grpBlocked', { n: 1 }), 'C1 取数失败后被阻塞计数仍是 1', blockedCountText(html))
  check(html.indexOf('data-testid="map-v2-card-201"') >= 0, 'C2 取数失败后被挡卡片还在')
  check(html.indexOf('data-testid="map-v2-card-blocked-201"') >= 0, 'C3 取数失败后被挡关系还在')
  check(html.indexOf('data-feed-state="failed"') >= 0, 'C4 失败这件事由馈送状态栏说出来（不隐藏失败）')
  check(html.indexOf(trFn('map.subCountFail', { msg: 'boom' })) >= 0, 'C5 失败时子票那句说失败（不是把已知数藏起来）')
}

// ---- D 加载中：计数用已知真数，不写短横占位 ----
{
  const loadingBucket = { mode: 'loading', ts: NOW, items: null, stats: null }
  const html = renderPage(firstSnapshot, '100', loadingBucket)
  check(blockedCountText(html) === trFn('map.grpBlocked', { n: 1 }), 'D1 加载中被阻塞计数是真数（不是 – 占位）', blockedCountText(html))
  check(html.indexOf('data-live-syncing="1"') >= 0, 'D2 加载中标出同步态同时保留已知真数')
  check(html.indexOf('data-testid="map-v2-card-201"') >= 0, 'D3 加载中卡片照画（首帧不等取数）')
}

// ---- E 降级来源只补空缺：已知子票、阻塞边与计数不缩 ----
{
  const map = mapOf(degradedSnapshot)
  check(map.tickets.length === 4, 'E1 降级来源不缩子票：四张全在', map.tickets && map.tickets.length)
  check(JSON.stringify(ticketOf(degradedSnapshot, 201).blockedBy) === JSON.stringify([301]), 'E2 降级来源没表达的阻塞边沿用上次已知', ticketOf(degradedSnapshot, 201).blockedBy)
  check(map.stats.total === 4 && map.stats.blocked === 1, 'E3 降级来源计数不缩水', map.stats)
  check(map.carry && map.carry.kept >= 2, 'E4 补回了几张并留痕（carry.at/kept）', map.carry)
  const html = renderPage(degradedSnapshot, '100', null)
  check(blockedCountText(html) === trFn('map.grpBlocked', { n: 1 }), 'E5 降级快照首帧仍画被阻塞 1', blockedCountText(html))
  check(html.indexOf('data-testid="map-v2-card-305"') >= 0, 'E6 本次没回的已知子票 305 仍画出来')
  check(html.indexOf('子票 201（降级）') >= 0, 'E7 本次回的新内容（改过的标题）按增量合并进来')
}

// ---- F 负例：绕过宿主归一，首帧就画不出关系与计数（本票修的那一段真的在起作用） ----
{
  const rawMap = mapOf(rawSnapshot)
  check(!rawMap.stats, 'F1 反例：未经宿主归一的快照行没有容器计数', rawMap.stats)
  const rawHtml = renderPage(rawSnapshot, '100', null)
  check(blockedCountText(rawHtml) === trFn('map.grpBlocked', { n: 1 }),
    'F2 反例：原始行的阻塞者是对象、读不出编号，首帧只能按安全侧兜底算被挡', blockedCountText(rawHtml))
  check(rawHtml.indexOf('data-testid="map-v2-card-blocked-201"') >= 0 && rawHtml.indexOf('被 #301 阻塞') < 0,
    'F3 反例：原始行画不出「被 #301 阻塞」——归一化补上的编号与引用态才是关系可画的原因', rawHtml.indexOf('被 #301 阻塞'))
}

// ---- J 跨容器阻塞者首帧真投影（#1768）：阻塞者不在本图，按引用态判并被卡片画出来 ----
{
  const crossRows = [
    issue(600, { type: 'map', title: '地图 600' }),
    issue(1602, { parentKey: '600', title: '跨图被挡', blockedBy: [{ key: '6001', title: '别图里开着', state: 'OPEN' }] }),
    issue(1603, { parentKey: '600', title: '跨图可接', blockedBy: [{ key: '6002', title: '别图里已关', state: 'CLOSED' }] }),
    issue(1604, { parentKey: '600', title: '读不到状态', blockedBy: [{ key: '6003', title: '读不到状态' }] }),
  ]
  const crossSnapshot: any = carryOverMapTickets(null, assembleSnapshot({ owner: 'o', name: 'r' }, crossRows), { sourceComplete: true, nowMs: NOW })
  const crossMap = mapOf(crossSnapshot, '600')
  check(crossMap.stats && crossMap.stats.total === 3 && crossMap.stats.blocked === 2 && crossMap.stats.frontier === 1,
    'J1 跨容器三态计数：OPEN 与未知各挡一张，CLOSED 放行一张', crossMap.stats)
  const crossBlocked = (crossMap.tickets || []).filter((t: any) => Number(t.number) === 1602)[0]
  check(!!crossBlocked && Array.isArray(crossBlocked.blockedByRefs) && crossBlocked.blockedByRefs[0].state === 'OPEN' &&
    crossBlocked.blockedByRefs[0].title === '别图里开着',
    'J2 首帧子票行带阻塞者引用态（编号/标题/状态）', crossBlocked && JSON.stringify(crossBlocked.blockedByRefs))
  const crossHtml = renderPage(crossSnapshot, '600', null)
  check(blockedCountText(crossHtml) === trFn('map.grpBlocked', { n: 2 }),
    'J3 真投影首帧：跨容器被挡计数是 2（不是 0，也不再算成可接）', blockedCountText(crossHtml))
  check(crossHtml.indexOf(trFn('map.grpTakeable', { n: 1 })) >= 0,
    'J4 真投影首帧：只有引用态明确关闭的那张算可接')
  check(crossHtml.indexOf('data-testid="map-v2-card-blocked-1602"') >= 0 && crossHtml.indexOf('被 #6001 阻塞') >= 0,
    'J5 首帧画出跨容器被挡封印（被 #6001 阻塞）')
  check(crossHtml.indexOf('被 #6003 阻塞') >= 0,
    'J6 读不到状态的阻塞者也画出来（按安全侧算被挡，不装作可接）')
}

// ---- K 档案标题身份标记（#1803）：容器词 + 编号徽标排在标题文字前面 ----
{
  const specRows = [issue(700, { type: 'spec', title: '规格 700' })]
  const specSnapshot: any = carryOverMapTickets(null, assembleSnapshot({ owner: 'o', name: 'r' }, specRows), { sourceComplete: true, nowMs: NOW })
  const mapHtml = renderPage(firstSnapshot, '100', null)
  const specHtml = renderPage(specSnapshot, '700', null)
  const idBlockOf = (html: string) => {
    const start = html.indexOf('data-testid="map-v2-kind-badge"')
    const end = html.indexOf('data-testid="map-v2-profile-title"')
    return start >= 0 && end > start ? html.slice(start, end) : ''
  }
  const mapIdBlock = idBlockOf(mapHtml)
  const specIdBlock = idBlockOf(specHtml)
  check(mapIdBlock.indexOf(trFn('type.map')) >= 0, 'K1 探索地图的身份标记写「探索地图」', mapIdBlock)
  check(mapIdBlock.indexOf('map-v2-badge-key') >= 0 && mapIdBlock.indexOf('#default/100') >= 0,
    'K2 身份标记里有编号徽标（#default/100）', mapIdBlock)
  check(specIdBlock.indexOf(trFn('type.spec')) >= 0 && specIdBlock.indexOf('map-v2-badge-key') >= 0 && specIdBlock.indexOf('#default/700') >= 0,
    'K3 规格的身份标记写「规格」并带编号徽标', specIdBlock)
  check(mapHtml.indexOf('data-testid="map-v2-kind-badge"') >= 0 && mapHtml.indexOf('data-testid="map-v2-kind-badge"') < mapHtml.indexOf('data-testid="map-v2-profile-title"'),
    'K4 身份标记排在标题文字前面', [mapHtml.indexOf('data-testid="map-v2-kind-badge"'), mapHtml.indexOf('data-testid="map-v2-profile-title"')])
}

// ---- G 原生源码与 Sidecar 分包产物对齐 ----
{
  const pageSrc = fs.readFileSync(path.join(ROOT, 'src/web/features/map-v2/index.tsx'), 'utf8')
  const feedWebSrc = fs.readFileSync(path.join(ROOT, 'src/web/features/map-v2/model/ticketFeed.ts'), 'utf8')
  const ctrlCheck = typeof buildMapDetailPageModel === 'function'
  const bundlePath = path.join(ROOT, 'sidecars/deck_pane/web/assets/chunks/tab-map-v2.js')
  const bundle = fs.existsSync(bundlePath) ? fs.readFileSync(bundlePath, 'utf8') : ''
  check(!fs.existsSync(path.join(ROOT, 'src/client')) && !fs.existsSync(path.join(ROOT, 'sidecars/deck_pane/index.html')),
    'G0 旧 src/client 与单页 legacy index.html 已彻底退场')
  check(bundle.length > 0 && ctrlCheck, 'G1 Sidecar 经典 IIFE 分包 sidecars/deck_pane/web/assets/chunks/tab-map-v2.js 在盘上且控制器可用')
  check(pageSrc.includes('MapV2Feature') && bundle.includes('map-v2-wall'), 'G2 源码含 MapV2Feature 且产物含卡片墙标识（map-v2-wall）')
  check(feedWebSrc.includes('function ticketFeedOf(') && feedWebSrc.includes('function mergeTicketRows('), 'G3 原生前端 ticketFeed.ts 里有子票投影与增量合并')
  check(bundle.includes('map-v2-profile-header'), 'G4 原生分包产物里有地图档案头标识（map-v2-profile-header）')
}

console.log('')
console.log(failed ? '#1696 门禁失败 ' + failed + ' 项（共 ' + total + ' 条）' : '#1696 门禁全部通过（共 ' + total + ' 条）')
printGateResult(GATE, total, failed)
process.exit(failed ? 1 : 0)
