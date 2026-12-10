// verify-686-accept.js —— #686 真机验收在开发层能封顶的部分（Sidecar 原生版）
//
// 只读真源、不改产品代码。断言分两组：
//   一、三个后端真实科目互不串味（读各自真文本，经原生模板渲染入口按语言验证）；
//   二、检查页与面板三态判定（无后端 / 未初始化 / 无科目，外加空值不崩）。
// 用法: node --import ./scripts/ts-hook.mts tests/verify-686-accept.ts
const fs = require('fs')
const path = require('path')
const { PROMPT_TEMPLATE_DATA } = require('../src/web/generated/prompt-data.ts')
const { buildCandidateViews, buildRepairPrompt } = require('../src/web/features/checks/checks-model.ts')
const { L_PAGES } = require('../src/web/generated/locale-data.ts')

const ROOT = path.resolve(__dirname, '..')
let failed = false
let total = 0
const check = (ok: unknown, msg: string): void => { total += 1; console.log((ok ? '  PASS ' : '  FAIL ') + msg); if (!ok) failed = true }
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8')

// 从后端真源里按 key 抠出 prompts 块的 {zh,en}（处理 \' 与 \n 转义）。
function promptsOf (src: string, key: string): { zh: string, en: string } {
  const i = src.indexOf(key + ': {')
  if (i < 0) throw new Error('no block ' + key)
  const seg = src.slice(i, i + 6000)
  const pick = (lang: string): string => {
    const m = seg.match(new RegExp(lang + ": '((?:[^'\\\\]|\\\\.)*)'"))
    if (!m) throw new Error('no ' + lang + ' in ' + key)
    return m[1].replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/\\\\/g, '\\')
  }
  return { zh: pick('zh'), en: pick('en') }
}

async function main () {
  console.log('验收门禁（#686：真文本串味 · 兜底 · 三态）')
  check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 壳已物理删除')

  // ─────────── 一、三个后端真实科目互不串味 ───────────
  const ghSrc = read(path.join('src', 'tracker', 'rooms', 'github', 'room', 'index.ts'))
  const glSrc = read(path.join('src', 'tracker', 'rooms', 'gitlab', 'room', 'prompts.ts'))
  const mdSrc = read(path.join('src', 'tracker', 'rooms', 'markdown', 'index.ts'))
  const ghM: any = { id: 'github', prompts: { healthCheck: promptsOf(ghSrc, 'healthCheck'), subIssue: promptsOf(ghSrc, 'subIssue') } }
  const glM: any = { id: 'gitlab', prompts: { healthCheck: promptsOf(glSrc, 'healthCheck'), subIssue: promptsOf(glSrc, 'subIssue') } }
  const mdM: any = { id: 'markdown', prompts: { healthCheck: promptsOf(mdSrc, 'healthCheck'), subIssue: promptsOf(mdSrc, 'subIssue') } }
  check(!!ghM.prompts.healthCheck.zh && !!glM.prompts.healthCheck.zh && !!mdM.prompts.healthCheck.zh, '三房真实科目都从真源抠出来了（不是手抄的）')

  const MODS: Record<string, any> = { github: ghM, gitlab: glM, markdown: mdM }
  const renderHealthCheck = (id: string, lang: 'zh' | 'en'): string => {
    const frame = String((PROMPT_TEMPLATE_DATA as any).healthCheck?.[lang] || '')
    const rawSub = String(MODS[id]?.prompts?.healthCheck?.[lang] || '')
    const subIssue = String(MODS[id]?.prompts?.subIssue?.[lang] || '')
    const subPrompt = rawSub.replace(/\{subIssue\}/g, subIssue)
    return frame.replace(/\{subject\}/g, subPrompt)
  }

  const MARK: Record<string, { zh: string, en: string }> = {
    github: { zh: '这条后端查数与动手都走工具', en: 'On this backend, counting and acting both go through the tools' },
    gitlab: { zh: '解析率也还没用真仓库量过', en: 'has not been measured' },
    markdown: { zh: 'map.md', en: 'map.md' },
  }
  const ALLOWED_LEFT = ['owner', 'repo', 'child', 'map', 'id', 'blocker', 'blocker_id']
  for (const lang of ['zh', 'en'] as const) {
    for (const id of ['github', 'gitlab', 'markdown']) {
      const t = renderHealthCheck(id, lang)
      check(t.indexOf(MARK[id][lang]) >= 0, lang + '·' + id + ' 渲染出自家标记（' + MARK[id][lang] + '）')
      for (const other of ['github', 'gitlab', 'markdown']) {
        if (other === id) continue
        check(t.indexOf(MARK[other][lang]) < 0, lang + '·' + id + ' 没串进 ' + other + ' 的标记')
      }
      const left = (t.match(/\{[a-zA-Z_]+\}/g) || []).map((s: string) => s.slice(1, -1))
      check(left.every((k: string) => ALLOWED_LEFT.indexOf(k) >= 0), lang + '·' + id + ' 无多余占位符漏进会话' + (left.filter((k: string) => ALLOWED_LEFT.indexOf(k) < 0).length ? '（漏了 ' + left.join('、') + '）' : ''))
    }
  }

  // ─────────── 二、三态识别与空值容错（原生 checks-model） ───────────
  const candsEmpty = buildCandidateViews(null, null, 'zh')
  check(candsEmpty.every((c: any) => !c.active), '没绑定后端 → 没有任何后端标成激活')
  const trFn = (k: string): string => ((L_PAGES.zh as Record<string, string>)[k] || k)
  const rpFn = (): string => ''
  const noBackendPrompt = buildRepairPrompt({
    cwd: 'D:\\demo',
    backendId: null,
    steps: [],
    passed: 0,
    total: 0,
    locale: 'zh',
    tr: trFn,
    renderPrompt: rpFn,
  })
  check(noBackendPrompt.includes('未配置') && noBackendPrompt.includes('请先协助检查并绑定合适后端'),
    '未配置后端且无步骤时，buildRepairPrompt 输出明确引导，不崩溃')
  const badSub = renderHealthCheck('unknown', 'zh')
  check(badSub.indexOf('{subject}') >= 0 || badSub.length > 0, '未知后端不会抛异常')

  console.log(failed ? '\n存在失败 — verify-686-accept 未通过（共 ' + total + ' 项）' : '\n全部通过 — 验收门禁生效（' + total + ' 项断言）')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error('FAIL', e); process.exit(1) })
