/**
 * tests/s11-styles-visual-primitives.test.mts
 *
 * 第二期 Wave C S11 视觉原语样式体系验收测试：
 *   1. 校验 Wave A–C 全部新增语义类名均已在 src/web/styles/*.css 中完整定义；
 *   2. 校验除 tokens.css 外零裸色值、全目录零 !important、全部 var(--ms-*) 均已定义，
 *      且 BoardList.tsx 依赖的 --ms-map-purple / --ms-spec-blue / --ms-card-border 保持不变；
 *   3. 校验代码块无缝衔接、摘要条等宽数字与换行、进度条固定高度与 prefers-reduced-motion、
 *      目录活跃态焦点环与 280px–720px 窄侧栏容器查询防溢出契约；
 *   4. 复用 tests/lib/contrast.ts 校验 .ms-search-mark、目录活跃态、日志健康胶囊/芯片
 *      及阶段/健康语义条在亮/暗双模下的 WCAG AA 对比度。
 */

import * as assert from 'node:assert/strict'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  compositeOver,
  contrastRatioOfRgb,
  parseColor,
  type RgbaColor,
} from './lib/contrast.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STYLES_DIR = path.join(REPO_ROOT, 'src', 'web', 'styles')

const REQUIRED_CLASS_NAMES = [
  // Wave A S03：代码块语言徽章头
  'ms-md-code-wrap',
  'ms-md-code-head',
  'ms-md-code-lang',
  // Wave B S05：任务板快捷键提示与筛选摘要条
  'ms-board-shortcut-hint',
  'ms-kbd-hint',
  'ms-board-summary-bar',
  // Wave B S06：探索地图 V2 三段语义进度条
  'ms-stage-bar',
  'ms-stage-seg--done',
  'ms-stage-seg--blocked',
  'ms-stage-seg--open',
  // Wave B S07：技能搜索高亮与目录活跃态
  'ms-search-mark',
  'ms-skills-toc-active',
  // Wave C S09：检查页结果比例健康条
  'ms-checks-health-bar',
  'ms-checks-health-seg--pass',
  'ms-checks-health-seg--warn',
  'ms-checks-health-seg--fail',
  // Wave C S10：设置页日志健康条与模板占位符芯片
  'ms-log-health-strip',
  'ms-log-health-pill',
  'ms-log-health-chip',
  'ms-tpl-placeholder-chips',
] as const

/** 去掉 CSS 块注释，避免注释里的示例误触发断言。 */
function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** 读取 src/web/styles 目录下全部 CSS 文件内容（按文件名确定性排序）。 */
async function loadAllStyleFiles(): Promise<Array<{ name: string; raw: string; css: string }>> {
  const names = (await fsp.readdir(STYLES_DIR))
    .filter((name) => name.endsWith('.css'))
    .sort()
  const out: Array<{ name: string; raw: string; css: string }> = []
  for (const name of names) {
    const raw = await fsp.readFile(path.join(STYLES_DIR, name), 'utf8')
    out.push({ name, raw, css: stripCssComments(raw) })
  }
  return out
}

