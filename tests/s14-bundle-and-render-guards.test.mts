/**
 * tests/s14-bundle-and-render-guards.test.mts
 *
 * 第二期 Wave D S14 性能、经典 IIFE 分包与渲染/无障碍守卫验收测试：
 *   1. `sidecars/deck_pane/web/` 齐全校验：index.html、assets/app.js、assets/app.css 及 5 个 tab-*.js，
 *      零 `<script type="module">`、零动态 `import(`、零内容哈希文件名、零旧 `tab-vc.js` 残留，
 *      且全部 5 个页签分包均注册至 `window.__MSD_TABS__`；
 *   2. 基于实测体积设置合理包体上限预算守卫（含 ~25%–35% 演进余量），防止体积静默回弹；
 *   3. `BoardList.tsx` 保留 `var(--ms-map-purple)` / `var(--ms-spec-blue)` / `var(--ms-card-border)`
 *      与行内 `style={{ borderColor }}`，启用 `React.memo` 并收敛重复投递回调；
 *   4. `CheckChainSection.tsx` 真实渲染校验：错误态仅保留 `role="alert"`（绝不叠加 `aria-live="polite"` 降级为 polite），
 *      成功态保留 `role="status"` + `aria-live="polite"`；
 *   5. `map-v2.css` 校验 `.ms-stage-seg--*` 修饰符不重复声明宽高与 transition；
 *   6. `map-v2-controller.ts` 纯函数契约校验（去重保序、动作优先级、选中态回退复用）。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import { registerHooks } from 'node:module'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

import { hasContentHashOrTempChunkName } from '../scripts/lib/web-bundle.mts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WEB_DIR = path.join(REPO_ROOT, 'sidecars', 'deck_pane', 'web')
const CHUNKS_DIR = path.join(WEB_DIR, 'assets', 'chunks')

const EXPECTED_TAB_FILES = [
  'tab-board.js',
  'tab-map-v2.js',
  'tab-skills.js',
  'tab-checks.js',
  'tab-settings.js',
] as const

/**
 * 包体上限预算（字节）。
 * 2026-12-29 实测基线：
 *   - index.html: 2,646 B
 *   - assets/app.css: 70,734 B (69.1 KiB)
 *   - assets/app.js: 552,476 B (539.5 KiB)
 *   - tab-board.js: 334,011 B (326.2 KiB)
 *   - tab-map-v2.js: 341,406 B (333.4 KiB)
 *   - tab-settings.js: 298,138 B (291.2 KiB)
 *   - tab-skills.js: 47,619 B (46.5 KiB)
 *   - tab-checks.js: 42,501 B (41.5 KiB)
 *   - 合计: 1,689,531 B (1.61 MiB)
 */
const BUNDLE_BUDGET_BYTES: Readonly<Record<string, number>> = {
  'index.html': 5 * 1024,
  'assets/app.css': 128 * 1024,
  'assets/app.js': 768 * 1024,
  'assets/chunks/tab-board.js': 450 * 1024,
  'assets/chunks/tab-map-v2.js': 450 * 1024,
  'assets/chunks/tab-settings.js': 420 * 1024,
  'assets/chunks/tab-skills.js': 128 * 1024,
  'assets/chunks/tab-checks.js': 128 * 1024,
}
const TOTAL_WEB_BUDGET_BYTES = Math.floor(2.5 * 1024 * 1024)

