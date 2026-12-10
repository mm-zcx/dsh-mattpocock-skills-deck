// verify-labels-sync.ts — #188 / #1342 单源标签清单门禁：
//   ①真源与约定表逐字相等（名字、颜色、描述三项都比，不只比名字）；
//   ②名单派生与补全判定同源同序；
//   ③客户端（NoRepoCard）只许消费拼进闭包的单源，不许再手抄第二份。
// 用法: node --import ./scripts/ts-hook.mts tests/verify-labels-sync.ts
//
// 为什么改成取真源来比：#1342 之前这里的期望名单是手写十行、只比名字不卡颜色与描述，
// 真源里把某个颜色改错也照样全绿。现在期望表仍留在门禁里（门禁就是约定本身），但比对对象不再是
// 从源码文本里抠出来的名字，而是 require 进来、客户端真会消费的那份数据。
const fs = require('fs')
const path = require('path')
// #1253：NoRepoCard 已转 TypeScript，判据里有「注释写着 Markdown 跳过」这类只存在于源码的形状，
// 所以真源一律经 sourceText 取（同名 .js 是 esbuild 产物，注释会被剥掉）。
const { sourceText } = require('./lib/source-text.ts')
let failed=false
const check=(ok,msg)=>{ console.log((ok?'  PASS ':'  FAIL ')+msg); if(!ok) failed=true }

const ROOT = path.resolve(__dirname, '..')
const sharedPath = path.join(ROOT, 'src/tracker/contract/canonical-labels.ts')
const namesPath = path.join(ROOT, 'src/tracker/label-names.ts')

// 0) 两份真源都在，并且能按普通模块取到值（测试钩子把 .js 指到同名 .ts，取到的就是源码本身）。
check(fs.existsSync(sharedPath), 'src/tracker/contract/canonical-labels.ts 存在（标签清单真源）')
check(fs.existsSync(namesPath), 'src/tracker/label-names.ts 存在（名单与补全判定的实现）')
let CANONICAL_LABELS: any[] = []
let CANONICAL_LABEL_NAMES: any[] = []
let missingCanonicalLabels: any = null
try { CANONICAL_LABELS = require('../src/tracker/contract/canonical-labels.js').CANONICAL_LABELS } catch (e: any) { console.log('        取真源失败：' + e.message) }
try {
  const namesMod: any = require('../src/tracker/label-names.js')
  CANONICAL_LABEL_NAMES = namesMod.CANONICAL_LABEL_NAMES
  missingCanonicalLabels = namesMod.missingCanonicalLabels
} catch (e: any) { console.log('        取派生实现失败：' + e.message) }
check(Array.isArray(CANONICAL_LABELS) && CANONICAL_LABELS.length === 10, `真源清单 10 条（实 ${Array.isArray(CANONICAL_LABELS) ? CANONICAL_LABELS.length : '取不到'}）`)
check(Array.isArray(CANONICAL_LABEL_NAMES) && CANONICAL_LABEL_NAMES.length === 10, `派生名单 10 条（实 ${Array.isArray(CANONICAL_LABEL_NAMES) ? CANONICAL_LABEL_NAMES.length : '取不到'}）`)
check(typeof missingCanonicalLabels === 'function', '补全判定 missingCanonicalLabels 可取到')