/** 提取 tokens.css 指定选择器块内的 --ms-* 令牌键值映射。 */
function parseTokenBlock(tokensCss: string, selectorMarker: string): Record<string, string> {
  const markerIdx = tokensCss.indexOf(selectorMarker)
  assert.ok(markerIdx >= 0, `tokens.css 缺少选择器块：${selectorMarker}`)
  const start = tokensCss.indexOf('{', markerIdx)
  assert.ok(start >= 0, `tokens.css 选择器块缺少左花括号：${selectorMarker}`)

  let depth = 0
  let end = -1
  for (let i = start; i < tokensCss.length; i += 1) {
    if (tokensCss[i] === '{') depth += 1
    else if (tokensCss[i] === '}') {
      depth -= 1
      if (depth === 0) {
        end = i
        break
      }
    }
  }
  assert.ok(end > start, `tokens.css 选择器块未正确闭合：${selectorMarker}`)

  const body = stripCssComments(tokensCss.slice(start + 1, end))
  const out: Record<string, string> = {}
  for (const m of body.matchAll(/(--ms-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    out[m[1]] = m[2].trim()
  }
  return out
}

/** 递归剥离 var(--host-var, fallback)，提取最终兜底色值字面量。 */
function extractFallbackLiteral(raw: string): string {
  let cur = raw.trim()
  while (cur.startsWith('var(') && cur.endsWith(')')) {
    const inner = cur.slice(4, -1)
    const comma = inner.indexOf(',')
    if (comma < 0) return ''
    cur = inner.slice(comma + 1).trim()
  }
  return cur
}

function resolveTokenColor(tokens: Record<string, string>, key: string): RgbaColor {
  const raw = tokens[key]
  assert.ok(raw, `缺少语义令牌：${key}`)
  const literal = extractFallbackLiteral(raw)
  const parsed = parseColor(literal)
  assert.ok(parsed, `无法解析令牌 ${key} 的兜底色值：${raw} -> ${literal}`)
  return parsed
}

/** 断言某个 CSS 声明块（按选择器正则提取）至少包含指定文本模式。 */
function extractRuleBody(css: string, selectorPattern: RegExp, label: string): string {
  const match = selectorPattern.exec(css)
  assert.ok(match, `未找到样式规则：${label}`)
  const openIdx = css.indexOf('{', match.index)
  assert.ok(openIdx >= 0, `规则缺少左花括号：${label}`)
  const closeIdx = css.indexOf('}', openIdx)
  assert.ok(closeIdx > openIdx, `规则未闭合：${label}`)
  return css.slice(openIdx + 1, closeIdx)
}

describe('S11 Wave A–C 视觉原语样式体系门禁', () => {
  it('1. 全部新增语义类名均已在 src/web/styles/*.css 中定义', async () => {
    const files = await loadAllStyleFiles()
    const merged = files.map((f) => f.css).join('\n')

    for (const className of REQUIRED_CLASS_NAMES) {
      const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const selectorRe = new RegExp(`\\.${escaped}(?![A-Za-z0-9_-])`)
      assert.match(merged, selectorRe, `src/web/styles/*.css 缺少语义类定义：.${className}`)
    }
  })

  it('2. 零裸色值、零 !important、令牌引用完整闭合且保留 BoardList 变量契约', async () => {
    const files = await loadAllStyleFiles()
    const tokensFile = files.find((f) => f.name === 'tokens.css')
    assert.ok(tokensFile, '缺少 src/web/styles/tokens.css')

    const definedTokens = new Set<string>()
    for (const m of tokensFile.css.matchAll(/(--ms-[a-z0-9-]+)\s*:/g)) {
      definedTokens.add(m[1])
    }

    const bareColorRe = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/i
    for (const file of files) {
      assert.equal(
        /!important/.test(file.css),
        false,
        `${file.name} 严禁使用 !important`,
      )
      if (file.name !== 'tokens.css') {
        const bareHit = file.css.match(bareColorRe)
        assert.equal(bareHit, null, `${file.name} 不得包含裸色值：${bareHit?.[0] ?? ''}`)
      }
      for (const ref of file.css.matchAll(/var\((--ms-[a-z0-9-]+)/g)) {
        assert.ok(
          definedTokens.has(ref[1]),
          `${file.name} 引用了 tokens.css 未定义的语义令牌：${ref[1]}`,
        )
      }
    }

    // 保留 BoardList.tsx 依赖的边框语义变量契约
    assert.ok(definedTokens.has('--ms-map-purple'), 'tokens.css 必须保留 --ms-map-purple')
    assert.ok(definedTokens.has('--ms-spec-blue'), 'tokens.css 必须保留 --ms-spec-blue')
    assert.ok(definedTokens.has('--ms-card-border'), 'tokens.css 必须保留 --ms-card-border')
  })

  it('3. 布局契约：无缝代码块、等宽摘要条、固定高进度条、降动画与窄侧栏防溢出', async () => {
    const files = await loadAllStyleFiles()
    const byName = new Map(files.map((f) => [f.name, f.css]))
    const baseCss = byName.get('base.css') ?? ''
    const boardCss = byName.get('board.css') ?? ''
    const mapCss = byName.get('map-v2.css') ?? ''
    const skillsCss = byName.get('skills.css') ?? ''
    const checksSettingsCss = byName.get('checks-settings.css') ?? ''
    const narrowCss = byName.get('narrow-pane.css') ?? ''

    // S03 代码块包装器与 .ms-md-pre 无缝衔接
    const codeWrapPre = extractRuleBody(baseCss, /\.ms-md-code-wrap\s*>\s*\.ms-md-pre\s*\{/, '.ms-md-code-wrap > .ms-md-pre')
    assert.match(codeWrapPre, /border:\s*none;/, '代码块内 .ms-md-pre 应移除重复边框')
    assert.match(codeWrapPre, /border-radius:\s*0;/, '代码块内 .ms-md-pre 应移除顶部圆角以无缝衔接')

    // S05 筛选摘要条与快捷键提示支持换行与 tabular 数字
    const summaryBar = extractRuleBody(boardCss, /\.ms-board-summary-bar\s*\{/, '.ms-board-summary-bar')
    assert.match(summaryBar, /flex-wrap:\s*wrap;/, '.ms-board-summary-bar 应允许窄屏换行')
    assert.match(boardCss, /font-variant-numeric:\s*tabular-nums;/, 'board.css 应对筛选计数与键帽使用 tabular-nums')

    // S06 与 S09 进度条固定高度防抖动且兼容 prefers-reduced-motion
    const stageBar = extractRuleBody(mapCss, /\.ms-stage-bar\s*\{/, '.ms-stage-bar')
    assert.match(stageBar, /height:\s*\d+px;/, '.ms-stage-bar 应声明固定高度防抖动')
    assert.match(mapCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.ms-stage-seg--done/, 'map-v2.css 应兼容 prefers-reduced-motion')

    const checksBar = extractRuleBody(checksSettingsCss, /\.ms-checks-health-bar\s*\{/, '.ms-checks-health-bar')
    assert.match(checksBar, /height:\s*\d+px;/, '.ms-checks-health-bar 应声明固定高度防抖动')
    assert.match(checksSettingsCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.ms-checks-health-seg--pass/, 'checks-settings.css 应兼容 prefers-reduced-motion')

    // S07 目录活跃态具备左边框高亮与焦点环
    assert.match(skillsCss, /\.ms-skills-toc-active\s*\{[\s\S]*border-left:/, '.ms-skills-toc-active 应提供清晰左边框高亮')
    assert.match(skillsCss, /\.ms-skills-toc-active:focus-visible\s*\{[\s\S]*outline:\s*2px\s+solid\s+var\(--ms-ring\)/, '.ms-skills-toc-active 应提供明确焦点环')

    // 窄侧栏（280px–720px）全量走 @container ms-shell 且不覆写固定壳层高度
    assert.equal(narrowCss.includes('@media'), false, 'narrow-pane.css 严禁使用 @media')
    for (const hVar of ['--ms-topbar-h', '--ms-tabbar-h', '--ms-panebar-h']) {
      assert.equal(narrowCss.includes(hVar), false, `narrow-pane.css 不得覆写固定栏高 ${hVar}`)
    }
    assert.match(narrowCss, /\.ms-board-shortcut-hint\s*\{/, 'narrow-pane.css 应覆盖 .ms-board-shortcut-hint 窄屏布局')
    assert.match(narrowCss, /\.ms-log-health-strip\s*\{/, 'narrow-pane.css 应覆盖 .ms-log-health-strip 窄屏布局')
    assert.match(narrowCss, /\.ms-tpl-placeholder-chips\s*\{/, 'narrow-pane.css 应覆盖 .ms-tpl-placeholder-chips 窄屏布局')
  })

  it('4. 亮/暗双模 WCAG AA 对比度校验（.ms-search-mark、目录活跃态、健康/阶段语义色）', async () => {
    const tokensRaw = await fsp.readFile(path.join(STYLES_DIR, 'tokens.css'), 'utf8')
    const skillsCss = stripCssComments(await fsp.readFile(path.join(STYLES_DIR, 'skills.css'), 'utf8'))
    const mapCss = stripCssComments(await fsp.readFile(path.join(STYLES_DIR, 'map-v2.css'), 'utf8'))
    const checksCss = stripCssComments(await fsp.readFile(path.join(STYLES_DIR, 'checks-settings.css'), 'utf8'))

    // 确认组件规则实际绑定了对应令牌（防止测试只查令牌不查样式接线）
    const markBody = extractRuleBody(skillsCss, /\.ms-search-mark\s*\{/, '.ms-search-mark')
    assert.match(markBody, /background:\s*var\(--ms-mark-bg\)/)
    assert.match(markBody, /color:\s*var\(--ms-mark-fg\)/)
    assert.match(mapCss, /\.ms-stage-seg--done\s*\{[^}]*var\(--ms-success-accent\)/)
    assert.match(mapCss, /\.ms-stage-seg--blocked\s*\{[^}]*var\(--ms-blocked-accent\)/)
    assert.match(mapCss, /\.ms-stage-seg--open\s*\{[^}]*var\(--ms-spec-accent\)/)
    assert.match(checksCss, /\.ms-checks-health-seg--pass\s*\{[^}]*var\(--ms-success-accent\)/)
    assert.match(checksCss, /\.ms-checks-health-seg--warn\s*\{[^}]*var\(--ms-warning-accent\)/)
    assert.match(checksCss, /\.ms-checks-health-seg--fail\s*\{[^}]*var\(--ms-danger-accent\)/)

    const themes: ReadonlyArray<{ name: string; tokens: Record<string, string> }> = [
      { name: 'light', tokens: parseTokenBlock(tokensRaw, ':root[data-theme="light"]') },
      { name: 'dark', tokens: parseTokenBlock(tokensRaw, ':root[data-theme="dark"]') },
    ]

    for (const { name, tokens } of themes) {
      const checkPair = (
        label: string,
        fgKey: string,
        bgKey: string,
        minRatio: number,
        underKey?: string,
      ): void => {
        const fg = resolveTokenColor(tokens, fgKey)
        const bg = resolveTokenColor(tokens, bgKey)
        const base = underKey ? resolveTokenColor(tokens, underKey).rgb : resolveTokenColor(tokens, '--ms-bg').rgb
        const effBg = compositeOver(bg, base)
        const effFg = compositeOver(fg, effBg)
        const ratio = contrastRatioOfRgb(effFg, effBg)
        assert.ok(
          ratio >= minRatio,
          `[${name}] ${label}（${fgKey} on ${bgKey}${underKey ? `/${underKey}` : ''}）对比度 ${ratio.toFixed(2)}:1 低于 ${minRatio}:1`,
        )
      }

      // .ms-search-mark 文本与底色在页面底与卡片底上均达标 >= 4.5:1
      checkPair('.ms-search-mark (page)', '--ms-mark-fg', '--ms-mark-bg', 4.5, '--ms-bg')
      checkPair('.ms-search-mark (card)', '--ms-mark-fg', '--ms-mark-bg', 4.5, '--ms-card')

      // .ms-skills-toc-active 文字 >= 4.5:1，左边框 >= 3.0:1
      checkPair('.ms-skills-toc-active text', '--ms-spec-fg', '--ms-spec-bg', 4.5, '--ms-bg')
      checkPair('.ms-skills-toc-active border', '--ms-spec-accent', '--ms-bg', 3.0)

      // .ms-log-health-pill 与 .ms-log-health-chip 文字 >= 4.5:1
      checkPair('.ms-log-health-pill clean', '--ms-success-fg', '--ms-success-bg', 4.5, '--ms-card')
      checkPair('.ms-log-health-pill warn', '--ms-warning-fg', '--ms-warning-bg', 4.5, '--ms-card')
      checkPair('.ms-log-health-chip', '--ms-secondary-fg', '--ms-bg', 4.5)

      // Wave B S06 阶段进度条 & Wave C S09 检查健康条语义色在 --ms-bg 与 --ms-card 上均达标 >= 3.0:1
      for (const accentKey of [
        '--ms-success-accent',
        '--ms-blocked-accent',
        '--ms-spec-accent',
        '--ms-warning-accent',
        '--ms-danger-accent',
      ]) {
        checkPair(`segment ${accentKey} (bg)`, accentKey, '--ms-bg', 3.0)
        checkPair(`segment ${accentKey} (card)`, accentKey, '--ms-card', 3.0)
      }
    }
  })
})
