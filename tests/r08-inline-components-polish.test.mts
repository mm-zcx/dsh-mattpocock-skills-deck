/**
 * tests/r08-inline-components-polish.test.mts
 *
 * R08 对话内联双组件（status-bar 与 suggest-bubble）体验优化验收测试：
 *   1. 验证文件行数上限（≤350 有效行）、纯 TS 铁律、零裸色值、零 !important 与零用户可见内部术语；
 *   2. 解析 tokens.css 真源，校验亮/暗双主题下内联双组件常规态与语义悬停态全部达到 WCAG AA（≥4.5:1）；
 *   3. 验证零高度跳变（固定反馈行高、统一字重与按钮高度）与 320px–600px 窄宽自适应断点；
 *   4. 验证纯辅助函数（键盘导航、后端名称可读化、偏好窄口、指令发送、宿主主题同步）真实行为；
 *   5. 验证所有可交互按钮补齐 aria-label / aria-busy / aria-pressed / :focus-visible 与防连点保护。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { App } from '@modelcontextprotocol/ext-apps'

import { createHostThemeSync } from '../src/web/inline/host-theme.js'
import {
  buildStatusPrompts,
  deliverPromptViaApp,
  formatBackendLabel,
  requestPrefsNarrow,
  resolveToolbarNextIndex,
} from '../src/web/inline/status-bar/status-bar-actions.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const INLINE_DIR = path.join(REPO_ROOT, 'src', 'web', 'inline')

function walkFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(abs))
    else out.push(abs)
  }
  return out
}

function countEffectiveLines(source: string): number {
  return source.split(/\r?\n/).filter((line) => {
    const t = line.trim()
    return t !== '' && !t.startsWith('//') && !t.startsWith('/*') && !t.startsWith('*')
  }).length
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

function relativeLuminance(rgb: [number, number, number]): number {
  const linear = rgb.map((channel) => {
    const v = channel / 255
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
  const map: Record<string, string> = {}
  for (const m of block.matchAll(/(--ms-[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    map[m[1]] = m[2].trim()
  }
  return map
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

test('1. 内联目录文件规范、行数上限、零裸色值与零内部术语', () => {
  const files = walkFiles(INLINE_DIR)
  assert.ok(files.length >= 6, 'src/web/inline 目录文件数量异常')

  for (const abs of files) {
    const rel = path.relative(REPO_ROOT, abs).replace(/\\/g, '/')
    assert.equal(abs.endsWith('.js'), false, `禁止新增手写 .js：${rel}`)
    const content = fs.readFileSync(abs, 'utf8')
    const effective = countEffectiveLines(content)
    assert.ok(effective <= 350, `${rel} 有效行数 ${effective} 超过 350 行上限`)

    if (abs.endsWith('.ts') || abs.endsWith('.tsx')) {
      assert.equal(/\benum\s+\w+/.test(content), false, `${rel} 禁止使用 enum`)
      assert.equal(/constructor\s*\([^)]*\b(private|public|protected|readonly)\b/.test(content), false, `${rel} 禁止使用参数属性`)
      assert.equal(/from\s+['"]node:/.test(content), false, `${rel} 浏览器端禁止引用 node:*`)
    }
    if (abs.endsWith('.css')) {
      assert.equal(content.includes('!important'), false, `${rel} 严禁使用 !important`)
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(content), false, `${rel} 严禁出现裸十六进制色值`)
      assert.ok(content.includes('color-scheme: light dark'), `${rel} 应声明 color-scheme: light dark`)
      assert.ok(content.includes(':focus-visible'), `${rel} 应包含 :focus-visible 焦点环规则`)
      assert.ok(content.includes('prefers-reduced-motion'), `${rel} 应尊重减弱动态偏好`)
    }
  }

  const statusSrc = fs.readFileSync(path.join(INLINE_DIR, 'status-bar', 'index.tsx'), 'utf8')
  assert.equal(statusSrc.includes('deck_ui_storage'), false, 'status-bar 不得包含 deck_ui_storage')
  assert.equal(statusSrc.includes('deck_status_bar'), false, 'status-bar 不得包含旧工具名')
  assert.equal(statusSrc.includes('Sidecar 未运行'), false, '用户反馈不应暴露 Sidecar 内部术语')
  assert.equal(statusSrc.includes('/deck-bar'), false, '用户反馈不应暴露 /deck-bar 内部命令名')
  assert.equal(statusSrc.includes('needs-triage）工单'), false, '用户提示 title 不应暴露英文标签名')
  assert.equal(statusSrc.includes('（+bug）'), false, '用户提示 title 不应暴露 +bug 内部记号')
  assert.equal(statusSrc.includes('（/wayfinder）'), false, '用户提示 title 不应暴露命令名')
  assert.ok(statusSrc.includes("window.setTimeout(() => setFeedback((cur) => (cur === msg ? '' : cur)), 2600)"))
  assert.ok(statusSrc.includes('aria-label="发起新需求探索"'))
  assert.ok(statusSrc.includes('aria-label="快速记录新缺陷单"'))
  assert.ok(statusSrc.includes('强制刷新实时计数（最近快照：'))
})

test('2. 亮/暗双主题 WCAG AA 对比度复核（含悬停四元语义色阶）', () => {
  const tokensCss = fs.readFileSync(path.join(REPO_ROOT, 'src', 'web', 'styles', 'tokens.css'), 'utf8')
  const light = extractThemeVars(tokensCss, ':root,')
  const dark = extractThemeVars(tokensCss, ':root[data-theme="dark"]')

  for (const [mode, vars] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    const bg = parseColor(vars['--ms-bg'], mode === 'light' ? [255, 255, 255] : [0, 0, 0])
    const card = parseColor(vars['--ms-card'], bg)

    const pairs: Array<[string, string, [number, number, number]]> = [
      ['fg / card', vars['--ms-fg'], card],
      ['fg / bg', vars['--ms-fg'], bg],
      ['muted-fg / card', vars['--ms-muted-fg'], card],
      ['muted-fg / bg', vars['--ms-muted-fg'], bg],
      ['secondary-fg / card', vars['--ms-secondary-fg'], card],
      ['success-fg / card', vars['--ms-success-fg'], card],
      ['success-fg / success-bg', vars['--ms-success-fg'], parseColor(vars['--ms-success-bg'], card)],
      ['danger-fg / card', vars['--ms-danger-fg'], card],
      ['danger-fg / danger-bg', vars['--ms-danger-fg'], parseColor(vars['--ms-danger-bg'], card)],
      ['warning-fg / card', vars['--ms-warning-fg'], card],
      ['warning-fg / warning-bg', vars['--ms-warning-fg'], parseColor(vars['--ms-warning-bg'], card)],
      ['map-fg / card', vars['--ms-map-fg'], card],
      ['map-fg / map-bg', vars['--ms-map-fg'], parseColor(vars['--ms-map-bg'], card)],
      ['spec-fg / card', vars['--ms-spec-fg'], card],
      ['spec-fg / spec-bg', vars['--ms-spec-fg'], parseColor(vars['--ms-spec-bg'], card)],
      ['primary-fg / primary', vars['--ms-primary-fg'], parseColor(vars['--ms-primary'], card)],
      ['primary-fg / primary-hover', vars['--ms-primary-fg'], parseColor(vars['--ms-primary-hover'], card)],
      ['ring / card', vars['--ms-ring'], card],
    ]

    for (const [label, fgRaw, bgRgb] of pairs) {
      const fgRgb = parseColor(fgRaw, bgRgb)
      const r = contrastRatio(fgRgb, bgRgb)
      assert.ok(r >= 4.5, `${mode} ${label} 对比度 ${r.toFixed(2)}:1 低于 WCAG AA 4.5:1`)
    }
  }

  const statusCss = fs.readFileSync(path.join(INLINE_DIR, 'status-bar', 'status-bar.css'), 'utf8')
  assert.equal(statusCss.includes('.ag-sb-group:hover'), false, 'status-bar 悬停态不得叠双层透明背景压暗')
  assert.ok(statusCss.includes('var(--ms-success-bg)'), 'status-bar 绿色胶囊悬停应使用四元语义底色')
  assert.ok(statusCss.includes('var(--ms-warning-bg)'), 'status-bar 琥珀胶囊悬停应使用四元语义底色')
  assert.ok(statusCss.includes('var(--ms-danger-bg)'), 'status-bar 红色胶囊悬停应使用四元语义底色')
})

test('3. 零高度跳变、320px–600px 窄宽度自适应与无障碍交互契约', () => {
  const statusCss = fs.readFileSync(path.join(INLINE_DIR, 'status-bar', 'status-bar.css'), 'utf8')
  const suggestCss = fs.readFileSync(path.join(INLINE_DIR, 'suggest-bubble', 'suggest-bubble.css'), 'utf8')
  const statusTsx = fs.readFileSync(path.join(INLINE_DIR, 'status-bar', 'index.tsx'), 'utf8')
  const suggestTsx = fs.readFileSync(path.join(INLINE_DIR, 'suggest-bubble', 'index.tsx'), 'utf8')

  // 零高度跳变：固定单行反馈槽位、按钮统一尺寸与胶囊固定字重
  assert.match(statusCss, /\.ag-sb-toast\s*\{[^}]*height:\s*16px;/s, 'status-bar 反馈槽应固定单行高度')
  assert.match(statusCss, /\.ag-sb-chip\s*\{[^}]*height:\s*24px;/s, 'status-bar 胶囊按钮应固定高度')
  assert.match(statusCss, /\.ag-sb-pill-btn\s*\{[^}]*height:\s*24px;/s, 'status-bar 切换按钮应固定高度')
  assert.match(suggestCss, /\.ag-sug-note\s*\{[^}]*height:\s*18px;/s, 'suggest-bubble 反馈槽应固定单行高度')
  assert.match(suggestCss, /\.ag-sug-chip\s*\{[^}]*font-weight:\s*500;/s, 'suggest-bubble 建议胶囊应统一字重避免宽度抖动')
  assert.equal(/\.ag-sug-chip\.active\s*\{[^}]*font-weight:/s.test(suggestCss), false, '激活态不应改变字重')
  assert.match(suggestCss, /\.ag-sug-btn\s*\{[^}]*font-weight:\s*500;/s, 'suggest-bubble 操作按钮应统一字重')

  // 窄宽度自适应（320px–600px）
  assert.ok(statusCss.includes('@media (max-width: 600px)'), 'status-bar 缺少 600px 窄宽断点')
  assert.ok(statusCss.includes('@media (max-width: 440px)'), 'status-bar 缺少 440px 窄宽断点')
  assert.ok(suggestCss.includes('@media (max-width: 480px)'), 'suggest-bubble 缺少 480px 窄宽断点')
  assert.ok(suggestCss.includes('@media (max-width: 360px)'), 'suggest-bubble 缺少 360px 窄宽断点')
  assert.ok(suggestCss.includes('overflow-wrap: anywhere'), 'suggest-bubble 应防止超长文本撑破容器')

  // 键盘导航、无障碍属性与防连点
  assert.ok(statusTsx.includes('role="toolbar"'), 'status-bar 应标记 toolbar 语义')
  assert.ok(statusTsx.includes('role="status"'), 'status-bar 反馈槽应标记 status 语义')
  assert.ok(statusTsx.includes('aria-live="polite"'), 'status-bar 反馈槽应启用 aria-live="polite"')
  assert.ok(statusTsx.includes('aria-busy={refreshing}'), 'status-bar 刷新按钮应暴露 aria-busy')
  assert.ok(statusTsx.includes('aria-pressed={sendMode === \'context\'}'), 'status-bar 发送模式切换应暴露 aria-pressed')
  assert.ok(statusTsx.includes('aria-pressed={autoInlineBar}'), 'status-bar 自动展示开关应暴露 aria-pressed')
  assert.ok(statusTsx.includes('promptBusyRef'), 'status-bar 快捷按钮应使用同步锁防连点')
  assert.ok(statusTsx.includes('prefBusyRef'), 'status-bar 偏好切换应使用同步锁防连点')

  assert.ok(suggestTsx.includes('role="group"'), 'suggest-bubble 建议行应标记 group 语义')
  assert.ok(suggestTsx.includes('role="status"'), 'suggest-bubble 反馈槽应标记 status 语义')
  assert.ok(suggestTsx.includes('aria-live="polite"'), 'suggest-bubble 反馈槽应启用 aria-live="polite"')
  assert.ok(suggestTsx.includes('aria-pressed={idx === safeIdx}'), 'suggest-bubble 胶囊应暴露 aria-pressed')
  assert.ok(suggestTsx.includes('aria-busy={busyAction ==='), 'suggest-bubble 操作按钮应暴露 aria-busy')
  assert.ok(suggestTsx.includes('busyRef'), 'suggest-bubble 异步动作应使用同步锁防连点')
  assert.ok(suggestTsx.includes('onKeyDown'), 'suggest-bubble 应支持方向键切换建议')
  assert.equal(suggestTsx.includes('onMouseEnter'), false, 'suggest-bubble 不得绑定划过切卡以免高度跳变')
})

test('4. status-bar 纯辅助函数：键盘索引、后端名称、偏好窄口与指令发送', async () => {
  assert.equal(resolveToolbarNextIndex('ArrowRight', 2, 3), 0)
  assert.equal(resolveToolbarNextIndex('ArrowLeft', 0, 3), 2)
  assert.equal(resolveToolbarNextIndex('Home', 2, 4), 0)
  assert.equal(resolveToolbarNextIndex('End', 0, 4), 3)
  assert.equal(resolveToolbarNextIndex('Enter', 0, 4), null)
  assert.equal(resolveToolbarNextIndex('ArrowRight', -1, 4), null)
  assert.equal(resolveToolbarNextIndex('ArrowRight', 0, 0), null)

  assert.equal(formatBackendLabel('markdown'), '本地文档')
  assert.equal(formatBackendLabel('github'), 'GitHub')
  assert.equal(formatBackendLabel('gitlab'), 'GitLab')
  assert.equal(formatBackendLabel('gitea'), 'Gitea')
  assert.equal(formatBackendLabel(undefined), '')

  const prompts = buildStatusPrompts('（工作区：demo）')
  assert.equal(Object.keys(prompts).length, 8, '既有 8 项快捷指令数量不应变化')
  assert.ok(prompts.takeable.includes('（工作区：demo）'))

  const unreachableApp = {
    callServerTool: async () => ({
      isError: true,
      structuredContent: { reason: 'sidecar-unreachable' },
    }),
  } as unknown as App
  const unreachableRes = await requestPrefsNarrow(unreachableApp, 'get')
  assert.deepEqual(unreachableRes, { ok: false, unreachable: true })

  const okApp = {
    callServerTool: async () => ({
      isError: false,
      structuredContent: { prefs: { 'matt-deck:auto-inline-bar': 'off' } },
    }),
  } as unknown as App
  const okRes = await requestPrefsNarrow(okApp, 'get')
  assert.deepEqual(okRes, { ok: true, prefs: { 'matt-deck:auto-inline-bar': 'off' } })

  const sentTexts: string[] = []
  const attachedTexts: string[] = []
  const dualApp = {
    sendMessage: async (msg: { content: Array<{ text: string }> }) => {
      sentTexts.push(msg.content[0].text)
    },
    updateModelContext: async (msg: { content: Array<{ text: string }> }) => {
      attachedTexts.push(msg.content[0].text)
    },
  } as unknown as App

  const sendOut = await deliverPromptViaApp({
    app: dualApp,
    prompt: '测试直发',
    label: '测试动作',
    sendMode: 'send',
    canMessage: true,
    canContext: true,
  })
  assert.equal(sendOut.message, '已发送「测试动作」到当前对话')
  assert.deepEqual(sentTexts, ['测试直发'])

  const ctxOut = await deliverPromptViaApp({
    app: dualApp,
    prompt: '测试上下文',
    label: '测试动作',
    sendMode: 'context',
    canMessage: true,
    canContext: true,
  })
  assert.equal(ctxOut.message, '已将「测试动作」附为待编辑上下文')
  assert.deepEqual(attachedTexts, ['测试上下文'])

  const noCapOut = await deliverPromptViaApp({
    app: dualApp,
    prompt: '无能力',
    label: '测试',
    sendMode: 'send',
    canMessage: false,
    canContext: false,
  })
  assert.equal(noCapOut.message, '当前视图不支持发送指令')
})

test('5. host-theme 同步工具：系统暗色兜底、宿主优先级与监听释放', () => {
  const prevWindow = (globalThis as { window?: unknown }).window
  const prevDocument = (globalThis as { document?: unknown }).document

  let mediaMatches = true
  let changeListener: ((ev: { matches: boolean }) => void) | null = null
  let removed = false
  const dataset: Record<string, string> = {}

  ;(globalThis as { window?: unknown }).window = {
    matchMedia: () => ({
      get matches() {
        return mediaMatches
      },
      addEventListener: (_type: string, cb: (ev: { matches: boolean }) => void) => {
        changeListener = cb
      },
      removeEventListener: (_type: string, cb: (ev: { matches: boolean }) => void) => {
        if (changeListener === cb) removed = true
      },
    }),
  }
  ;(globalThis as { document?: unknown }).document = {
    documentElement: {
      dataset,
      style: { setProperty: () => {} },
      classList: { toggle: () => {} },
    },
  }

  try {
    const fakeApp = {} as unknown as App
    const themeSync = createHostThemeSync(fakeApp)
    assert.equal(dataset.theme, 'dark', '未收到宿主主题时应按系统暗色偏好设置兜底主题')

    mediaMatches = false
    changeListener?.({ matches: false })
    assert.equal(dataset.theme, 'light', '未收到宿主主题前应跟随系统主题变化')

    themeSync.syncHost({ theme: 'dark' })
    assert.equal(dataset.theme, 'dark', '宿主显式下发 theme 应立即生效')

    changeListener?.({ matches: false })
    assert.equal(dataset.theme, 'dark', '宿主显式指定主题后不应被系统媒体事件覆盖')

    themeSync.dispose()
    assert.equal(removed, true, '卸载时应移除 prefers-color-scheme 监听')
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = prevWindow
    if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document
    else (globalThis as { document?: unknown }).document = prevDocument
  }
})
