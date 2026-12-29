// verify-label-color-core.ts — 配色核心的纯函数门禁（#629 落地，阶段四切换至原生 Sidecar 前端）
// 查的是「外面看得见的行为」，不是实现细节：色值怎么归一、什么算合法、两个颜色算不算变了、
// 哪些行该发给后端、调色盘表格长什么样、词条引导句与原生前端标签配色抽屉接线。
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')

const ROOT = path.resolve(__dirname, '..')
let failed = false
let total = 0
const check = (ok, msg) => { total += 1; console.log((ok ? '  PASS ' : '  FAIL ') + msg); if (!ok) failed = true }

async function main() {
  console.log('配色核心纯函数门禁（#629：色值口径与空值语义、挑改动、提示词表格）')

  const colors = await import(pathToFileURL(path.join(ROOT, 'src/shared/label-color/src/colors.ts')).href)
  const prompt = await import(pathToFileURL(path.join(ROOT, 'src/shared/label-color/src/prompt.ts')).href)
  const ports = await import(pathToFileURL(path.join(ROOT, 'src/shared/label-color/src/ports.ts')).href)

  // ---- 0) 导出名清单（照 #616 的清单逐个点名，少一个当场红）----
  for (const name of ['normalizeColor', 'isColor', 'colorsDiffer', 'pickChangedRows']) {
    check(typeof colors[name] === 'function', 'colors.js 导出函数 ' + name)
  }
  for (const name of ['buildPaletteTable', 'buildPalettePrompt']) {
    check(typeof prompt[name] === 'function', 'prompt.js 导出函数 ' + name)
  }
  check(ports.PORTS_SOURCE === 'src/shared/label-color/src/ports.ts',
    '插口产物带模块标识 PORTS_SOURCE（实得 ' + String(ports.PORTS_SOURCE) + '）')

  // ---- 1) 归一化：不带井号的小写六位 ----
  const normalized = [
    ['#8B5CF6', '8b5cf6'],
    ['8b5cf6', '8b5cf6'],
    ['  #8B5CF6  ', '8b5cf6'],
    [' 8B5CF6 ', '8b5cf6'],
    ['#8b5cf6', '8b5cf6'],
    ['#8b5cf6 ', '8b5cf6'],
  ]
  for (const [input, want] of normalized) {
    check(colors.normalizeColor(input) === want,
      `归一化「${input}」→ ${String(colors.normalizeColor(input))}（期望 ${want}）`)
  }

  // 不合法的输入一律 null，不做纠正、不猜
  const invalidInputs = ['8b5cf', '8b5cf6ff', 'gggggg', 'red', '', '   ', '#', 12345, null, undefined, {}]
  for (const input of invalidInputs) {
    const got = colors.normalizeColor(input)
    check(got === null, `不合法输入 ${JSON.stringify(input)} 归一化得 null（实得 ${JSON.stringify(got)}）`)
  }

  // ---- 2) 合法性判断与归一化同一口径 ----
  check(colors.isColor('#8B5CF6') === true, 'isColor 收带井号大写写法（#8B5CF6 为真）')
  check(colors.isColor('8b5cf6') === true, 'isColor 收不带井号小写写法（8b5cf6 为真）')
  check(colors.isColor('') === false, "isColor('') 为假（空串表示还没配颜色，不是合法颜色）")
  check(colors.isColor(null) === false && colors.isColor(undefined) === false, 'isColor(null / undefined) 为假')
  check(colors.isColor('8b5cf') === false && colors.isColor('zzzzzz') === false, '位数不对或含非十六进制字符为假')

  // ---- 3) 空值语义（总工裁决，三条必须写死的断言 + 相邻情形）----
  check(colors.colorsDiffer('', '') === false, "colorsDiffer('', '') 为假（两边都没配色，不算改过）")
  check(colors.colorsDiffer('', '8b5cf6') === true, "colorsDiffer('', '8b5cf6') 为真（从没配色到有颜色，算改过）")
  check(colors.colorsDiffer('8B5CF6', '8b5cf6') === false, "colorsDiffer('8B5CF6', '8b5cf6') 为假（只差大小写，不算改过）")
  check(colors.colorsDiffer('8b5cf6', '') === true, "colorsDiffer('8b5cf6', '') 为真（把颜色清掉，算改过）")
  check(colors.colorsDiffer('#8b5cf6', '8b5cf6') === false, '只差一个井号不算改过')
  check(colors.colorsDiffer(null, '') === false && colors.colorsDiffer(null, undefined) === false, '空值与空串互相比较都不算改过')
  check(colors.colorsDiffer('zzzzzz', 'zzzzzz') === false, '两边是同一个非法值不算改过（合法性与相等比较分开判）')
  check(colors.colorsDiffer('zzzzzz', 'yyyyyy') === true, '两个不同的非法值算改过（照常发给后端，由后端按解析档报错）')
  check(colors.colorsDiffer('', 'zzzzzz') === true, "非法值换掉空串算改过（colorsDiffer('', 'zzzzzz') 为真）")

  // ---- 4) 只挑出真正变了的行 ----
  const baseline = [
    { name: 'bug', color: 'd73a4a' },
    { name: 'needs-triage', color: '' },
    { name: 'wayfinder:grilling', color: '9d7cd8' },
    { name: 'wontfix', color: 'ffffff' },
  ]
  {
    const draft = {
      bug: '#D73A4A',            // 只差大小写与井号：不算改过
      'needs-triage': '',        // 本来就没配色、现在还是空：不算改过（反例的正面样本）
      'wayfinder:grilling': 'f97316', // 真的换了颜色：要发
      'wayfinder:map': '8b5cf6', // 清单里没有这个标签：也算一项改动，交给后端裁决
    }
    const changed = colors.pickChangedRows(baseline, draft)
    const names = changed.map((c) => c.name)
    check(JSON.stringify(names) === JSON.stringify(['wayfinder:grilling', 'wayfinder:map']),
      '只挑出真正变了的行（实得 [' + names.join(', ') + ']）')
    check(JSON.stringify(changed) === JSON.stringify([
      { name: 'wayfinder:grilling', color: 'f97316' },
      { name: 'wayfinder:map', color: '8b5cf6' },
    ]), '送出去的每一项只有标签名与不带井号的小写六位颜色（实得 ' + JSON.stringify(changed) + '）')
  }
  {
    // 清单里没被用户碰过的名字（草稿表里没有这个键）不算改动：原型的草稿表只装被改过的行
    const changed = colors.pickChangedRows(baseline, { bug: 'd73a4a' })
    check(changed.length === 0, '没被碰过的行不算改动（实得 ' + JSON.stringify(changed) + '）')
  }
  {
    // 两个不同的非法值也照常发出去，值本身先做归一化，合法性不在这一步拦
    const changed = colors.pickChangedRows([{ name: 'bug', color: 'zzzzzz' }], { bug: '#YYYYYY' })
    check(JSON.stringify(changed) === JSON.stringify([{ name: 'bug', color: 'yyyyyy' }]),
      '不同的非法值照常发出去且值先归一化（实得 ' + JSON.stringify(changed) + '）')
  }
  {
    // 清单是空的一份（后端一个标签也没有）时，草稿里的每一项都算改动
    const changed = colors.pickChangedRows([], { bug: 'd73a4a', wontfix: '' })
    check(JSON.stringify(changed) === JSON.stringify([{ name: 'bug', color: 'd73a4a' }]),
      '空清单时草稿里非空的那项算改动（实得 ' + JSON.stringify(changed) + '）')
  }

  // ---- 5) 调色盘表格与整段提示词 ----
  const columnNames = { name: '标签', color: '颜色' }
  {
    const table = prompt.buildPaletteTable(
      [{ name: 'wayfinder:map', color: '8B5CF6' }, { name: 'needs-triage', color: '' }],
      columnNames,
    )
    const lines = table.split('\n')
    check(lines[0] === '| 标签 | 颜色 |', '表格第一行是两个表头（由词条给）：' + lines[0])
    check(lines[1] === '| --- | --- |', '表格第二行是分隔行：' + lines[1])
    check(lines[2] === '| wayfinder:map | 8b5cf6 |', '色值写成不带井号的小写六位：' + lines[2])
    check(lines[3] === '| needs-triage |  |', '还没配颜色的标签留一个空单元格：' + lines[3])
    check(lines.length === 4, '两行数据就出两行（实得 ' + lines.length + ' 行）')
  }
  {
    const table = prompt.buildPaletteTable([], columnNames)
    check(table.split('\n').length === 2, '空清单出来的是只有表头与分隔行的空表')
  }
  {
    const full = prompt.buildPalettePrompt({
      rows: [{ name: 'bug', color: 'd73a4a' }],
      texts: { opening: '下面是当前配色。', columnNames, closing: '想改就改右边那一列。' },
    })
    check(full.startsWith('下面是当前配色。\n\n| 标签 | 颜色 |'), '整段提示词以开头一句 + 空行 + 表格起头')
    check(full.endsWith('| bug | d73a4a |\n\n想改就改右边那一列。'), '整段提示词以表格 + 空行 + 结尾一句收尾')
  }
  {
    const withoutClosing = prompt.buildPalettePrompt({
      rows: [{ name: 'bug', color: 'd73a4a' }],
      texts: { opening: '开头。', columnNames, closing: '   ' },
    })
    check(!withoutClosing.endsWith('\n') && !withoutClosing.includes('\n\n\n'), '结尾那句是空白时不留下多余空行')
  }

  // ---- 8) 阶段四：原生 Sidecar 标签配色抽屉与看板快照色板消费同一套共享核心 ----
  // 旧 DSH src/client/views/labels/*.js 已随 Phase 1/4 退役，对应职责由：
  //   · src/web/features/board/LabelColorsDrawer.tsx（调用 pickChangedRows / isColor / normalizeColor / colorsDiffer）
  //   · src/web/features/board/board-snapshot.ts（projectBoardItems 归一并合并快照与 bucketColors 调色板）
  //   · src/host/workspaceLabelColors.ts（后端列表与修改入口）
  {
    const { projectBoardItems } = await import(pathToFileURL(path.join(ROOT, 'src/web/features/board/board-snapshot.ts')).href)
    const drawerSrc = fs.readFileSync(path.join(ROOT, 'src/web/features/board/LabelColorsDrawer.tsx'), 'utf8')
    const rowSrc = fs.readFileSync(path.join(ROOT, 'src/web/features/board/LabelColorRow.tsx'), 'utf8')
    const labelUiSrc = drawerSrc + '\n' + rowSrc
    check(
      labelUiSrc.includes('colorsDiffer') &&
        labelUiSrc.includes('isColor') &&
        labelUiSrc.includes('normalizeColor') &&
        labelUiSrc.includes('pickChangedRows'),
      'LabelColorsDrawer / LabelColorRow 直接消费 shared/label-color 四项核心函数（colorsDiffer / isColor / normalizeColor / pickChangedRows）',
    )
    check(
      drawerSrc.includes('/api/v1/workspace.labelColors.list') &&
        drawerSrc.includes('/api/v1/workspace.labelColors.save') &&
        drawerSrc.includes('hasInvalidDraft'),
      'LabelColorsDrawer.tsx 走原生 API 读写并在草稿含非法颜色时禁止提交保存',
    )

    const proj = projectBoardItems({
      rev: 1,
      etag: 'e1',
      snapshot: {
        labels: [{ name: 'bug', color: '#D73A4A' }],
        issues: [
          {
            key: '9',
            title: 'Issue 9',
            state: 'OPEN',
            labels: [{ name: 'bug', color: '' }, { name: 'wayfinder:map', color: '' }],
          },
        ],
        maps: [],
      },
      checks: null,
      notifications: [],
      labelColors: [
        { name: 'wayfinder:map', color: '  #8B5CF6  ', description: '' },
        { name: 'bug', color: '0b7285', description: '' },
      ],
      syncState: 'ready',
      lastSyncedAtMs: 1000,
      lastError: null,
    })
    check(
      proj.colorByLabelLower.bug === '0b7285' && proj.colorByLabelLower['wayfinder:map'] === '8b5cf6',
      'projectBoardItems 将快照标签与 labelColors 均归一为不带井号小写六位（bucket 覆盖同名旧色）',
    )
    check(
      proj.items.length === 1 &&
        proj.items[0].labels[0].color === '0b7285' &&
        proj.items[0].labels[1].color === '8b5cf6',
      '工单无内联颜色时自动继承归一后的调色板颜色（实得 ' +
        JSON.stringify(proj.items[0]?.labels.map((l) => [l.name, l.color])) + '）',
    )
  }

  // ---- 9 & 11) #631 / 词条唯一性：引导句不许替后端猜原因，只读原生前端生成物 locale-data.ts ----
  {
    const { ensureLocaleData, WEB_LOCALE_DATA_REL } = require('./lib/locale-data.ts')
    ensureLocaleData(ROOT)
    const webLocMod = await import(pathToFileURL(path.join(ROOT, WEB_LOCALE_DATA_REL)).href)
    const L = webLocMod.L_LABELS
    const webZh = webLocMod.LOCALE_COPY?.zh || {}
    const webEn = webLocMod.LOCALE_COPY?.en || {}

    const key = 'lc.err.conflict'
    const WAIT_ZH = /稍等片刻再(重)?试|稍后再(重)?试|等一会儿再(重)?试|过一会儿再(重)?试/
    const WAIT_EN = /(try|trying) again (in a moment|later|shortly)|wait a moment|try (it )?later/i
    check(!WAIT_ZH.test(L.zh[key]), '没选定后端时界面引导里不出现「稍等片刻再重试」这类无效指引（实得：' + L.zh[key] + '）')
    check(!WAIT_EN.test(L.en[key]), '英文那一句同样不出现无效指引（实得：' + L.en[key] + '）')
    check(!/另一处改动|撞上/.test(L.zh[key]) && !/collided with another change/i.test(L.en[key]),
      '界面引导不替后端断言成因（后端说「这个工作区使用哪个后端尚未确定」，界面不许说成「和另一处改动撞上了」）')
    check(L.zh['lc.backendSaid'].indexOf('后端返回的说明') >= 0 && /Message from the backend/i.test(L.en['lc.backendSaid']),
      '框里的那段后端说明中英两份都点名了它自己（中文「后端返回的说明」，英文 Message from the backend）')
    const BOX_EN = /(message from the backend|message the backend returned)/i
    check(L.zh[key].indexOf('后端返回的说明') >= 0 && BOX_EN.test(L.en[key]),
      '界面引导把「怎么做」交给框里的后端返回的说明（中英两份都点名了那个框；实得英文：' + L.en[key] + '）')
    check(/面板头部/.test(L.zh['lc.errWherePick'] || '') && /切换后端/.test(L.zh['lc.errWherePick'] || ''),
      '「去哪儿选定后端」写明了是面板头部那颗「切换后端」按钮（实得：' + (L.zh['lc.errWherePick'] || '') + '）')
    check(/panel header/i.test(L.en['lc.errWherePick'] || '') && /switch backend/i.test(L.en['lc.errWherePick'] || ''),
      '英文那一句同样写明位置（实得：' + (L.en['lc.errWherePick'] || '') + '）')
    check(!!L.zh['lc.actGoPick'] && !!L.en['lc.actGoPick'], '可点入口中英两份文字都在')
    check(!/这一步没能写成/.test(L.zh['lc.err.env']) && /后端返回的说明/.test(L.zh['lc.err.env']),
      'env 档不再说「这一步没能写成」（读清单那一步并没有在写），改把「卡在哪一步、为什么」交给后端返回的说明')
    check(!/如果是/.test(L.zh['lc.err.notFound']) && /后端返回的说明/.test(L.zh['lc.err.notFound']),
      '#633：not-found 档不再替后端列举成因，把「怎么做」交给「后端返回的说明」')
    check(!/如果是/.test(L.zh['lc.err.parse']) && /后端返回的说明/.test(L.zh['lc.err.parse']),
      '#633：parse 档同样不再替后端列举成因，把「怎么改」交给「后端返回的说明」')

    check(!!L.zh['lc.closeUnsaved'] && !!L.en['lc.closeUnsaved'], '三条关闭路径共用的提示词条在（lc.closeUnsaved）')
    check(!('lc.exitUnsaved' in L.zh) && !('lc.exitUnsaved' in L.en),
      '提示只有一套说法：只点名「退出」的旧词条 lc.exitUnsaved 已随统一去掉（中英都没有）')
    check(webZh['lc.closeUnsaved'] === L.zh['lc.closeUnsaved'] && webEn['lc.closeUnsaved'] === L.en['lc.closeUnsaved'],
      'src/web/generated/locale-data.ts 与真源 lc.closeUnsaved 一致')
    check(!('lc.exitUnsaved' in webZh) && !('lc.exitUnsaved' in webEn),
      'src/web/generated/locale-data.ts 同样不含已退役旧词条 lc.exitUnsaved')
  }

  console.log(failed ? `\n存在失败（共 ${total} 项）` : `\n全部通过 — 配色核心纯函数门禁生效（${total} 项）`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error('门禁执行异常：' + ((e && e.stack) || e))
  process.exit(1)
})