// 1) 真源逐字比对：名字、颜色、描述三项与约定完全一致。约定是给上游 GitHub 用的公开数据
//    （来源：gh api repos/FeatherHunter/dsh-mattpocock-skills-deck/labels 19 条中 10 核心，2026-08-26 实测）。
//    门禁里这份是约定本身，真源是它的唯一实现：任何一项写错都要这里变红。
const EXPECTED = [
  { name: 'bug', color: 'd73a4a', description: "Something isn't working" },
  { name: 'needs-triage', color: 'fbca04', description: 'Maintainer needs to evaluate this issue (unexamined, awaiting diagnosis)' },
  { name: 'needs-info', color: '5319e7', description: 'Waiting on reporter for more information' },
  { name: 'ready-for-agent', color: '0e8a16', description: 'Fully specified, ready for an AFK agent to implement' },
  { name: 'ready-for-human', color: 'b60205', description: 'Requires human implementation' },
  { name: 'wayfinder:grilling', color: '9D7CD8', description: "Open decision/discussion ticket (wayfinder grilling type) — drives the deck's discuss action" },
  { name: 'wayfinder:map', color: '8b5cf6', description: 'The map issue (wayfinder) — owns Notes/Decisions so far/Fog' },
  { name: 'wayfinder:prototype', color: 'f59e0b', description: 'Prototype ticket (wayfinder)' },
  { name: 'wayfinder:research', color: '0ea5e9', description: 'Research ticket (wayfinder)' },
  { name: 'wayfinder:task', color: '10b981', description: 'Task ticket (wayfinder)' },
]
check(CANONICAL_LABELS.length === EXPECTED.length, `真源条目数与约定一致（约定 ${EXPECTED.length}，实 ${CANONICAL_LABELS.length}）`)
EXPECTED.forEach((want, i) => {
  const got = CANONICAL_LABELS[i] || {}
  const same = got.name === want.name && got.color === want.color && got.description === want.description
  check(same, `第 ${i + 1} 条名/色/描述逐字相等：${want.name}`)
  if (!same) console.log(`        约定 ${JSON.stringify(want)}\n        真源 ${JSON.stringify({ name: got.name, color: got.color, description: got.description })}`)
  check(Object.keys(got).sort().join(',') === 'color,description,name', `第 ${i + 1} 条只带 name/color/description 三个字段`)
})
const truthNames: string[] = CANONICAL_LABELS.map((l: any) => l.name)
check(new Set(truthNames).size === truthNames.length, '真源名称唯一')
check(new Set(truthNames.map((s: string) => s.toLowerCase())).size === truthNames.length, '真源名称大小写不敏感唯一')

// 2) 派生查询同源同序：客户端拼进闭包的就是这两份，不许各自维护一套名字。
check(CANONICAL_LABEL_NAMES.length === truthNames.length && truthNames.every((n: string, i: number) => CANONICAL_LABEL_NAMES[i] === n),
  'CANONICAL_LABEL_NAMES 与 CANONICAL_LABELS 的名字同源同序')
if (typeof missingCanonicalLabels === 'function') {
  check(JSON.stringify(missingCanonicalLabels([])) === JSON.stringify(truthNames), 'missingCanonicalLabels([]) 返回全部名字（与真源同序）')
  check(JSON.stringify(missingCanonicalLabels(['BUG', ' needs-triage '])) === JSON.stringify(truthNames.filter((n: string) => n !== 'bug' && n !== 'needs-triage')),
    'missingCanonicalLabels 大小写不敏感、去首尾空白后求差')
}

// 3) 上游 19 名（同一来源的上游事实）：这份与真源是两份独立数据，故意各写一份。
//    它是「上游有哪些标签」的实测记录，真源是「我们把这 10 个当核心」的约定；抄成同一份就没有比对意义。
const upstream19 = ['accessibility','bug','documentation','duplicate','enhancement','good first issue','help wanted','invalid','needs-info','needs-triage','question','ready-for-agent','ready-for-human','wayfinder:grilling','wayfinder:map','wayfinder:prototype','wayfinder:research','wayfinder:task','wontfix']
const upstreamSet = new Set(upstream19.map((s: string) => s.toLowerCase()))
const notSubset: string[] = truthNames.filter((n: string) => !upstreamSet.has(n.toLowerCase()))
check(notSubset.length === 0, `真源的 ${truthNames.length} 个名字都是上游 19 的子集（不是的：${notSubset.join(', ') || '无'}）`)

