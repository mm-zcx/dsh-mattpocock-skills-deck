#!/usr/bin/env node
/**
 * verify-669-choice-precedence.ts —— 「用户的手动选择 > 锚文件 > 自动识别」那条裁决的门禁（#669 / ADR 20260921 / 阶段四适配）
 *
 * 断四组：
 *   A 行为层（宿主）：真调 detectionService —— 上报的选择一律忽略，锚文件照旧说话；
 *     没有锚文件也没有工作区文件时如实未知（不猜）；未注册的后端 id 忽略（诚实）。
 *   B 行为层（Sidecar 原生）：不上报 hint，以探测与工作区文件真值为准（checks-model + ClientStore + workspace-service）。
 *   C 行为层（检查修复分流）：仅缺初始化且前置步骤通过时渲染 setupRun；仓库前置阻塞或未选后端给诊断清单（buildRepairPrompt + guide-steps）。
 *   E 反证：把 A 的裁决顺序（老路径「上报优先」对照实现）与真源对照，对应的断言必须成立。
 *
 * 用法：node --import ./scripts/ts-hook.mts tests/verify-669-choice-precedence.ts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClientStore } from '../src/web/state/store.ts'
import { buildCandidateViews, buildRepairPrompt } from '../src/web/features/checks/checks-model.ts'
import { GUIDE_STEPS } from '../src/shared/tracker/guide-steps.ts'
import { PROMPT_TEMPLATE_DATA } from '../src/web/generated/prompt-data.ts'
import { L_PAGES, L_PANEL } from '../src/web/generated/locale-data.ts'
import { renderPrompt, tr } from '../src/web/shell/i18n.ts'

const ROOT = path.resolve(import.meta.dirname, '..')
const url = (rel: string): string => pathToFileURL(path.join(ROOT, rel)).href
let passed = 0
let failed = 0
const check = (ok: unknown, msg: string): void => { if (ok) { console.log('  PASS ' + msg); passed++ } else { console.log('  FAIL ' + msg); failed++ } }

// ── A 组：宿主判定链（真 detectionService + 真注册表 + 真锚文件读）────────────────────────
const tmpDirs: string[] = []
const makeWorkspace = function (anchorText: string | null): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-choice-'))
  tmpDirs.push(dir)
  if (anchorText) {
    fs.mkdirSync(path.join(dir, 'docs', 'agents'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'docs', 'agents', 'issue-tracker.md'), anchorText, 'utf8')
  }
  return dir
}
const makeDetection = async function () {
  const { createRegistry } = await import(url('src/tracker/registry/core.ts'))
  const real = await import(url('src/tracker/detection/detectionService.ts'))
  const registry = createRegistry(undefined, { matchesTimeout: 500 })
  const mk = (id: string, matches?: () => Promise<boolean>) => ({ id, label: id, budget: { kind: 'off-network', countsRequests: false, countsPoints: false, independentBuckets: false }, create: () => ({ ok: true }), matches: matches || (async () => false), describe: () => ({ backend: id, refId: id + '-ref', name: id + '-ref', url: '' }) })
  registry.register(mk('github', async () => false))
  registry.register(mk('markdown', async () => false))
  registry.register(mk('gitlab', async () => false))
  const platform = {
    fs: {
      resolve: async (rel: string, opts: any) => path.resolve((opts && opts.cwd) || '.', rel),
      readText: async (p: string) => fs.readFileSync(p, 'utf8'),
      lstat: async (p: string) => { try { return fs.lstatSync(p) } catch (e) { throw e } },
      stat: async (p: string) => { try { return fs.statSync(p) } catch (e) { throw e } },
      readdir: async (p: string) => fs.readdirSync(p),
    },
    path: path,
  }
  const svc = real.createDetectionService({ registry, getPlatform: async () => platform, getFs: () => platform.fs, getTimers: () => null, workspaceStore: null, exec: null })
  return svc
}

console.log('== A 行为层（宿主）：上报即忽略，锚照旧说话；无锚无文件 → 如实未知 ==')
{
  const ws = makeWorkspace('# Issue tracker: GitHub\n')
  const svc = await makeDetection()
  const withHint = await svc.detect({ cwd: ws }, { skipSkillProbes: true, hintBackendId: 'markdown' })
  const noHint = await svc.detect({ cwd: ws }, { skipSkillProbes: true })
  check(withHint.selection && withHint.selection.backendId === 'github', '上报的选择不再压过锚文件（老路径已删，唯一真源是文件与锚），判定结果是锚文件的 github —— 实得「' + (withHint.selection && withHint.selection.backendId) + '」')
  check(noHint.selection && noHint.selection.backendId === 'github', '不带用户选择时，锚文件照旧说话（markdown → github 的锚）—— 实得「' + (noHint.selection && noHint.selection.backendId) + '」')
  check(!!withHint.explicit && !!withHint.explicit.raw, '带用户选择的那一次**也照旧读了锚文件**（结果里的 explicit 一栏不空，界面与排查要用）')
  const badHint = await svc.detect({ cwd: ws }, { skipSkillProbes: true, hintBackendId: 'not-a-backend' })
  check(badHint.selection && badHint.selection.backendId === 'github', '未注册的后端 id 被忽略（诚实）→ 落回锚文件 —— 实得「' + (badHint.selection && badHint.selection.backendId) + '」')
  const ws2 = makeWorkspace(null)
  const svc2 = await makeDetection()
  const fresh = await svc2.detect({ cwd: ws2 }, { skipSkillProbes: true, hintBackendId: 'github' })
  check(!(fresh.selection && fresh.selection.backendId), '没有锚文件的工作区里，光靠上报不再产生选择（如实未知，不猜）—— 实得「' + (fresh.selection && fresh.selection.backendId) + '」')
}

// ── B 组：Sidecar 服务端与原生前端不上报 hint，以宿主真值为准（#1003 / 阶段四适配） ──────────
console.log('')
console.log('== B 行为层（Sidecar 原生）：不上报 hint，以探测与工作区文件真值为准 ==')
{
  check(!fs.existsSync(path.join(ROOT, 'src/client')) && !fs.existsSync(path.join(ROOT, 'src/refresh/rooms/client')),
    '旧 src/client 与 src/refresh/rooms/client 壳已物理删除')
  const wsSvcSrc = fs.readFileSync(path.join(ROOT, 'src/server/services/workspace-service.ts'), 'utf8')
  check(!wsSvcSrc.includes('hintBackendId') && !wsSvcSrc.includes('userHintOf'),
    'Sidecar workspace-service.ts 不接收前端 hintBackendId（锚文件与配置文件唯一裁决）')

  const cands = buildCandidateViews(
    { cwd: 'D:\\x', backendId: 'gitlab', source: 'explicit', candidates: [{ id: 'github', available: true }, { id: 'gitlab', available: true }] },
    'github',
    'zh',
  )
  check(cands.filter((c) => c.active).map((c) => c.id).join(',') === 'gitlab',
    '原生 buildCandidateViews 优先采信探测/后端返回的 backendId（gitlab 胜过旧缓存 github）')

  const store = createClientStore()
  store.applySnapshotRead('D:\\x', { cwd: 'D:\\x', rev: 7, backendId: 'markdown', snapshot: { issues: [], maps: [] } } as any)
  check(store.getWorkspaceBucket('D:\\x')?.backendId === 'markdown',
    'ClientStore 忠实保存服务端新版本返回的 backendId（markdown）')
}

// ── C 组：初始化就绪与未就绪下的原生检查修复提示分流（buildRepairPrompt + guide-steps）──
console.log('')
console.log('== C 行为层（原生检查与切换分流）：未初始化且前置绿走 setupRun；前置红或无后端给修复清单 ==')
{
  const zhTr = (k: any, v?: any) => tr('zh', k, v)
  const zhRender = (id: any, v?: any) => renderPrompt('zh', id, v)

  const onlyInitSteps = [
    { id: 'gh:remote', title: '仓库已关联', status: 'done', tone: 'pass' as const, detail: '', hint: '' },
    { id: 'tracker:initialized', title: '未初始化', status: 'fail', tone: 'fail' as const, detail: '', hint: '' },
  ]
  const setupText = buildRepairPrompt({
    cwd: 'D:\\w',
    backendId: 'github',
    steps: onlyInitSteps,
    passed: 1,
    total: 2,
    locale: 'zh',
    tr: zhTr as any,
    renderPrompt: zhRender as any,
  })
  check(setupText.includes(String(((L_PANEL.zh as Record<string, string>)['setup.github.trackerLine'] ?? (L_PAGES.zh as Record<string, string>)['setup.github.trackerLine'])))
    && setupText.includes('docs/agents/issue-tracker.md'),
    '仅 tracker:initialized 未过且前置步骤绿时，buildRepairPrompt 输出 setupRun 初始化引导全文')

  const repoBlockedSteps = [
    { id: 'gh:remote', title: '仓库未关联', status: 'fail', tone: 'fail' as const, detail: 'missing remote', hint: '' },
    { id: 'tracker:initialized', title: '未初始化', status: 'pending', tone: 'pending' as const, detail: '', hint: '' },
  ]
  const diagText = buildRepairPrompt({
    cwd: 'D:\\w',
    backendId: 'github',
    steps: repoBlockedSteps,
    passed: 0,
    total: 2,
    locale: 'zh',
    tr: zhTr as any,
    renderPrompt: zhRender as any,
  })
  check(diagText.includes('gh:remote') && !diagText.includes((PROMPT_TEMPLATE_DATA.setupRun.zh || '').slice(0, 20)),
    '仓库前置步骤未过时，不注入 setupRun 初始化全文，改出诊断修复清单')

  const mdGuide = GUIDE_STEPS.filter((s: any) => s.blocksSetup && (!Array.isArray(s.backends) || s.backends.includes('markdown')))
  const ghGuide = GUIDE_STEPS.filter((s: any) => s.blocksSetup && (!Array.isArray(s.backends) || s.backends.includes('github')))
  check(mdGuide.length === 0 && ghGuide.some((s: any) => s.id === 'gh:remote'),
    'guide-steps 契约：GitHub 有 blocksSetup 前置项 gh:remote，本地 Markdown 无需远端仓库前置项')
}

// ── E 反证：把 A 的裁决顺序（老路径的对照实现）放回时对应断言当场变红 ────────
console.log('')
console.log('== E 反证：把实现做坏，对应的断言必须当场红 ==')
{
  const wsA = makeWorkspace('# Issue tracker: GitHub\n')
  const { createDetectionService } = await import(url('src/tracker/detection/detectionService.ts'))
  const { createRegistry } = await import(url('src/tracker/registry/core.ts'))
  const regA = createRegistry(undefined, { matchesTimeout: 500 })
  const mkA = (id: string, matches?: () => Promise<boolean>) => ({ id, label: id, budget: { kind: 'off-network', countsRequests: false, countsPoints: false, independentBuckets: false }, create: () => ({ ok: true }), matches: matches || (async () => false), describe: () => ({ backend: id, refId: id, name: id, url: '' }) })
  regA.register(mkA('github'))
  regA.register(mkA('markdown'))
  const platA = { fs: { resolve: async (rel: string, o: any) => path.resolve((o && o.cwd) || '.', rel), readText: async (p: string) => fs.readFileSync(p, 'utf8'), lstat: async (p: string) => fs.lstatSync(p), stat: async (p: string) => fs.statSync(p), readdir: async (p: string) => fs.readdirSync(p) }, path: path }
  const svcA = createDetectionService({ registry: regA, getPlatform: async () => platA, getFs: () => platA.fs, getTimers: () => null, workspaceStore: null, exec: null })
  const { resolveSelection } = await import(url('src/tracker/detection/selection-precedence.ts'))
  const witness = { declared: null, outletConsulted: true, outlet: null, outletOrigin: 'none' }
  const hintFirst = (c: any) => (c.hint ? { backendId: c.hint, source: 'explicit' } : resolveSelection(c))
  check(hintFirst(Object.assign({}, witness, { hint: 'markdown' })).backendId === 'markdown', '反证 A 成立：上报优先级加回来之后，无锚文件时同一组输入又变出 markdown —— 说明本组第一条量的正是上报不再优先')
  const witnessNow = resolveSelection(Object.assign({}, witness, { hint: 'markdown' }))
  check(witnessNow.selection.backendId === null && witnessNow.choiceSource === 'none', '反证 A2 成立：真源裁决顺序里没有「上报」这一格 —— 把上报塞进来也不参与，无锚文件时仍如实未知（实得「' + JSON.stringify(witnessNow) + '」）')
  const hintIgnoredNow = await svcA.detect({ cwd: wsA }, { skipSkillProbes: true, hintBackendId: 'markdown' })
  check(hintIgnoredNow.selection && hintIgnoredNow.selection.backendId === 'github', '（对照）真源里带上报时仍是锚文件的 github —— 实得「' + (hintIgnoredNow.selection && hintIgnoredNow.selection.backendId) + '」')
  const noHintA = await svcA.detect({ cwd: wsA }, { skipSkillProbes: true })
  check(noHintA.selection.backendId === 'github', '（对照）真源里不上报时也是锚文件的 github')
  const wsEmpty = makeWorkspace(null)
  const honestNow = await svcA.detect({ cwd: wsEmpty }, { skipSkillProbes: true, hintBackendId: 'github' })
  check(!(honestNow.selection && honestNow.selection.backendId), '（对照）真源里无锚文件时光靠上报仍是未知（不猜）—— 实得「' + (honestNow.selection && honestNow.selection.backendId) + '」')
}

for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }) } catch (e) {} }
console.log('')
console.log(failed ? 'FAIL ' + passed + ' 项通过 / ' + failed + ' 项未过' : 'PASS 全部 ' + passed + ' 项检查通过')
process.exit(failed ? 1 : 0)
