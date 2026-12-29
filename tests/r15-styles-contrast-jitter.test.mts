/**
 * tests/r15-styles-contrast-jitter.test.mts
 *
 * Wave 4 R15 样式设计系统、WCAG AA 对比度与窄侧栏零抖动静态门禁测试：
 *   1. 除 tokens.css 外，src/web/styles/**、src/web/inline/**\/*.css 与 theme-probe.ts 零裸色值；
 *   2. 全量样式文件 `!important` 基线为 0，且所有 `var(--ms-*)` 均在 tokens.css 有定义；
 *   3. 已清理的零引用死规则不再回流，`.ms-comment-form-actions` 保持单一真源定义；
 *   4. 检查页错误原文折叠 `<summary>`（CheckStepCard）具备 `cursor: pointer` 与 `:focus-visible` 焦点环；
 *   5. 亮/暗双模关键语义前背景配色达到 WCAG AA 对比度（正文 ≥4.5:1，语义边框/强调点/焦点环 ≥3.0:1）；
 *   6. 固定壳层栏高单一真源、`@container ms-shell` 无 `@media` 覆写与窄屏防溢出契约；
 *   7. theme-probe.ts 对 #hex、rgb()/rgba()、百分比 rgb() 与 color(display-p3 ...) 的亮度判定正确。
 */

import * as assert from 'node:assert/strict'
import * as fsp from 'node:fs/promises'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  classifyThemeFromBackground,
  parseCssColorToRgb,
} from '../src/web/shell/theme-probe.js'
import {
  compositeOver,
  contrastRatioOfRgb,
  parseColor,
  type RgbaColor,
} from './lib/contrast.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const STYLES_DIR = path.join(REPO_ROOT, 'src', 'web', 'styles')

const INLINE_CSS_PATHS = [
  path.join(REPO_ROOT, 'src', 'web', 'inline', 'status-bar', 'status-bar.css'),
  path.join(REPO_ROOT, 'src', 'web', 'inline', 'suggest-bubble', 'suggest-bubble.css'),
]

/** 去掉 CSS 块注释，避免注释中的说明性示例被误报。 */
function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** 去掉 TS 块注释与行注释，用于静态色值检查。 */
function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

/** 提取 tokens.css 中指定选择器顶层块内的 `--ms-*` 键值映射。 */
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

/** 递归剥离 `var(--host-var, fallback)`，取得兜底色值字面量。 */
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
  assert.ok(parsed, `无法解析语义令牌 ${key} 的兜底色值：${raw} -> ${literal}`)
  return parsed
}

