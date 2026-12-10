#!/usr/bin/env node
// tests/verify-issue529-checks-i18n.ts — #529 回归守卫：语言切换后环境检查面板即时重取与双语重译
// 阶段四适配：改为检验原生 Sidecar 检查页 ChecksFeature + checks-model + checks-skills-service（零旧 src/client）。
// 用法：node --import ./scripts/ts-hook.mts tests/verify-issue529-checks-i18n.ts（在插件根目录；无需网络）
import * as fs from 'node:fs'
import * as path from 'node:path'
import { tr } from '../src/web/shell/i18n.ts'
import { normalizeCheckItems } from '../src/web/features/checks/checks-model.ts'

const root = path.resolve(import.meta.dirname, '..')

let failed = false
let passed = 0
const check = function (cond: unknown, name: string) {
  if (cond) { passed++; console.log('  PASS', name) }
  else { failed = true; console.log('  FAIL', name) }
}
const read = function (f: string) { return fs.readFileSync(path.join(root, f), 'utf8') }

check(!fs.existsSync(path.join(root, 'src/client')), '旧 src/client 目录已物理删除')

// 1) 原生 ChecksFeature 的 loadChecksList 显式依赖 locale，并向 /api/v1/checks.list 透传 lang: locale；
//    useEffect 依赖 loadChecksList，从而在切换语言时即时重取环境检查链。
const checksFeatureSrc = read('src/web/features/checks/index.tsx')
check(/\/api\/v1\/checks\.list'[\s\S]{0,120}lang:\s*locale/.test(checksFeatureSrc),
  'ChecksFeature 向 /api/v1/checks.list 透传当前 locale（lang: locale）')
check(/loadChecksList\s*=\s*React\.useCallback[\s\S]*?\[activeCwd,\s*api,\s*locale,\s*store\]/.test(checksFeatureSrc),
  'loadChecksList 回调依赖数组含 locale，切语言立即生成新回调')
check(/React\.useEffect\(\(\)\s*=>\s*\{[\s\S]*?loadChecksList\(\)[\s\S]*?\},\s*\[activeCwd,\s*loadChecksList,\s*loadDetect\]\)/.test(checksFeatureSrc),
  'ChecksFeature useEffect 监听 loadChecksList，切语言立即触发重取')

// 2) ChecksSkillsService 把 req.lang 透传给后端 checks.handleChain
const svcSrc = read('src/server/services/checks-skills-service.ts')
check(/handleChain\(\{[\s\S]{0,160}lang:\s*req\.lang/.test(svcSrc),
  'ChecksSkillsService 将 req.lang 透传给 checks.handleChain')

// 3) checks-model normalizeCheckItems 根据当前 tr 词表即时输出中文 / 英文标题（不锁死单语旧快照）
const trOf = (lang: 'zh' | 'en') => (key: string): string => tr(lang, key)
const rawSteps = [
  { id: 'env:home', status: 'done' },
  { id: 'tracker:initialized', status: 'fail' },
]
const zhSteps = normalizeCheckItems(rawSteps, trOf('zh'))
const enSteps = normalizeCheckItems(rawSteps, trOf('en'))
check(zhSteps.length === 2 && enSteps.length === 2, '中英两次归一化都完整输出 2 条步骤')
check(zhSteps[0].title !== enSteps[0].title && zhSteps[1].title !== enSteps[1].title,
  '同一份步骤数据在中文与英文词表下渲染出不同语言标题（' + zhSteps[1].title + ' vs ' + enSteps[1].title + '）')
check(!/[\u4e00-\u9fff]/.test(enSteps[0].title) && !/[\u4e00-\u9fff]/.test(enSteps[1].title),
  '切到英文后步骤标题不残留中文（' + JSON.stringify(enSteps.map((s) => s.title)) + '）')

console.log(failed ? '\n[issue529-checks-i18n] FAIL (' + passed + ' passed)' : '\n全部通过 · 环境检查语言切换即时重取门禁生效 (' + passed + ')')
process.exit(failed ? 1 : 0)
