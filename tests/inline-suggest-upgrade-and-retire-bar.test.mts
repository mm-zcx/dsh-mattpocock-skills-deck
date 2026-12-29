/**
 * tests/inline-suggest-upgrade-and-retire-bar.test.mts
 *
 * 覆盖两项核心行为变更：
 *   1. 对话默认不再自动注入 deck_status_bar，仅保留 suggest_next_steps 下一步建议胶囊；
 *   2. suggest-bubble 默认紧凑收起、支持点击展开/收起与 Escape 回焦、独立一键直发图标钮、
 *      修复 ____ 下划线空位识别、详情卡内支持原地编辑提示词与真实剪贴板复制。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  copyPromptSafely,
  needsPromptFill,
} from '../src/web/inline/suggest-bubble/suggest-bubble-helpers.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOOK_SCRIPT = path.join(REPO_ROOT, 'hooks', 'sync-workspace.mjs')

function readRepo(rel: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
}

test('1. needsPromptFill 正确识别 ____、中文方括号、填写提示与结尾冒号', () => {
  assert.equal(needsPromptFill('发现以下体验问题想一起优化：____'), true)
  assert.equal(needsPromptFill('帮我排查 __ 模块'), true)
  assert.equal(needsPromptFill('帮我修改【目标文件】'), true)
  assert.equal(needsPromptFill('请输入[在此填写]'), true)
  assert.equal(needsPromptFill('需要补充的信息：'), true)
  assert.equal(needsPromptFill('Need details: '), true)
  assert.equal(needsPromptFill('发现以下体验问题想一起优化：状态条太宽'), false)
  assert.equal(needsPromptFill('直接执行 P0 修复并补单测'), false)
  assert.equal(needsPromptFill('a_b'), false, '单个下划线标识符不应误判为空位')
})

test('2. copyPromptSafely 空串返回 false，无剪贴板环境诚实返回 false', async () => {
  assert.equal(await copyPromptSafely('   '), false)
  const prevNav = (globalThis as { navigator?: unknown }).navigator
  const prevDoc = (globalThis as { document?: unknown }).document
  try {
    Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true })
    Object.defineProperty(globalThis, 'document', { value: undefined, configurable: true })
    assert.equal(await copyPromptSafely('hello'), false)
  } finally {
    if (prevNav !== undefined) Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true })
    if (prevDoc !== undefined) Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true })
  }
})

test('3. hooks/sync-workspace.mjs 与 rules/AGENTS.md 不再自动附带 deck_status_bar', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msd-retire-bar-'))
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const dataDir = path.join(tmpDir, 'data')
  const wsDir = path.join(tmpDir, 'ws')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(wsDir, { recursive: true })

  const outRaw = execFileSync(process.execPath, [HOOK_SCRIPT], {
    input: JSON.stringify({
      hookEventName: 'PreInvocation',
      invocationNum: 0,
      conversationId: 'conv-retire-1',
      cwd: wsDir,
      workspacePaths: [wsDir],
    }),
    encoding: 'utf8',
    env: {
      ...process.env,
      PLUGIN_DATA: dataDir,
      ANTIGRAVITY_PROJECT_ID: '',
      ANTIGRAVITY_SIDECAR_APP_DATA_DIR: '',
      ANTIGRAVITY_EXECUTABLE_DATA_DIR: '',
    },
  })
  const parsed = JSON.parse(outRaw) as {
    injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }>
  }
  const msg = String(parsed.injectSteps?.[0]?.systemMessage?.systemMessage || '')
  assert.ok(msg.includes('suggest_next_steps'), 'Hook 应保留下一步建议自动推荐')
  assert.ok(msg.includes('极短收尾') && msg.includes('✓') && msg.includes('切勿空输出'), 'Hook 应提醒调用后回复极短收尾且切勿空输出')
  assert.equal(msg.includes('调用一次 deck_status_bar'), false, 'Hook 不得再自动要求调用 deck_status_bar')
  assert.ok(msg.includes('不要在回复末尾自动调用 deck_status_bar'), 'Hook 应明确禁止自动附带底部状态条')

  const rules = readRepo('rules/AGENTS.md')
  assert.ok(rules.includes('suggest_next_steps'), 'rules/AGENTS.md 应保留下一步建议约定')
  assert.ok(rules.includes('极短收尾') && rules.includes('✓') && rules.includes('切勿空输出'), 'rules/AGENTS.md 应提醒调用后回复极短收尾且切勿空输出')
  assert.ok(rules.includes('不再自动附带'), 'rules/AGENTS.md 应说明状态条改为按需触发')
  assert.ok(readRepo('src/web/shell/PrefsPopover.tsx').includes('下一步建议'))
  assert.ok(readRepo('src/web/features/settings/PrefsSection.tsx').includes('对话自动推荐下一步'))
})

test('4. suggest-bubble 默认收起、支持一键直发/原地编辑/复制并同步打包', () => {
  const tsx = readRepo('src/web/inline/suggest-bubble/index.tsx')
  const css = readRepo('src/web/inline/suggest-bubble/suggest-bubble.css')
  const html = readRepo('dist/ui-suggest.html')

  assert.ok(tsx.includes('useState<boolean>(false)'), '详情卡片应默认收起')
  assert.ok(tsx.includes('aria-expanded={expanded && idx === safeIdx}'), '胶囊应暴露展开状态')
  assert.ok(tsx.includes('ag-sug-quick-send'), '无空位胶囊应提供独立一键直发按钮')
  assert.ok(tsx.includes('<textarea') && tsx.includes('className="ag-sug-prompt"'), '展开卡片应支持原地编辑提示词')
  assert.ok(tsx.includes('copyPromptSafely(promptText)'), '展开卡片应提供真实剪贴板复制动作')
  assert.ok(tsx.includes("event.key === 'Escape'"), '展开卡片应支持 Escape 收起回焦')
  assert.ok(css.includes('.ag-sug-pill-wrap') && css.includes('.ag-sug-quick-send'))

  // 打包产物校验
  assert.ok(html.includes('ag-sug-pill-wrap'), 'dist/ui-suggest.html 应包含新胶囊包裹类')
  assert.ok(html.includes('ag-sug-quick-send'), 'dist/ui-suggest.html 应包含一键直发按钮样式')
  assert.ok(html.includes('ag-sug-collapse-btn'), 'dist/ui-suggest.html 应包含收起按钮样式')
})