describe('R15 样式设计系统、对比度与窄侧栏零抖动门禁', () => {
  it('1. 裸色值与 !important 基线审计（CSS + theme-probe.ts）', async () => {
    const styleFiles = (await fsp.readdir(STYLES_DIR))
      .filter((name) => name.endsWith('.css'))
      .sort()

    const bareColorRe = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/i
    let importantCount = 0

    for (const fileName of styleFiles) {
      const raw = await fsp.readFile(path.join(STYLES_DIR, fileName), 'utf8')
      const css = stripCssComments(raw)
      const hits = css.match(/!important/g)
      if (hits) importantCount += hits.length

      if (fileName !== 'tokens.css') {
        const match = css.match(bareColorRe)
        assert.equal(match, null, `${fileName} 不得包含裸色值：${match?.[0] ?? ''}`)
      }
    }

    for (const absPath of INLINE_CSS_PATHS) {
      const rel = path.relative(REPO_ROOT, absPath)
      const css = stripCssComments(await fsp.readFile(absPath, 'utf8'))
      const hits = css.match(/!important/g)
      if (hits) importantCount += hits.length

      const match = css.match(bareColorRe)
      assert.equal(match, null, `${rel} 不得包含裸色值：${match?.[0] ?? ''}`)
    }

    assert.equal(importantCount, 0, '全量样式文件 !important 基线必须为 0')

    const probeSrc = stripTsComments(
      await fsp.readFile(path.join(REPO_ROOT, 'src', 'web', 'shell', 'theme-probe.ts'), 'utf8'),
    )
    const probeBareColor = probeSrc.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d+/i)
    assert.equal(probeBareColor, null, `theme-probe.ts 不得包含裸色值：${probeBareColor?.[0] ?? ''}`)
  })

  it('2. 变量定义闭合、死规则清理与单一定义约束', async () => {
    const tokensCss = await fsp.readFile(path.join(STYLES_DIR, 'tokens.css'), 'utf8')
    const baseCss = await fsp.readFile(path.join(STYLES_DIR, 'base.css'), 'utf8')
    const boardCss = await fsp.readFile(path.join(STYLES_DIR, 'board.css'), 'utf8')

    const defined = new Set<string>()
    for (const m of tokensCss.matchAll(/(--ms-[a-z0-9-]+)\s*:/g)) {
      defined.add(m[1])
    }

    const styleFiles = (await fsp.readdir(STYLES_DIR))
      .filter((name) => name.endsWith('.css'))
      .sort()
    for (const fileName of styleFiles) {
      const css = stripCssComments(await fsp.readFile(path.join(STYLES_DIR, fileName), 'utf8'))
      for (const m of css.matchAll(/var\((--ms-[a-z0-9-]+)/g)) {
        assert.ok(defined.has(m[1]), `${fileName} 引用了未定义令牌：${m[1]}`)
      }
    }

    // 确认已清理的零引用死选择器不会回流
    assert.equal(tokensCss.includes('.ms-pixel-font'), false, 'tokens.css 不应保留零引用的 .ms-pixel-font')
    assert.equal(baseCss.includes('.ms-transition-card'), false, 'base.css 不应保留零引用的 .ms-transition-card')

    // .ms-comment-form-actions 收口在 base.css 单一真源定义
    assert.match(baseCss, /\.ms-comment-form-actions\s*\{/, 'base.css 应定义 .ms-comment-form-actions')
    assert.equal(
      /\.ms-comment-form-actions\s*\{/.test(boardCss),
      false,
      'board.css 不应重复覆盖 .ms-comment-form-actions',
    )

    // 保留 BoardList.tsx 行内边框变量契约
    assert.ok(defined.has('--ms-map-purple'), 'tokens.css 必须保留 --ms-map-purple')
    assert.ok(defined.has('--ms-spec-blue'), 'tokens.css 必须保留 --ms-spec-blue')
    assert.ok(defined.has('--ms-card-border'), 'tokens.css 必须保留 --ms-card-border')
  })

  it('3. CheckStepCard 错误原文 summary 光标与焦点环规则', async () => {
    const baseCss = await fsp.readFile(path.join(STYLES_DIR, 'base.css'), 'utf8')
    const checksCss = await fsp.readFile(path.join(STYLES_DIR, 'checks-settings.css'), 'utf8')

    assert.match(
      baseCss,
      /:is\([^)]*\bsummary\b[^)]*\):focus-visible\s*\{[^}]*outline:\s*2px\s+solid\s+var\(--ms-ring\)/,
      'base.css 全站焦点环应覆盖 summary 且引用 --ms-ring',
    )
    assert.match(
      checksCss,
      /\.ms-check-step\s+details\s*>\s*summary[\s\S]*?\{[^}]*cursor:\s*pointer/,
      'checks-settings.css 应为 .ms-check-step details > summary 声明 cursor: pointer',
    )
    assert.match(
      checksCss,
      /\.ms-check-step\s+details\s*>\s*summary:focus-visible[\s\S]*?\{[^}]*outline:\s*2px\s+solid\s+var\(--ms-ring\)/,
      'checks-settings.css 应为 .ms-check-step details > summary:focus-visible 声明焦点环',
    )
    assert.match(
      checksCss,
      /\.ms-checks-passed-group\s*>\s*summary/,
      'checks-settings.css 应覆盖 CheckStepCard 使用的 .ms-checks-passed-group > summary',
    )
  })

  it('4. 亮/暗双模关键语义令牌 WCAG AA 对比度计算断言', async () => {
    const tokensCss = await fsp.readFile(path.join(STYLES_DIR, 'tokens.css'), 'utf8')
    const themes: ReadonlyArray<{ name: string; tokens: Record<string, string> }> = [
      { name: 'light', tokens: parseTokenBlock(tokensCss, ':root[data-theme="light"]') },
      { name: 'dark', tokens: parseTokenBlock(tokensCss, ':root[data-theme="dark"]') },
    ]

    const semanticFamilies = ['map', 'spec', 'success', 'warning', 'danger', 'info', 'blocked'] as const

    for (const { name, tokens } of themes) {
      const bgPage = resolveTokenColor(tokens, '--ms-bg').rgb

      const assertContrast = (
        fgKey: string,
        bgKey: string,
        minRatio: number,
        underKey?: string,
      ): void => {
        const fg = resolveTokenColor(tokens, fgKey)
        const bg = resolveTokenColor(tokens, bgKey)
        const base = underKey ? resolveTokenColor(tokens, underKey).rgb : bgPage
        const effBg = compositeOver(bg, base)
        const effFg = compositeOver(fg, effBg)
        const ratio = contrastRatioOfRgb(effFg, effBg)
        assert.ok(
          ratio >= minRatio,
          `[${name}] ${fgKey} on ${bgKey}${underKey ? `/${underKey}` : ''} 对比度 ${ratio.toFixed(2)}:1 低于 ${minRatio}:1`,
        )
      }

      // 正文与中性文本阶梯 >= 4.5:1
      assertContrast('--ms-fg', '--ms-bg', 4.5)
      assertContrast('--ms-fg', '--ms-card', 4.5)
      assertContrast('--ms-fg', '--ms-muted', 4.5)
      assertContrast('--ms-fg', '--ms-secondary', 4.5)
      assertContrast('--ms-card-fg', '--ms-card', 4.5)
      assertContrast('--ms-secondary-fg', '--ms-bg', 4.5)
      assertContrast('--ms-secondary-fg', '--ms-card', 4.5)
      assertContrast('--ms-secondary-fg', '--ms-muted', 4.5)
      assertContrast('--ms-muted-fg', '--ms-bg', 4.5)
      assertContrast('--ms-muted-fg', '--ms-card', 4.5)
      assertContrast('--ms-muted-fg', '--ms-muted', 4.5)
      assertContrast('--ms-muted-fg', '--ms-secondary', 4.5)
      assertContrast('--ms-placeholder', '--ms-bg', 4.5)
      assertContrast('--ms-placeholder', '--ms-card', 4.5)
      assertContrast('--ms-placeholder', '--ms-secondary', 4.5)
      assertContrast('--ms-code-fg', '--ms-muted', 4.5)
      assertContrast('--ms-accent-fg', '--ms-accent', 4.5)
      assertContrast('--ms-primary-fg', '--ms-primary', 4.5)
      assertContrast('--ms-primary-fg', '--ms-primary-hover', 4.5)
      assertContrast('--ms-error', '--ms-bg', 4.5)
      assertContrast('--ms-error', '--ms-card', 4.5)
      assertContrast('--ms-danger', '--ms-bg', 4.5)
      assertContrast('--ms-danger', '--ms-card', 4.5)

      // 焦点环非文本对比度 >= 3.0:1
      assertContrast('--ms-ring', '--ms-bg', 3.0)
      assertContrast('--ms-ring', '--ms-card', 3.0)

      // 七组语义四元色阶：文字 >= 4.5:1，边框与强调色 >= 3.0:1
      for (const family of semanticFamilies) {
        assertContrast(`--ms-${family}-fg`, `--ms-${family}-bg`, 4.5, '--ms-bg')
        assertContrast(`--ms-${family}-fg`, `--ms-${family}-bg`, 4.5, '--ms-card')
        assertContrast(`--ms-${family}-fg`, '--ms-bg', 4.5)
        assertContrast(`--ms-${family}-fg`, '--ms-card', 4.5)
        assertContrast(`--ms-${family}-border`, '--ms-bg', 3.0)
        assertContrast(`--ms-${family}-border`, '--ms-card', 3.0)
        assertContrast(`--ms-${family}-accent`, '--ms-bg', 3.0)
        assertContrast(`--ms-${family}-accent`, '--ms-card', 3.0)
      }
    }
  })

  it('5. 窄侧栏（280px–720px）防溢出与固定栏高零抖动契约', async () => {
    const tokensCss = await fsp.readFile(path.join(STYLES_DIR, 'tokens.css'), 'utf8')
    const narrowCss = await fsp.readFile(path.join(STYLES_DIR, 'narrow-pane.css'), 'utf8')
    const checksCss = await fsp.readFile(path.join(STYLES_DIR, 'checks-settings.css'), 'utf8')
    const mapCss = await fsp.readFile(path.join(STYLES_DIR, 'map-v2.css'), 'utf8')
    const skillsCss = await fsp.readFile(path.join(STYLES_DIR, 'skills.css'), 'utf8')

    // 固定栏高单一真源且窄屏查询不覆写
    for (const hVar of ['--ms-topbar-h', '--ms-tabbar-h', '--ms-panebar-h']) {
      assert.ok(tokensCss.includes(`${hVar}:`), `tokens.css 缺少固定栏高变量 ${hVar}`)
      assert.equal(narrowCss.includes(hVar), false, `narrow-pane.css 不应覆写固定栏高 ${hVar}`)
    }
    assert.equal(narrowCss.includes('@media'), false, 'narrow-pane.css 严禁使用 @media')
    assert.ok(narrowCss.includes('@container ms-shell (max-width: 460px)'))
    assert.ok(narrowCss.includes('@container ms-shell (max-width: 359px)'))

    // 关键页签容器声明防横向溢出
    for (const [label, css] of [
      ['checks-settings.css', checksCss],
      ['map-v2.css', mapCss],
      ['skills.css', skillsCss],
    ] as const) {
      assert.match(css, /min-width:\s*0;/, `${label} 缺少 min-width: 0`)
      assert.match(css, /max-width:\s*100%;/, `${label} 缺少 max-width: 100%`)
      assert.match(css, /overflow-x:\s*clip;/, `${label} 缺少 overflow-x: clip`)
    }
  })

  it('6. theme-probe.ts 解析百分比 rgb() 与 color(display-p3 ...) 不误判主题', () => {
    assert.deepEqual(parseCssColorToRgb('rgb(100%, 100%, 100%)'), { r: 255, g: 255, b: 255 })
    assert.equal(classifyThemeFromBackground('rgb(100%, 100%, 100%)'), 'light')
    assert.equal(classifyThemeFromBackground('rgb(8%, 8%, 9%)'), 'dark')

    const p3Dark = parseCssColorToRgb('color(display-p3 0.08 0.08 0.09)')
    assert.ok(p3Dark, '应成功解析 color(display-p3 ...)')
    assert.ok(p3Dark.r < 30 && p3Dark.g < 30 && p3Dark.b < 30, `不应误读 p3 为红色通道：${JSON.stringify(p3Dark)}`)
    assert.equal(classifyThemeFromBackground('color(display-p3 0.08 0.08 0.09)'), 'dark')
    assert.equal(classifyThemeFromBackground('color(srgb 0.96 0.96 0.97)'), 'light')
  })
})