// 注册测试内 .tsx 即时转译钩子，以便直接用 react-dom/server 验证 CheckChainSection 无障碍输出
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.endsWith('.js')
      && (specifier.startsWith('./') || specifier.startsWith('../'))
      && context.parentURL
    ) {
      try {
        const parentDir = path.dirname(fileURLToPath(context.parentURL))
        const tsxCandidate = path.resolve(parentDir, specifier.slice(0, -3) + '.tsx')
        if (fsSync.existsSync(tsxCandidate)) {
          return { url: pathToFileURL(tsxCandidate).href, shortCircuit: true }
        }
      } catch {
        // 非 file: 上下文交回默认解析
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.tsx')) {
      const source = fsSync.readFileSync(fileURLToPath(url), 'utf8')
      const transformed = esbuild.transformSync(source, {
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

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function extractCssRuleBody(css: string, selectorRe: RegExp, label: string): string {
  const m = selectorRe.exec(css)
  assert.ok(m, `未找到 CSS 规则：${label}`)
  const open = css.indexOf('{', m.index)
  const close = css.indexOf('}', open)
  assert.ok(open >= 0 && close > open, `CSS 规则花括号未闭合：${label}`)
  return css.slice(open + 1, close)
}

async function listRelFiles(dirAbs: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (cur: string): Promise<void> => {
    for (const ent of await fsp.readdir(cur, { withFileTypes: true })) {
      const abs = path.join(cur, ent.name)
      if (ent.isDirectory()) await walk(abs)
      else if (ent.isFile()) out.push(path.relative(dirAbs, abs).replace(/\\/g, '/'))
    }
  }
  await walk(dirAbs)
  return out.sort()
}

function extractTagByTestId(html: string, testId: string): string {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`<([a-z0-9]+)[^>]*data-testid="${escaped}"[^>]*>`, 'i')
  const match = re.exec(html)
  assert.ok(match, `渲染结果缺少 data-testid="${testId}" 节点`)
  return match[0]
}

const React = (await import('react')).default as typeof import('react')
const { renderToStaticMarkup } = await import('react-dom/server')
const { CheckChainSection } = await import('../src/web/features/checks/CheckChainSection.js')
const {
  extractContainersFromBucket,
  resolveSelectedContainerId,
  sourceActionOfRow,
} = await import('../src/web/features/map-v2/map-v2-controller.js')

describe('S14 经典 IIFE 分包审计、预算守卫与渲染/无障碍修复验证', () => {
  it('1. sidecars/deck_pane/web/ 齐全、零 ESM 模块语法、零内容哈希且符合包体预算', async () => {
    assert.ok(fsSync.existsSync(WEB_DIR), '请先运行 npm run build 产出 sidecars/deck_pane/web/')
    const relFiles = await listRelFiles(WEB_DIR)

    assert.ok(relFiles.includes('index.html'), '缺少 index.html')
    assert.ok(relFiles.includes('assets/app.js'), '缺少 assets/app.js')
    assert.ok(relFiles.includes('assets/app.css'), '缺少 assets/app.css')

    const chunkFiles = (await fsp.readdir(CHUNKS_DIR)).filter((f) => f.endsWith('.js')).sort()
    assert.deepEqual(chunkFiles, [...EXPECTED_TAB_FILES].sort(), '页签分包必须精确为 5 个经典 IIFE 文件')
    assert.equal(chunkFiles.includes('tab-vc.js'), false, '严禁残留已移除的 tab-vc.js')

    let totalBytes = 0
    for (const rel of relFiles) {
      assert.equal(
        hasContentHashOrTempChunkName(rel),
        false,
        `产物文件名禁止携带内容哈希或临时占位标记：${rel}`,
      )
      const stat = await fsp.stat(path.join(WEB_DIR, rel))
      totalBytes += stat.size
      const budget = BUNDLE_BUDGET_BYTES[rel]
      if (budget !== undefined) {
        assert.ok(
          stat.size <= budget,
          `产物 ${rel} 体积 ${stat.size} B 超出预算上限 ${budget} B`,
        )
      }
    }
    assert.ok(
      totalBytes <= TOTAL_WEB_BUDGET_BYTES,
      `web 分包总体积 ${totalBytes} B 超出预算上限 ${TOTAL_WEB_BUDGET_BYTES} B`,
    )

    // 校验经典脚本协议铁律：零 <script type="module">、零动态 import(、零顶层 ESM import/export
    const html = await fsp.readFile(path.join(WEB_DIR, 'index.html'), 'utf8')
    assert.equal(/<script[^>]*type\s*=\s*['"]?module/i.test(html), false, 'index.html 严禁使用 type="module"')
    assert.equal(/\bimport\s*\(/.test(html), false, 'index.html 严禁包含动态 import(')

    const jsTargets = ['assets/app.js', ...EXPECTED_TAB_FILES.map((f) => `assets/chunks/${f}`)]
    for (const rel of jsTargets) {
      const code = await fsp.readFile(path.join(WEB_DIR, rel), 'utf8')
      assert.equal(code.includes('__esbuild_'), false, `${rel} 不应残留 __esbuild_ 标记`)
      assert.equal(/<script[^>]*type\s*=\s*['"]?module/i.test(code), false, `${rel} 不应注入 module script`)
      assert.equal(/\bimport\s*\(/.test(code), false, `${rel} 不应包含动态 import(`)
      assert.equal(
        /(?:^|\n)\s*import\s+[\w{*'"`]/.test(code),
        false,
        `${rel} 不应残留顶层 ESM import 语句`,
      )
      assert.equal(
        /(?:^|\n)\s*export\s+(?:default|const|let|var|function|class|\{)/.test(code),
        false,
        `${rel} 不应残留顶层 ESM export 语句`,
      )
      if (rel.startsWith('assets/chunks/tab-')) {
        assert.ok(code.includes('__MSD_TABS__'), `${rel} 必须将页签组件注册至 window.__MSD_TABS__`)
      }
    }
  })

  it('2. BoardList.tsx 保留行内边框语义变量，并具备 React.memo 与收敛投递辅助函数', async () => {
    const src = await fsp.readFile(path.join(REPO_ROOT, 'src', 'web', 'features', 'board', 'BoardList.tsx'), 'utf8')
    assert.ok(src.includes('var(--ms-map-purple)'), 'BoardList.tsx 必须保留 var(--ms-map-purple)')
    assert.ok(src.includes('var(--ms-spec-blue)'), 'BoardList.tsx 必须保留 var(--ms-spec-blue)')
    assert.ok(src.includes('var(--ms-card-border)'), 'BoardList.tsx 必须保留 var(--ms-card-border)')
    assert.ok(src.includes('style={{ borderColor }}'), 'BoardList.tsx 必须保留行内 style={{ borderColor }}')
    assert.ok(src.includes('React.memo('), 'BoardList.tsx 应使用 React.memo 避免无关重绘')
    assert.equal(
      src.match(/onDeliverPrompt\(/g)?.length ?? 0,
      1,
      'BoardList.tsx 应通过单一辅助函数收敛 auto/context/new-session 三处投递调用',
    )
  })

  it('3. CheckChainSection.tsx 错误态仅保留 role="alert"，绝不叠加 aria-live="polite" 覆盖 assertive', async () => {
    const baseProps = {
      locale: 'zh' as const,
      tr: (k: string) => k,
      activeBackendId: 'github',
      steps: [],
      passed: 0,
      total: 0,
      loading: false,
      running: false,
      recheckingStepId: null,
      assisting: false,
      fixingTarget: null,
      copyBusyKey: null,
      copyFeedback: null,
      error: null,
      onRecheck: () => {},
      onRecheckStep: () => {},
      onAssistFix: () => {},
      onCopyStep: () => {},
      onCopyRawError: () => {},
      onAssistStepFix: () => {},
    }

    // 失败反馈态 + 复制失败态
    const failHtml = renderToStaticMarkup(
      React.createElement(CheckChainSection, {
        ...baseProps,
        fullReportCopyOk: false,
        feedback: { tone: 'fail', text: '检查未通过' },
      }),
    )
    const copyFailTag = extractTagByTestId(failHtml, 'checks-copy-full-report-status')
    assert.match(copyFailTag, /role="alert"/, '复制失败态应使用 role="alert"')
    assert.equal(copyFailTag.includes('aria-live="polite"'), false, '复制失败态不得叠加 aria-live="polite"')

    const feedbackFailTag = extractTagByTestId(failHtml, 'checks-feedback-banner')
    assert.match(feedbackFailTag, /role="alert"/, '检查失败反馈态应使用 role="alert"')
    assert.equal(feedbackFailTag.includes('aria-live="polite"'), false, '检查失败反馈态不得叠加 aria-live="polite"')

    // 成功反馈态 + 复制成功态
    const okHtml = renderToStaticMarkup(
      React.createElement(CheckChainSection, {
        ...baseProps,
        fullReportCopyOk: true,
        feedback: { tone: 'pass', text: '全部通过' },
      }),
    )
    const copyOkTag = extractTagByTestId(okHtml, 'checks-copy-full-report-status')
    assert.match(copyOkTag, /role="status"/, '复制成功态应使用 role="status"')
    assert.match(copyOkTag, /aria-live="polite"/, '复制成功态应保留 aria-live="polite"')

    const feedbackOkTag = extractTagByTestId(okHtml, 'checks-feedback-banner')
    assert.match(feedbackOkTag, /role="status"/, '检查成功反馈态应使用 role="status"')
    assert.match(feedbackOkTag, /aria-live="polite"/, '检查成功反馈态应保留 aria-live="polite"')
  })

  it('4. map-v2.css 阶段进度条修饰符不重复声明 height / min-width / transition', async () => {
    const raw = await fsp.readFile(path.join(REPO_ROOT, 'src', 'web', 'styles', 'map-v2.css'), 'utf8')
    const css = stripCssComments(raw)

    const baseBody = extractCssRuleBody(css, /\.ms-stage-seg\s*\{/, '.ms-stage-seg')
    assert.match(baseBody, /height:\s*100%;/, '基础类 .ms-stage-seg 应声明 height: 100%')
    assert.match(baseBody, /min-width:\s*0;/, '基础类 .ms-stage-seg 应声明 min-width: 0')
    assert.match(baseBody, /transition:\s*width\s+200ms\s+ease;/, '基础类 .ms-stage-seg 应声明 transition')

    const modifiers: ReadonlyArray<readonly [string, string]> = [
      ['.ms-stage-seg--done', '--ms-success-accent'],
      ['.ms-stage-seg--blocked', '--ms-blocked-accent'],
      ['.ms-stage-seg--open', '--ms-spec-accent'],
    ]
    for (const [sel, token] of modifiers) {
      const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const body = extractCssRuleBody(css, new RegExp(`${escaped}\\s*\\{`), sel)
      assert.ok(body.includes(`var(${token})`), `${sel} 必须绑定语义令牌 ${token}`)
      assert.equal(/\bheight\s*:/.test(body), false, `${sel} 不应重复声明 height`)
      assert.equal(/\bmin-width\s*:/.test(body), false, `${sel} 不应重复声明 min-width`)
      assert.equal(/\btransition\s*:/.test(body), false, `${sel} 不应重复声明 transition`)
    }
  })

  it('5. map-v2-controller.ts 纯函数保持去重保序、动作优先级与选中态回退契约', () => {
    const containers = extractContainersFromBucket({
      snapshot: {
        maps: [
          { key: '10', title: '地图 A', labels: ['wayfinder:map'], state: 'OPEN', effortId: 'eff-a' },
          { key: '20', title: '规格 B', type: 'spec', state: 'OPEN', effortId: 'eff-b' },
        ],
        issues: [
          { key: '10', title: '地图 A 更新', labels: ['wayfinder:map'], state: 'OPEN', effortId: 'eff-a' },
        ],
      },
    } as unknown as Parameters<typeof extractContainersFromBucket>[0])

    assert.equal(containers.length, 2, '同一 effortId:key 应合并去重')
    assert.deepEqual(
      containers.map((c) => c.id),
      ['eff-a:10', 'eff-b:20'],
      '去重后应保持 Map 插入顺序',
    )
    assert.equal(containers[0].title, '地图 A 更新')
    assert.equal(containers[1].kind, 'spec')

    assert.equal(resolveSelectedContainerId(containers, 'eff-b:20', '10'), 'eff-b:20', '优先保留有效的本地选择')
    assert.equal(resolveSelectedContainerId(containers, 'missing', '20'), 'eff-b:20', '本地失效时回落草稿直跳键')
    assert.equal(resolveSelectedContainerId(containers, 'missing', 'missing'), 'eff-a:10', '均无匹配时回落首项')

    assert.equal(sourceActionOfRow({ labels: [] }), 'diagnose')
    assert.equal(sourceActionOfRow({ labels: ['ready-for-agent', 'bug'] }), 'fix')
    assert.equal(sourceActionOfRow({ labels: ['wayfinder:research'] }), 'research')
    assert.equal(sourceActionOfRow({ labels: ['ready-for-agent'] }), 'implement')
  })
})
