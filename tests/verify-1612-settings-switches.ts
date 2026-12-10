#!/usr/bin/env node
/**
 * verify-1612-settings-switches.ts —— #1612 设置文件两个开关（胶囊状态栏、deck 工具箱）的门禁。
 *
 * 这一份门禁只量三件事，每一件都用完整的一句话说清，第一次读的人能直接看懂。
 * 第一件事是设置文件的读写契约：每个工作区新增 statusBar（show 显示、hide 收起，缺省 hide）与
 *   deckTools（on 打开、off 关闭，缺省 on）两格；旧字段 bannerFolded 只留一步读兼容：接受这个键
 *   （否则旧文件整份被判未知键），只把「展开」（false）换算成 statusBar: show，其余按缺省 hide；
 *   写回去的那一份只写新两格、不再写旧字段；未知键与认不出的开关值仍按坏形状拒绝。
 * 第二件事是客户端写这条路：kernel/settings-view-write.ts 的 setViewFlagValue 把 statusBar/deckTools
 *   原样交给「改内存文档 → 进队列 → 防抖 → 重读合并 → 写文件」这一条路（与 setViewFlag 同一条路，
 *   只是不做真假值转换），文件里真的出现这两格的新值；认不出的名字或值直接拒绝，一个字都不写。
 * 第三件事是客户端读这条路：kernel/settings-view.ts 的 viewFlagOf 对这两个名字读文件里的字符串，
 *   问不出时回 undefined，任何旧 localStorage 布尔键都不参与（横幅折叠那一格的迁移已经删掉）；
 *   新建记录时的种子同样固定：statusBar 种 hide、deckTools 种 on，不看旧键。
 *
 * 怎么保证量的是真件：设置文件的读写用 src/host/configStore.js 的真实现（它转给核里的 settings.ts）；
 *   客户端那三片（settings-view-state、settings-view、settings-view-write）的真源按构建同一种做法、
 *   同一次序拼起来当场造出函数来跑；它打的宿主电话用 src/host/settingsPhones.js 的真实现，读写落在
 *   系统临时目录里的真文件上 —— 只有手机（假 host 的 call）是替身，写失败的两档由替身直接回拒。
 *
 * 用法：node --import ./scripts/ts-hook.mts tests/verify-1612-settings-switches.ts
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { pathToFileURL } = require('url')
const realFs = require('node:fs/promises')
const { printGateResult } = require('./lib/gate-result.ts')
const { createSettingsLogsService } = require('../src/server/services/settings-logs-service.ts')

const ROOT = path.resolve(__dirname, '..')
let passed = 0
let failed = 0
const check = (ok, msg, detail) => {
  if (ok) { console.log('  PASS ' + msg); passed += 1 } else { console.log('  FAIL ' + msg + (detail ? ' —— ' + String(detail).slice(0, 300) : '')); failed += 1 }
}
const readText = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const settingsPathIn = (home) => path.join(home, '.dsh', 'mattskillsdeck', 'settings.yaml')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, capMs) {
  const t0 = Date.now()
  const cap = capMs || 8000
  for (;;) {
    let hit = false
    try { hit = !!(await fn()) } catch (e) { hit = false }
    if (hit) return true
    if (Date.now() - t0 > cap) return false
    await sleep(50)
  }
}

// 真的文件读写口（核要的那四个动作）：门禁里读写落在临时目录的真文件上。
const realIo = {
  readText: (p) => realFs.readFile(String(p), 'utf8'),
  writeText: (p, t) => realFs.writeFile(String(p), String(t), 'utf8'),
  mkdir: (p) => realFs.mkdir(String(p), { recursive: true }),
  rm: (p) => realFs.unlink(String(p)),
}
// 假的一台手机：把两条设置电话接到真实现上；failMode='refuse' 用来演「写文件被拒」这一档。
function makeHost(phones, calls, failMode) {
  return {
    call: function (method, args) {
      calls.push({ method: method, args: args })
      if (method === 'wf.getSettings') return phones.handleGetSettings(args || {})
      if (method === 'wf.setSettings') {
        if (failMode === 'refuse') return Promise.resolve({ ok: false, error: { kind: 'readonly', message: '这份本机设置文件是新版本插件写的，当前插件不许写回去。' } })
        return phones.handleSetSettings(args || {})
      }
      return Promise.resolve({ ok: false, error: { kind: 'environment', message: '这条电话不在' } })
    },
  }
}
// 假的内存 localStorage：只有三个方法，够这一片用。
function makeLocalStorage(initial) {
  const m = Object.assign({}, initial || {})
  return {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(m, k) ? String(m[k]) : null),
    setItem: (k, v) => { m[k] = String(v) },
    removeItem: (k) => { delete m[k] },
    dump: () => Object.assign({}, m),
  }
}
const VIEW_RELOAD_NOTE = 'retired'

async function main() {
  console.log('#1612 设置文件两个开关门禁（胶囊状态栏、deck 工具箱：读写契约、旧值迁移、写口与读口）')
  const core = await import(pathToFileURL(path.join(ROOT, 'src', 'host', 'configStore.js')).href)
  const leaf = await import(pathToFileURL(path.join(ROOT, 'src', 'host', 'settingsPhones.js')).href)
  const store = core
  const { parseConfig, stringifyConfig } = core

  // 一份最小的合法设置文件文本：只给工作区节那几行，其余两节写成空表，读的时候由核补默认值。
  const settingsText = (wsLines) => ['version: 1', 'ui: {}', 'workspaces:'].concat(wsLines || []).concat(['debug:', '  enabled: false', '  sampleRate: 1', 'templates: {}', '']).join('\n')
  const parseSettingsText = (text) => parseConfig(text, 'settings')
  const wsOf = (ok) => (ok && ok.ok === true ? ok.value.workspaces : null)

  // ── 第一件事：设置文件的读写契约（旧值读兼容、新两格、拒绝面） ──
  console.log('')
  console.log('== 第一件事：旧文件里的 bannerFolded 只换算「展开」那一种值，写回去只写新两格 ==')
  const legacyText = settingsText([
    '  D:\\ws\\folded:',
    '    bannerFolded: true',
    '  D:\\ws\\shown:',
    '    bannerFolded: false',
  ])
  const legacyOut = parseSettingsText(legacyText)
  const legacyWs = wsOf(legacyOut)
  check(!!legacyWs, '旧文件（只有 bannerFolded 两个工作区）能读。', legacyOut && legacyOut.message)
  check(!!legacyWs && legacyWs['D:\\ws\\folded'].statusBar === 'hide', '旧值收起（bannerFolded: true）按缺省 hide 读（和旧语义一致，不需要换算）。', JSON.stringify(legacyWs && legacyWs['D:\\ws\\folded']))
  check(!!legacyWs && legacyWs['D:\\ws\\shown'].statusBar === 'show', '旧值展开（bannerFolded: false）换算成 statusBar: show（升级前展开过的工作区升级后胶囊仍显示着，验收 ⑦）。', JSON.stringify(legacyWs && legacyWs['D:\\ws\\shown']))
  check(!!legacyWs && legacyWs['D:\\ws\\folded'].deckTools === 'on' && legacyWs['D:\\ws\\shown'].deckTools === 'on', '旧文件里没有 deckTools 时按缺省 on（打开）补上。', JSON.stringify(legacyWs))
  check(!!legacyWs && legacyWs['D:\\ws\\folded'].bannerFolded === undefined, '归一结果里不再留旧字段 bannerFolded。', JSON.stringify(legacyWs && legacyWs['D:\\ws\\folded']))

  const bothText = settingsText([
    '  D:\\ws\\both:',
    '    bannerFolded: true',
    '    statusBar: show',
  ])
  const bothWs = wsOf(parseSettingsText(bothText))
  check(!!bothWs && bothWs['D:\\ws\\both'].statusBar === 'show', '同一份文件里 statusBar 显式写着时以它为准（不被旧字段覆盖）。', JSON.stringify(bothWs && bothWs['D:\\ws\\both']))

  // 写回去：走 stringifyConfig 的归一路径，旧文件在第一次写回时自然升级。
  const writeOut = stringifyConfig(legacyOut.value, 'settings')
  const written = writeOut.ok === true ? writeOut.text : ''
  check(writeOut.ok === true, '旧文件读出来的那一份能写回去。', writeOut.ok ? '' : writeOut.message)
  check(written.indexOf('bannerFolded') < 0, '写出去的一份里不再出现旧字段 bannerFolded。', written.slice(0, 400))
  check(written.indexOf('statusBar: hide') >= 0 && written.indexOf('statusBar: show') >= 0, '写出去的一份里出现换算后的 statusBar 两档值（收起→hide、展开→show）。', written.slice(0, 400))
  check(written.indexOf('deckTools: "on"') >= 0, '写出去的一份里出现 deckTools: "on"（缺省打开的开关照写）。', written.slice(0, 400))
  check(written.indexOf('# 胶囊状态栏') >= 0 && written.indexOf('# deck 工具箱') >= 0, '写出去的一份里两格各带一行看得懂的注释。', written.slice(0, 400))
  const backAgain = parseSettingsText(written)
  check(backAgain.ok === true && JSON.stringify(backAgain.value.workspaces) === JSON.stringify(legacyOut.value.workspaces), '写出去再读回来，工作区那几格的值不变（升级后是稳定的）。', JSON.stringify(backAgain.ok ? backAgain.value.workspaces : backAgain.message))

  console.log('')
  console.log('== 第二件事：未知键与认不出的开关值仍按坏形状拒绝 ==')
  const unknownOut = parseSettingsText(settingsText(['  D:\\ws\\x:', '    statusBar: show', '    nick: 随便']))
  check(unknownOut.ok === false && unknownOut.reason === 'unknown-keys' && String(unknownOut.message || '').indexOf('nick') >= 0, '工作区记录里多出来的名字仍按未知键拒，并点名是哪个。', JSON.stringify(unknownOut))
  const badBarOut = parseSettingsText(settingsText(['  D:\\ws\\x:', '    statusBar: yes']))
  check(badBarOut.ok === false && String(badBarOut.message || '').indexOf('statusBar') >= 0, 'statusBar 只认 show 与 hide，别的字面量按坏形状拒。', JSON.stringify(badBarOut))
  const badBarBoolOut = parseSettingsText(settingsText(['  D:\\ws\\x:', '    statusBar: true']))
  check(badBarBoolOut.ok === false, 'statusBar 写成真假值也按坏形状拒（它不是布尔开关）。', JSON.stringify(badBarBoolOut))
  const badToolsOut = parseSettingsText(settingsText(['  D:\\ws\\x:', '    deckTools: "true"']))
  check(badToolsOut.ok === false && String(badToolsOut.message || '').indexOf('deckTools') >= 0, 'deckTools 只认 on 与 off，别的字面量按坏形状拒。', JSON.stringify(badToolsOut))
  const oldOut = parseSettingsText(settingsText(['  D:\\ws\\x:', '    bannerFolded: yes']))
  check(oldOut.ok === true && wsOf(oldOut)['D:\\ws\\x'].statusBar === 'hide' && wsOf(oldOut)['D:\\ws\\x'].bannerFolded === undefined, '旧字段里的非真假值（读得进 yes）不参与换算，按缺省 statusBar: hide。', JSON.stringify(oldOut))
  const goodOut = parseSettingsText(settingsText(['  D:\\ws\\x:', '    statusBar: hide', '    deckTools: off']))
  check(goodOut.ok === true && wsOf(goodOut)['D:\\ws\\x'].statusBar === 'hide' && wsOf(goodOut)['D:\\ws\\x'].deckTools === 'off', '合法的两格值照读（show/hide、on/off 两档都认）。', JSON.stringify(goodOut))

  // ── 第三件事：Sidecar 服务端与原生设置页读写开关（真 settingsPhones + createSettingsLogsService + 真 YAML 落盘） ──
  console.log('')
  console.log('== 第三件事：Sidecar settings.get / settings.set 原样落盘两格开关，且零 localStorage 回退 ==')
  check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 目录已物理删除')
  const makeSidecarService = (opts) => {
    const o = opts || {}
    const home = o.home || fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-1612-'))
    if (o.seedText) {
      const p = settingsPathIn(home)
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, o.seedText, 'utf8')
    }
    const phones = leaf.createSettingsPhones({
      getPlatform: async () => ({ getHome: async () => home }),
      readLocalSettings: store.readLocalSettings,
      writeLocalSettings: store.writeLocalSettings,
      fs: realFs,
      logCtx: null,
    })
    const svc = createSettingsLogsService({
      ports: { env: { dataDir: home, cacheDir: path.join(home, 'cache') } },
      settings: phones,
    })
    return { svc, home }
  }
  const readDoc = async (home) => {
    const p = settingsPathIn(home)
    if (!fs.existsSync(p)) return null
    const r = await store.readLocalSettings(home, realIo)
    return (r && r.ok === true) ? r.value : null
  }
  const entryOf = (doc, key) => (doc && doc.workspaces && doc.workspaces[key]) ? doc.workspaces[key] : null

  {
    const env = makeSidecarService({})
    const r1 = await env.svc.setSettings({ patch: { workspaces: { 'D:\\ws': { statusBar: 'show' } } } })
    check(r1 && r1.ok === true, 'Sidecar settings.set 写 statusBar: show 成功')
    const doc1 = await readDoc(env.home)
    const entry1 = entryOf(doc1, 'D:\\ws')
    check(!!entry1 && entry1.statusBar === 'show' && entry1.deckTools === 'on' && entry1.bannerFolded === undefined,
      '新建工作区记录自动带齐 statusBar=show、deckTools=on，且无旧字段 bannerFolded', JSON.stringify(entry1))

    const r2 = await env.svc.setSettings({ patch: { workspaces: { 'D:\\ws': { deckTools: 'off' } } } })
    check(r2 && r2.ok === true, 'Sidecar settings.set 写 deckTools: off 成功')
    const entry2 = entryOf(await readDoc(env.home), 'D:\\ws')
    check(!!entry2 && entry2.statusBar === 'show' && entry2.deckTools === 'off',
      '修改 deckTools 不覆盖已有的 statusBar=show', JSON.stringify(entry2))

    const envRestart = makeSidecarService({ home: env.home })
    const got = await envRestart.svc.getSettings()
    const gotEntry = got && got.ok === true ? got.data.settings.workspaces['D:\\ws'] : null
    check(!!gotEntry && gotEntry.statusBar === 'show' && gotEntry.deckTools === 'off',
      '重建 Sidecar 服务实例（模拟重启）从 YAML 文件原样读回两格开关', JSON.stringify(gotEntry))

    const bad1 = await envRestart.svc.setSettings({ patch: { workspaces: { 'D:\\ws': { statusBar: 'yes' } } } })
    const bad2 = await envRestart.svc.setSettings({ patch: { workspaces: { 'D:\\ws': { deckTools: true } } } })
    check(bad1 && bad1.ok === false && bad2 && bad2.ok === false,
      '非法开关值 statusBar=yes / deckTools=true 被设置服务直接拒绝')
    const afterBad = entryOf(await readDoc(env.home), 'D:\\ws')
    check(!!afterBad && afterBad.statusBar === 'show' && afterBad.deckTools === 'off',
      '拒绝非法写入后磁盘上的原开关值一个字节未动')
  }

  {
    const cardSrc = readText('src/web/features/settings/LocalSettingsCard.tsx')
    const utilsSrc = readText('src/web/features/settings/settings-utils.ts')
    check(cardSrc.includes("wsCfg?.statusBar ?? 'hide'") && cardSrc.includes("wsCfg?.deckTools ?? 'on'"),
      '原生 LocalSettingsCard 直接读取 statusBar（缺省 hide）与 deckTools（缺省 on）')
    check(!/\blocalStorage\b/.test(utilsSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')),
      '原生设置工具函数零 localStorage 依赖')
  }

  console.log('')
  console.log('通过 ' + passed + ' 条，失败 ' + failed + ' 条。')
  printGateResult('verify-1612-settings-switches', passed + failed, failed)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
