// verify-655-setup-layout.ts — #655 初始化时由用户选域文档布局与 Sidecar 初始化提示装配门禁（阶段四适配）
// 用法: node --import ./scripts/ts-hook.mts tests/verify-655-setup-layout.ts
import fs from 'node:fs'
import path from 'node:path'
import { L_PAGES, L_PANEL } from '../src/web/generated/locale-data.ts'
import { PROMPT_TEMPLATE_DATA } from '../src/web/generated/prompt-data.ts'
import { renderPrompt, tr } from '../src/web/shell/i18n.ts'
import { buildRepairPrompt } from '../src/web/features/checks/checks-model.ts'
import { GUIDE_STEPS } from '../src/shared/tracker/guide-steps.ts'

const root = path.resolve(import.meta.dirname, '..')
let failed = false
let total = 0
const ok = (cond: unknown, msg: string) => { total++; if (cond) console.log('  PASS ' + msg); else { failed = true; console.log('  FAIL ' + msg) } }

async function main() {
  ok(!fs.existsSync(path.join(root, 'src/client')), '旧 src/client 目录已物理删除')

  const L = {
    zh: { ...(L_PAGES.zh as Record<string, string>), ...(L_PANEL.zh as Record<string, string>) },
    en: { ...(L_PAGES.en as Record<string, string>), ...(L_PANEL.en as Record<string, string>) },
  }

  console.log('== #664 · 共享引导步骤清单中 blocksSetup 只拦需先建仓库的远端后端 ==')
  const hasBlocksSetup = (backend: string): boolean =>
    GUIDE_STEPS.some((s: any) => s.blocksSetup && (!Array.isArray(s.backends) || s.backends.includes(backend)))
  ok(hasBlocksSetup('github') === true, 'GitHub 清单包含 blocksSetup 前置步骤（未关联仓库时不注入 setupRun）')
  ok(hasBlocksSetup('gitlab') === true, 'GitLab 清单包含 blocksSetup 前置步骤')
  ok(hasBlocksSetup('markdown') === false, '本地 Markdown 清单无 blocksSetup 前置步骤（本地初始化不需远端仓库）')

  console.log('== #655 · 两种域文档布局的中英提示词渲染与模板共用（原生 renderPrompt + PROMPT_TEMPLATE_DATA） ==')
  const BACKENDS = ['github', 'gitlab', 'markdown'] as const
  const varsFor = (backend: string, layout: 'single' | 'multi', lang: 'zh' | 'en') => ({
    trackerLine: L[lang][`setup.${backend}.trackerLine`] || '',
    trackerChoice: L[lang][`setup.${backend}.trackerChoice`] || '',
    backendNote: L[lang][`setup.${backend}.backendNote`] || '',
    labelReqs: L[lang][`setup.${backend}.labelReqs`] || '',
    contextLayout: L[lang][`setup.layout.${layout}`] || '',
  })

  for (const backend of BACKENDS) {
    for (const lang of ['zh', 'en'] as const) {
      const singleTxt = renderPrompt(lang, 'setupRun', varsFor(backend, 'single', lang))
      const multiTxt = renderPrompt(lang, 'setupRun', varsFor(backend, 'multi', lang))
      ok(singleTxt.includes(L[lang]['setup.layout.single']), `${lang}·${backend} 单上下文全文含单上下文结论句`)
      ok(multiTxt.includes(L[lang]['setup.layout.multi']), `${lang}·${backend} 多上下文全文含多上下文结论句`)
      ok(!singleTxt.includes(L[lang]['setup.layout.multi']) && !multiTxt.includes(L[lang]['setup.layout.single']),
        `${lang}·${backend} 两种布局结论不串台`)
      ok(!/\{[A-Za-z0-9_]+\}/.test(singleTxt) && !/\{[A-Za-z0-9_]+\}/.test(multiTxt),
        `${lang}·${backend} 初始化全文不残留任何未替换占位符`)
      ok(singleTxt !== multiTxt, `${lang}·${backend} 两种布局生成正文各异`)
    }
  }

  ok(renderPrompt('zh', 'setupRun', varsFor('github', 'single', 'zh')).includes('docs/agents/domain.md'),
    '初始化提示词明确点出 docs/agents/domain.md 文档规范')
  ok(Boolean(PROMPT_TEMPLATE_DATA.setupRun?.zh && PROMPT_TEMPLATE_DATA.setupRun?.en),
    'PROMPT_TEMPLATE_DATA.setupRun 在原生生成物中具备中英双语模板')

  console.log('== #664 · 原生 Checks 检查页修复提示词按「只缺初始化 / 前置阻塞 / 未选后端」严格分流 ==')
  for (const backend of BACKENDS) {
    const trLang = (k: any, v?: any) => tr('zh', k, v)
    const rpLang = (id: any, v?: any) => renderPrompt('zh', id, v)
    const onlyInitText = buildRepairPrompt({
      cwd: '/w/demo',
      backendId: backend,
      steps: [
        { id: 'env:home', title: '家目录', status: 'done', tone: 'pass', detail: '', hint: '' },
        { id: 'tracker:initialized', title: '未初始化', status: 'fail', tone: 'fail', detail: '', hint: '' },
      ],
      passed: 1,
      total: 2,
      locale: 'zh',
      tr: trLang as any,
      renderPrompt: rpLang as any,
    })
    ok(onlyInitText.includes(L.zh[`setup.${backend}.trackerLine`]) && !onlyInitText.includes('{contextLayout}'),
      `仅 tracker:initialized 失败时，${backend} 精确渲染 setupRun 初始化引导`)
  }

  const blockedRepoPrompt = buildRepairPrompt({
    cwd: '/w/demo',
    backendId: 'github',
    steps: [
      { id: 'gh:remote', title: '仓库未关联', status: 'fail', tone: 'fail', detail: 'no remote', hint: '' },
      { id: 'tracker:initialized', title: '未初始化', status: 'pending', tone: 'pending', detail: '', hint: '' },
    ],
    passed: 0,
    total: 2,
    locale: 'zh',
    tr: ((k: any, v?: any) => tr('zh', k, v)) as any,
    renderPrompt: ((id: any, v?: any) => renderPrompt('zh', id, v)) as any,
  })
  ok(blockedRepoPrompt.includes('gh:remote') && !blockedRepoPrompt.includes(L.zh['setup.github.trackerLine']),
    '前置步骤（gh:remote）未通过时，不注入 setupRun 初始化全文，回落诊断清单')

  console.log('== 宿主侧唯一持久化口检查（workspaceCwd.handleSetupLayout） ==')
  const wsCwdSrc = fs.readFileSync(path.join(root, 'src/host/workspaceCwd.ts'), 'utf8')
  ok(wsCwdSrc.includes('handleSetupLayout'), 'src/host/workspaceCwd.ts 提供工作区布局持久化入口')
  const webChecksSrc = fs.readFileSync(path.join(root, 'src/web/features/checks/index.tsx'), 'utf8')
  ok(webChecksSrc.includes('buildRepairPrompt'), 'src/web/features/checks/index.tsx 经单一 buildRepairPrompt 构造引导文本')

  console.log(failed ? 'FAIL ' + total + ' 项检查中有失败' : 'PASS 全部 ' + total + ' 项检查通过')
  process.exit(failed ? 1 : 0)
}

main().catch(function (e: any) { console.error('RUNNER ERROR:', e); process.exit(1) })
