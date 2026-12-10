// tests/verify-1237-mapdetail-copy.ts —— #1237 门禁：Sidecar 地图 V2 子票卡四个动作 + 头部徽章紫/蓝分流
// 用法: node --import ./scripts/ts-hook.mts tests/verify-1237-mapdetail-copy.ts
import fs from 'node:fs'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
;(globalThis as unknown as { React?: unknown }).React = React

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && specifier.endsWith('.js') && context.parentURL?.startsWith('file:')) {
      const parentFile = fileURLToPath(context.parentURL)
      const tsxCandidate = path.resolve(path.dirname(parentFile), specifier.slice(0, -3) + '.tsx')
      if (fs.existsSync(tsxCandidate)) {
        return { url: new URL(specifier.slice(0, -3) + '.tsx', context.parentURL).href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.tsx')) {
      const filePath = fileURLToPath(url)
      const source = fs.readFileSync(filePath, 'utf8')
      const compiled = transformSync(source, { loader: 'tsx', format: 'esm', jsx: 'automatic', jsxImportSource: 'react', target: 'es2022', sourcefile: filePath })
      return { format: 'module', source: compiled.code, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

const { MapTicketCard } = await import('../src/web/features/map-v2/MapTicketCard.tsx')
const { MapProfileHeader } = await import('../src/web/features/map-v2/MapProfileHeader.tsx')
const { mapDetailPageModelOf } = await import('../src/web/features/map-v2/model/mapDetailPageModel.ts')
const { sourceActionOfRow } = await import('../src/web/features/map-v2/map-v2-controller.ts')
const { tr } = await import('../src/web/shell/i18n.ts')

let failures = 0
let total = 0
const check = (ok: unknown, msg: string) => { total += 1; console.log((ok ? '  PASS ' : '  FAIL ') + msg); if (!ok) failures++ }

check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 目录已物理删除')

const trZh = (k: string, p?: Record<string, string | number>) => tr('zh', k, p)

function openTicket() {
  return { number: 1231, key: '1231', effortId: 'default', title: '子票', state: 'OPEN', blockedBy: [], labels: [{ name: 'bug' }], url: 'https://github.com/o/r/issues/1231' }
}

function buildAndRender(tickets: any[], kind?: 'map' | 'spec') {
  const model = mapDetailPageModelOf({
    map: { key: '1228', number: 1228, title: '地图', state: 'OPEN', type: kind === 'spec' ? 'spec' : 'map', destination: '目的地' },
    effortId: 'default',
    bucket: { mode: 'real', items: tickets },
    cardIdPrefix: 'map-v2',
    actionOf: (r: any) => sourceActionOfRow(r),
    textOf: (k: string, p?: any) => trZh(k, p),
    handlers: () => ({ onMain: () => {}, onNew: () => {}, onCopy: () => {}, onOpen: () => {}, onCard: () => {} }),
  })
  const headerHtml = renderToStaticMarkup(React.createElement(MapProfileHeader as any, {
    profile: model.profile,
    counts: model.counts,
    feed: model.feed,
    locale: 'zh',
    tr: trZh,
    liveSyncing: false,
    feedErrorMessage: '',
    feedPartial: false,
    feedSource: 'live',
    containerActionLabel: '推进',
    hasSourceUrl: true,
    onRetry: () => {},
    onOpenContainerArchive: () => {},
    onOpenContainerSource: () => {},
    onTriggerContainerAction: () => {},
  }))
  const allFacts = model.board.open.concat(model.board.closed)
  const cardsHtml = model.cards.sequence.map((card: any, idx: number) =>
    renderToStaticMarkup(React.createElement(MapTicketCard as any, { card, facts: allFacts[idx], locale: 'zh', tr: trZh, lit: false }))
  ).join('\n')
  return { headerHtml, cardsHtml, model }
}

// ---- A 组：OPEN 非阻塞子票卡必须画出全部动作，顺次为主动作→新会话→详情→复制→外链 ----
{
  const { cardsHtml } = buildAndRender([openTicket()])
  check(cardsHtml.includes('map-v2-card-main-1231'), 'A1 地图子票卡有主动作按钮')
  check(cardsHtml.includes('map-v2-card-new-1231') && cardsHtml.includes(trZh('card.newSession')), 'A2 地图子票卡有新会话按钮')
  check(cardsHtml.includes('map-v2-card-copy-1231') && cardsHtml.includes(trZh('card.copyLink')), 'A3 地图子票卡有复制链接按钮')
  check(cardsHtml.includes('map-v2-card-open-source-1231') && cardsHtml.includes(trZh('card.openLink')), 'A4 地图子票卡有外链打开按钮')
  const iNew = cardsHtml.indexOf('map-v2-card-new-1231')
  const iCopy = cardsHtml.indexOf('map-v2-card-copy-1231')
  const iOpen = cardsHtml.indexOf('map-v2-card-open-source-1231')
  check(iNew >= 0 && iCopy > iNew && iOpen > iCopy, 'A5 按钮顺序为新会话→复制→外链')
}

// ---- B/C 组：原生地图 V2 与技能详情复用 copyTextSafely + toast.copied 剪贴板反馈 ----
{
  const mapIndexSrc = fs.readFileSync(path.join(ROOT, 'src/web/features/map-v2/index.tsx'), 'utf8')
  const skillsModelSrc = fs.readFileSync(path.join(ROOT, 'src/web/features/skills/skills-model.ts'), 'utf8')
  check(mapIndexSrc.includes('copyTextSafe') && mapIndexSrc.includes("tr('toast.copied')"),
    'B/C Map V2 使用原生 copyTextSafe 写入剪贴板并给出 toast.copied 反馈')
  check(skillsModelSrc.includes('copyTextSafely'), '技能页具备同源剪贴板安全写入 helper')
}

// ---- D 组：已关闭与被阻塞的票主动作/新会话置灰 ----
{
  const closed = Object.assign(openTicket(), { key: '1232', number: 1232, state: 'CLOSED' })
  const { cardsHtml } = buildAndRender([closed])
  check(cardsHtml.includes('data-testid="map-v2-card-main-1232" disabled=""') || cardsHtml.includes('aria-disabled="true"'),
    'D1 已关闭票主动作置灰不可点')

  const blocker = Object.assign(openTicket(), { number: 1, key: '1', title: '阻塞者' })
  const blocked = Object.assign(openTicket(), { number: 2, key: '2', blockedBy: [1] })
  const { cardsHtml: blockedHtml } = buildAndRender([blocker, blocked])
  check(blockedHtml.includes('map-v2-card-blocked-2') && blockedHtml.includes('#1'),
    'D2 被阻塞票画阻塞封条并指向阻塞者 #1')
}

// ---- E 组：头部编号徽章 #目录/编号 与 地图紫 / 规格蓝 双模语义身份色分流 ----
{
  const { headerHtml: mapHtml } = buildAndRender([openTicket()], 'map')
  const { headerHtml: specHtml } = buildAndRender([openTicket()], 'spec')
  const tokensCss = fs.readFileSync(path.join(ROOT, 'src/web/styles/tokens.css'), 'utf8')
  const mapV2Css = fs.readFileSync(path.join(ROOT, 'src/web/styles/map-v2.css'), 'utf8')
  check(mapHtml.includes('data-testid="map-v2-badge-key"') && mapHtml.includes('#default/1228'),
    'E1/E2 头部编号徽章显示 #目录/编号 (#default/1228)')
  check(
    mapHtml.includes('data-container-kind="map"')
      && mapHtml.includes('is-map')
      && tokensCss.includes('--ms-map-purple: #c084fc')
      && mapV2Css.includes('var(--ms-map-border)'),
    'E3 探索地图由双模语义令牌与探索紫基准常量 #c084fc 驱动',
  )
  check(
    specHtml.includes('data-container-kind="spec"')
      && specHtml.includes('is-spec')
      && tokensCss.includes('--ms-spec-blue: #1D4ED8')
      && mapV2Css.includes('var(--ms-spec-border)'),
    'E3b 规格容器由双模语义令牌与规格蓝基准常量 #1D4ED8 驱动',
  )
  check(mapHtml.includes('地图'), 'E5 头部显示地图标题')
}

console.log(failures ? `\n#1237 门禁失败 ${failures} 项（共 ${total} 条）` : `\n#1237 门禁全部通过（共 ${total} 条）`)
if (failures) process.exit(1)