// 4) 消费侧与原生 Sidecar 前端（阶段四）：旧 DSH NoRepoCard 与 src/client/ 已退役，前端/后端都不许手抄第二份核心标签清单。
check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 DSH src/client/ 已退役（含旧 NoRepoCard）')
const checksFiles = ['src/web/features/checks/index.tsx', 'src/web/features/checks/BackendSelectorSection.tsx', 'src/web/features/checks/CheckChainSection.tsx', 'src/web/features/checks/checks-model.ts', 'src/web/features/board/LabelColorsDrawer.tsx']
const webLabelsConsumersTxt = checksFiles.map((rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')).join('\n')
check(webLabelsConsumersTxt.length > 0, '原生 Sidecar checks/label-colors 前端真源可读')
check(!webLabelsConsumersTxt.includes('CANONICAL_LABELS_188') && !webLabelsConsumersTxt.includes('missingLabels188'),
  '旧的第二份名单与帮手未出现在原生前端源码中（CANONICAL_LABELS_188 / missingLabels188 已清理）')
const quoted = (n: string) => new RegExp('["\']' + n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '["\']')
const literalCopy: string[] = truthNames.filter((n: string) => quoted(n).test(fs.readFileSync(path.join(ROOT, 'src/web/features/checks/checks-model.ts'), 'utf8')))
check(literalCopy.length === 0, `checks-model 源码不再硬编码核心标签名字字面量（实得：${literalCopy.join(', ') || '无'}）`)

const giteaLabelsPath = path.join(ROOT, 'src/tracker/rooms/gitea/labels/shared.ts')
const giteaLabelsTxt = fs.existsSync(giteaLabelsPath) ? fs.readFileSync(giteaLabelsPath, 'utf8') : ''
check(giteaLabelsTxt.includes('CANONICAL_LABELS'), 'gitea 标签模块从 shared/contract 单源导入 CANONICAL_LABELS')

// 5) PROMPTS.ensureLabels 双语 + 源码真源（阶段四：仅检查原生 Sidecar 词表与后端模块）
const webLocaleTxt = sourceText('src/web/generated/locale-data.ts')
check(webLocaleTxt.includes('panel.labelsStepTitle') && webLocaleTxt.includes('panel.labelsStepAction'), 'web 词表含 labelsStepTitle / labelsStepAction')
const ghModPath = path.join(ROOT, 'src/tracker/rooms/github/room/index.ts')
let ghTxt=''; try{ ghTxt=fs.readFileSync(ghModPath,'utf8') }catch(e){}
check(ghTxt.includes('CANONICAL_LABELS.map'), 'github 后端模块从 shared 单源动态拼装名单')
check(ghTxt.includes('ensureLabels'), 'github 后端模块声明 ensureLabels 双语数据')
const ensureBlock = (function(){ const i = ghTxt.indexOf('ensureLabels:'); return i<0 ? '' : ghTxt.slice(i, i + 3000) })()
check(/zh:\s*'/.test(ensureBlock) && /en:\s*'/.test(ensureBlock), 'ensureLabels 声明 zh/en 两个语言字段')
check(ensureBlock.includes('names.length') && ensureBlock.includes('zhNames') && ensureBlock.includes('enNames'), '双侧文案都用单源名单（长度与名字都来自 CANONICAL_LABELS）')
const canonicalTruthSrc = fs.readFileSync(sharedPath, 'utf8')
const statesTruthSrc = fs.readFileSync(path.join(ROOT, 'src/tracker/contract/triage-states.ts'), 'utf8')
truthNames.forEach((n: string) => {
  check(quoted(n).test(canonicalTruthSrc + '\n' + statesTruthSrc), `真源声明含名字字面量 ${n}`)
})

// 6) 原生前端 checks 检查链按能力/步骤模型驱动（无硬编码旧标签 Modal 或常驻 warn 样式）
check(!webLabelsConsumersTxt.includes('dsws-labels-modal') && !webLabelsConsumersTxt.includes('wf.status'),
  '原生 checks/label-colors 源码不再保留旧 DSH dsws-labels-modal 或 wf.status')

// 7) 合约真源一致性（替代已退役 package/tracker/contract/*）
{
  const stateNames = new Map()
  const reState = /const\s+([A-Za-z_$][\w$]*)\s*=\s*['"]([^'"]+)['"]/g
  let ms
  while((ms=reState.exec(statesTruthSrc))!==null) stateNames.set(ms[1], ms[2])
  const pkgNames: string[]=[]; const re2=/name:\s*(?:['"]([^'"]+)['"]|([A-Za-z_$][\w$]*))/g; let m2
  while((m2=re2.exec(canonicalTruthSrc))!==null){
    const lit = m2[1] !== undefined ? m2[1] : stateNames.get(m2[2])
    if(lit !== undefined) pkgNames.push(lit)
  }
  check(pkgNames.length === truthNames.length && truthNames.every((n: string)=>pkgNames.indexOf(n)>=0), `真源常量与 CANONICAL_LABELS 10 条名字一一对应（实得 ${pkgNames.length} 个）`)
}

if(failed){ console.log('\n存在失败'); process.exit(1)}
console.log('\n全部通过 · #188/#1342 单源标签清单')
