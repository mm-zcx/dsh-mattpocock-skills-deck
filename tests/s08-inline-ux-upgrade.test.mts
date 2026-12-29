/**
 * tests/s08-inline-ux-upgrade.test.mts
 *
 * 第二期 Wave B S08 对话内联双组件（suggest-bubble 与 status-bar）体验升级验收测试：
 *   1. 验证优先级进度条 0/5/10/小数与越界/非有限值钳制及语义色阶判定；
 *   2. 验证 suggest-bubble 与 status-bar 的方向键、Home/End 跳转及修饰键/输入法组词态跳过；
 *   3. 验证工作区标识胶囊完整 title 提示与长工作区名单行省略契约；
 *   4. 验证零裸色值、零 !important、固定高度防跳变、亮/暗双模优先级进度条 WCAG AA 对比度；
 *   5. 验证有效行数上限（≤350）、R18 B3 失败文案保持与打包产物同步。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import type * as React from 'react'

import {
  clampPriorityPercent,
  clampPriorityScore,
  resolvePriorityTone,
  resolveSuggestNextIndex,
} from '../src/web/inline/suggest-bubble/suggest-bubble-helpers.js'
import {
  buildWorkspaceBrandTitle,
  handleToolbarKeyDown,
  resolveToolbarNextIndex,
} from '../src/web/inline/status-bar/status-bar-actions.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const INLINE_DIR = path.join(REPO_ROOT, 'src', 'web', 'inline')

function readRepo(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8')
}

function countEffectiveLines(source: string): number {
  return source.split(/\r?\n/).filter((line) => {
    const t = line.trim()
    return t !== '' && !t.startsWith('//') && !t.startsWith('/*') && !t.startsWith('*')
  }).length
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16),
  ]
}

function blendRgba(rgba: [number, number, number, number], bg: [number, number, number]): [number, number, number] {
  const a = rgba[3]
  return [
    rgba[0] * a + bg[0] * (1 - a),
    rgba[1] * a + bg[1] * (1 - a),
    rgba[2] * a + bg[2] * (1 - a),
  ]
}

function parseColor(raw: string, bg: [number, number, number]): [number, number, number] {
  const hexMatch = raw.match(/#([0-9a-fA-F]{3,6})\b/)
  if (hexMatch) return hexToRgb(hexMatch[1])
  const rgbaMatch = raw.match(/rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)/)
  if (rgbaMatch) {
    return blendRgba(
      [Number(rgbaMatch[1]), Number(rgbaMatch[2]), Number(rgbaMatch[3]), Number(rgbaMatch[4])],
      bg,
    )
  }
  throw new Error(`无法解析颜色值：${raw}`)
}

function relativeLuminance(rgb: [number, number, number]): number {
  const linear = rgb.map((ch) => {
    const v = ch / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

function contrastRatio(c1: [number, number, number], c2: [number, number, number]): number {
  const l1 = relativeLuminance(c1)
  const l2 = relativeLuminance(c2)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function extractThemeVars(tokensCss: string, selector: string): Record<string, string> {
  const start = tokensCss.indexOf(selector)
  assert.notEqual(start, -1, `tokens.css 缺少主题块 ${selector}`)
  const braceStart = tokensCss.indexOf('{', start)
  const braceEnd = tokensCss.indexOf('}', braceStart)
  const block = tokensCss.slice(braceStart + 1, braceEnd)
  const vars: Record<string, string> = {}
  for (const m of block.matchAll(/(--ms-[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[m[1]] = m[2].trim()
  }
  return vars
}

test('1. suggest-bubble 优先级进度条：0/5/10、小数、越界钳制与非有限值兜底', () => {
  assert.equal(clampPriorityScore(0), 0)
  assert.equal(clampPriorityScore(5), 5)
  assert.equal(clampPriorityScore(10), 10)
  assert.equal(clampPriorityScore(-3.5), 0)
  assert.equal(clampPriorityScore(14.2), 10)
  assert.equal(clampPriorityScore(Number.NaN), 0)
  assert.equal(clampPriorityScore(Number.NEGATIVE_INFINITY), 0)
  assert.equal(clampPriorityScore(Number.POSITIVE_INFINITY), 10)

  assert.equal(clampPriorityPercent(0), 0)
  assert.equal(clampPriorityPercent(5), 50)
  assert.equal(clampPriorityPercent(10), 100)
  assert.equal(clampPriorityPercent(7.35), 73.5)
  assert.equal(clampPriorityPercent(-2), 0)
  assert.equal(clampPriorityPercent(12), 100)
  assert.equal(clampPriorityPercent(Number.NaN), 0)
  assert.equal(clampPriorityPercent(Number.POSITIVE_INFINITY), 100)

  assert.equal(resolvePriorityTone(10), 'high')
  assert.equal(resolvePriorityTone(8), 'high')
  assert.equal(resolvePriorityTone(7.9), 'mid')
  assert.equal(resolvePriorityTone(5), 'mid')
  assert.equal(resolvePriorityTone(4.9), 'low')
  assert.equal(resolvePriorityTone(-1), 'low')
})

test('2. suggest-bubble 与 status-bar 方向键及 Home/End 导航（含修饰键与组词态跳过）', () => {
  assert.equal(resolveSuggestNextIndex('ArrowRight', 2, 3), 0)
  assert.equal(resolveSuggestNextIndex('ArrowDown', 0, 3), 1)
  assert.equal(resolveSuggestNextIndex('ArrowLeft', 0, 3), 2)
  assert.equal(resolveSuggestNextIndex('ArrowUp', 0, 3), 2)
  assert.equal(resolveSuggestNextIndex('Home', 2, 4), 0)
  assert.equal(resolveSuggestNextIndex('End', 0, 4), 3)
  assert.equal(resolveSuggestNextIndex('Home', 0, 1), null)
  assert.equal(resolveSuggestNextIndex('End', -1, 3), null)
  assert.equal(resolveSuggestNextIndex('Enter', 1, 3), null)

  assert.equal(resolveToolbarNextIndex('Home', 5, 8), 0)
  assert.equal(resolveToolbarNextIndex('End', 0, 8), 7)
  assert.equal(resolveToolbarNextIndex('ArrowRight', 7, 8), 0)
  assert.equal(resolveToolbarNextIndex('ArrowLeft', 0, 8), 7)

  const prevDoc = (globalThis as { document?: unknown }).document
  try {
    const focused: string[] = []
    const makeBtn = (id: string) =>
      ({
        id,
        focus: () => {
          focused.push(id)
        },
      }) as unknown as HTMLButtonElement
    const btns = [makeBtn('first'), makeBtn('middle'), makeBtn('last')]

    const dispatch = (
      key: string,
      active: HTMLButtonElement,
      extras?: { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; isComposing?: boolean },
    ) => {
      let prevented = false
      ;(globalThis as { document?: unknown }).document = { activeElement: active }
      const ev = {
        key,
        ctrlKey: Boolean(extras?.ctrlKey),
        metaKey: Boolean(extras?.metaKey),
        altKey: Boolean(extras?.altKey),
        nativeEvent: { isComposing: Boolean(extras?.isComposing) },
        currentTarget: {
          querySelectorAll: (selector: string) => {
            assert.equal(selector, 'button:not(:disabled)')
            return btns
          },
        },
        preventDefault: () => {
          prevented = true
        },
      } as unknown as React.KeyboardEvent<HTMLDivElement>
      handleToolbarKeyDown(ev)
      return prevented
    }

    assert.equal(dispatch('Home', btns[2]), true)
    assert.deepEqual(focused, ['first'])

    assert.equal(dispatch('End', btns[0]), true)
    assert.deepEqual(focused, ['first', 'last'])

    assert.equal(dispatch('Home', btns[2], { ctrlKey: true }), false)
    assert.equal(dispatch('End', btns[0], { metaKey: true }), false)
    assert.equal(dispatch('ArrowRight', btns[0], { altKey: true }), false)
    assert.equal(dispatch('Home', btns[1], { isComposing: true }), false)
    assert.deepEqual(focused, ['first', 'last'])
  } finally {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = prevDoc
  }
})

test('3. status-bar 工作区胶囊完整 title tooltip 与空白兜底', () => {
  const longName = 'very-long-workspace-repository-name-for-ellipsis-check'
  assert.equal(
    buildWorkspaceBrandTitle(longName, 'markdown', 'C:/work/very-long-workspace-repository-name'),
    `${longName}（本地文档）\nC:/work/very-long-workspace-repository-name`,
  )
  assert.equal(buildWorkspaceBrandTitle('  ', 'github', ''), 'MattSkills（GitHub）')
  assert.equal(buildWorkspaceBrandTitle(undefined, undefined, undefined), 'MattSkills')
})

test('4. 源码与样式契约：无裸色值、无高度跳变、无 updater 副作用、亮暗 AA 对比度达标', () => {
  const suggestTsx = readRepo('src/web/inline/suggest-bubble/index.tsx')
  const suggestCss = readRepo('src/web/inline/suggest-bubble/suggest-bubble.css')
  const statusTsx = readRepo('src/web/inline/status-bar/index.tsx')
  const statusCss = readRepo('src/web/inline/status-bar/status-bar.css')
  const suggestHelpers = readRepo('src/web/inline/suggest-bubble/suggest-bubble-helpers.ts')
  const statusActions = readRepo('src/web/inline/status-bar/status-bar-actions.ts')

  for (const [rel, src] of [
    ['src/web/inline/suggest-bubble/index.tsx', suggestTsx],
    ['src/web/inline/suggest-bubble/suggest-bubble.css', suggestCss],
    ['src/web/inline/suggest-bubble/suggest-bubble-helpers.ts', suggestHelpers],
    ['src/web/inline/status-bar/index.tsx', statusTsx],
    ['src/web/inline/status-bar/status-bar.css', statusCss],
    ['src/web/inline/status-bar/status-bar-actions.ts', statusActions],
  ] as const) {
    const effective = countEffectiveLines(src)
    assert.ok(effective <= 350, `${rel} 有效行数 ${effective} 超过 350 行上限`)
    assert.equal(fs.existsSync(path.join(INLINE_DIR, path.relative(INLINE_DIR, path.join(REPO_ROOT, rel)))), true)
  }

  for (const [name, css] of [
    ['suggest-bubble.css', suggestCss],
    ['status-bar.css', statusCss],
  ] as const) {
    const clean = stripCssComments(css)
    assert.equal(clean.includes('!important'), false, `${name} 不得使用 !important`)
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(clean), false, `${name} 不得出现裸十六进制色值`)
  }

  // suggest-bubble 契约：语义进度条 aria-hidden 配已有分值文本、零高度跳变、R18 B3 失败文案保持
  assert.ok(suggestTsx.includes('className="ag-sug-prio-track" aria-hidden="true"'), '进度条轨道应标记 aria-hidden')
  assert.ok(suggestTsx.includes('className="ag-sug-score"'), '进度条旁应保留已有分值文本')
  assert.equal(suggestTsx.includes('可点击「附为上下文」或复制。'), false, 'R18 B3 失败提示不应回退到不存在的复制按钮')
  assert.ok(suggestTsx.includes('可点击「附为上下文」或手动选中上方提示词复制。'))
  assert.match(suggestCss, /\.ag-sug-prio-track\s*\{[^}]*height:\s*4px;/s, '优先级进度条应固定 4px 高度')
  assert.match(suggestCss, /\.ag-sug-chip\.active\s+\.ag-sug-score\s*\{\s*color:\s*var\(--ms-spec-fg\);\s*\}/s, '激活胶囊分值色应保持 --ms-spec-fg')
  assert.equal((suggestCss.match(/\.ag-sug-prio-track\s*\{/g) || []).length, 2, '优先级进度条轨道规则不应重复定义（仅常规态与激活态各一处）')
  assert.match(suggestCss, /\.ag-sug-note\s*\{[^}]*height:\s*18px;/s, '建议卡片反馈槽应固定 18px 高度')
  assert.match(suggestCss, /\.ag-sug-chip\s*\{[^}]*min-width:\s*0;/s, '建议胶囊应允许窄屏收缩避免横向溢出')
  assert.match(suggestCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.ag-sug-prio-fill/s)

  const selectBlock = suggestTsx.match(/const selectIndex\s*=\s*\([^)]*\)\s*=>\s*\{([\s\S]*?)\n  \}/)
  assert.ok(selectBlock, '应存在 selectIndex 函数')
  assert.equal(/setActiveIdx\s*\(\s*\([^)]*\)\s*=>/.test(selectBlock[1]), false, 'selectIndex 不得在 setState updater 内产生副作用')

  // status-bar 契约：长工作区名胶囊单行省略与完整 title 提示、固定高度防跳变
  assert.ok(statusTsx.includes('title={brandTitle}'), '工作区胶囊应绑定完整 brandTitle tooltip')
  assert.match(statusCss, /\.ag-sb-brand\s*\{[^}]*height:\s*24px;[^}]*overflow:\s*hidden;/s, '工作区胶囊应固定高度并裁剪溢出')
  assert.match(
    statusCss,
    /\.ag-sb-repo\s*\{[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s,
    '工作区名文本应显式单行省略',
  )
  assert.match(statusCss, /\.ag-sb-toast\s*\{[^}]*height:\s*16px;/s, '状态条反馈槽应固定 16px 高度')

  // 亮/暗双模优先级进度条语义色对卡片底与激活胶囊底均达 WCAG AA ≥ 4.5:1
  const tokensCss = readRepo('src/web/styles/tokens.css')
  for (const [mode, selector, baseBg] of [
    ['light', ':root,', [255, 255, 255] as [number, number, number]],
    ['dark', ':root[data-theme="dark"]', [0, 0, 0] as [number, number, number]],
  ] as const) {
    const vars = extractThemeVars(tokensCss, selector)
    const card = parseColor(vars['--ms-card'], baseBg)
    const specBg = parseColor(vars['--ms-spec-bg'], card)
    for (const token of ['--ms-success-fg', '--ms-spec-fg', '--ms-muted-fg'] as const) {
      const fgOnCard = parseColor(vars[token], card)
      const fgOnSpec = parseColor(vars[token], specBg)
      assert.ok(contrastRatio(fgOnCard, card) >= 4.5, `${mode} ${token}/card 低于 4.5:1`)
      assert.ok(contrastRatio(fgOnSpec, specBg) >= 4.5, `${mode} ${token}/spec-bg 低于 4.5:1`)
    }
  }
})

test('5. 打包产物同步包含优先级进度条与工作区省略契约', () => {
  const suggestHtml = readRepo('dist/ui-suggest.html')
  const statusHtml = readRepo('dist/ui-status.html')
  assert.ok(suggestHtml.includes('ag-sug-prio-track'), 'dist/ui-suggest.html 应包含优先级进度条轨道')
  assert.ok(suggestHtml.includes('ag-sug-prio-fill'), 'dist/ui-suggest.html 应包含优先级进度条填充')
  assert.ok(statusHtml.includes('ag-sb-repo'), 'dist/ui-status.html 应包含工作区名省略样式类')
  assert.ok(statusHtml.includes('text-overflow:ellipsis'), 'dist/ui-status.html 应包含单行省略样式')
})
