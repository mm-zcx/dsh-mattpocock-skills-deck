// tests/verify-1530-generated-outputs-not-inputs.ts —— 生成器写出的源码必须带派生文件头且不入手动输入（#1530；阶段四适配 build-antigravity）
// 门禁归属: scripts/build-antigravity.mts
// 门禁归属: scripts/generate-time-config.mts
// 门禁归属: scripts/generate-prompt-config.mts
// 门禁归属: scripts/generate-locale-config.mts
// 门禁归属: scripts/generate-md-format-config.mts
// 门禁归属: scripts/generate-1586-capability-ledger.mts
//
// 要守的事（票 #1530 的根因）：构建中段会调用生成器现场写出几份「生成源码」到 src/ 之下。
// 若生成物缺少派生标记，工具链与人手容易把它当普通输入源码改写，导致下次构建覆盖或摘要漂移。
// 本门禁钉住四件事（DSH scripts/build.mts 与 build-cache.mts 已随阶段四退役，改为对齐 build-antigravity.mts）：
//   1. BUILD_PRODUCERS 登记表与 scripts/build-antigravity.mts 里真调用的生成器一一对应：新增生成器漏登记会红；
//   2. 盘上所有 scripts/generate-*.mts 都必须登记（构建源码生成器 / 独立源码生成器 / 非源码生成器）；
//   3. 每份生成物都能在盘上就位且满足生成器 --check；
//   4. 每份生成物文件头 300 字符带派生标记（AUTO-GENERATED / 人手不改 / DO NOT EDIT），且除账本外不入 git 源码跟踪。
//
// 用法: node --import ./scripts/ts-hook.mts tests/verify-1530-generated-outputs-not-inputs.ts

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const ROOT = path.resolve(__dirname, '..')
const DERIVED_HEADER_RE = /AUTO-GENERATED|人手不改|DO NOT EDIT/

function looksDerived(fileAbs: string): boolean {
  try {
    const fd = fs.openSync(fileAbs, 'r')
    try {
      const buf = Buffer.alloc(300)
      const n = fs.readSync(fd, buf, 0, 300, 0)
      return DERIVED_HEADER_RE.test(buf.toString('utf8', 0, n))
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return false
  }
}

let failed = false
let total = 0
const check = (ok: boolean, msg: string, detail?: string): void => {
  total += 1
  console.log((ok ? '  PASS ' : '  FAIL ') + msg + (ok || !detail ? '' : '（' + detail + '）'))
  if (!ok) failed = true
}

// ── 登记表：哪个生成器写出哪些源码。改生成器时同步这里（第 1 节会拿 BUILD_PRODUCERS 跟 build-antigravity.mts 对） ──
interface Producer {
  script: string
  files: string[]
}
const BUILD_PRODUCERS: Producer[] = [
  { script: 'scripts/generate-locale-config.mts', files: ['src/web/generated/locale-data.ts'] },
  { script: 'scripts/generate-prompt-config.mts', files: ['src/web/generated/prompt-data.ts'] },
  { script: 'scripts/generate-time-config.mts', files: ['src/shared/time-config/src/values.ts', 'src/shared/time-config/values.d.ts'] },
  { script: 'scripts/generate-md-format-config.mts', files: ['src/tracker/rooms/markdown/format/generated.ts'] },
]
const STANDALONE_PRODUCERS: Producer[] = [
  { script: 'scripts/generate-1586-capability-ledger.mts', files: ['src/shared/version-control/src/capability-ledger.ts'] },
]
const PRODUCERS: Producer[] = [...BUILD_PRODUCERS, ...STANDALONE_PRODUCERS]
const GENERATED_FILES: string[] = PRODUCERS.flatMap((p: Producer) => p.files)

console.log('生成器写出的源码带派生文件头且不入构建输入（#1530）')

// ── 第 1 节：BUILD_PRODUCERS 与 scripts/build-antigravity.mts 里调用的生成器一一对应 ──
const spawned = new Set<string>()
{
  const buildText = fs.readFileSync(path.join(ROOT, 'scripts', 'build-antigravity.mts'), 'utf8')
  const re = /runNodeScript\(['"](scripts\/generate-[a-z0-9-]+\.mts)['"]\)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(buildText)) !== null) spawned.add(m[1])
}
check(spawned.size > 0, '在 scripts/build-antigravity.mts 里认得出生成器调用（防止扫描规则失效后本门禁假绿）', '一条都没认到')
const buildRegisteredScripts = new Set<string>(BUILD_PRODUCERS.map((p: Producer) => p.script))
const registeredScripts = new Set<string>(PRODUCERS.map((p: Producer) => p.script))
for (const p of BUILD_PRODUCERS) {
  check(spawned.has(p.script), p.script + ' 确实由 scripts/build-antigravity.mts 在构建第一步调用', 'build-antigravity.mts 的调用清单里没有它')
}
for (const script of Array.from(spawned)) {
  check(buildRegisteredScripts.has(script), script + ' 写出的源码已登记在 BUILD_PRODUCERS 里（新增构建期生成器时要补登记）', '登记表里没有这个生成器')
}

// ── 第 2 节：生成物都在盘上；不在盘上时现场生成一次 ──
// 不写源码的生成器登记在这里并写明原因：scripts/ 下新加一个 generate-*.mts 却忘了登记时，
// 下面这段会红——否则将来冒出的第 6 份「没人管的产物」可能又落回构建输入（正是 #1530 的形状）。
const NOT_SOURCE_GENERATORS: Record<string, string> = {
  'scripts/generate-star-history-svg.mts': '写 docs/ 里的星标历史图，不进构建输入、也不是源码生成器',
}
{
  const onDisk: string[] = fs.readdirSync(path.join(ROOT, 'scripts'))
    .filter((name: string) => /^generate-.*\.mts$/.test(name))
    .map((name: string) => 'scripts/' + name)
  for (const script of onDisk) {
    check(
      registeredScripts.has(script) || script in NOT_SOURCE_GENERATORS,
      script + ' 已登记（要么在 PRODUCERS 里写明产物，要么在 NOT_SOURCE_GENERATORS 里写明不写源码）',
      '新增生成器没登记：写源码就补进 PRODUCERS，不写源码就登记到 NOT_SOURCE_GENERATORS 并写原因',
    )
  }
}
// 每份登记产物固定一条断言，暖盘与全新检出的断言数一样（将来开闸写死条数时不会因盘态来回判红）。
for (const p of PRODUCERS) {
  const missing = p.files.filter((rel: string) => !fs.existsSync(path.join(ROOT, rel)))
  let ok = missing.length === 0
  let detail = ''
  if (!ok) {
    const r: any = spawnSync(process.execPath, [path.join(ROOT, p.script)], { cwd: ROOT, encoding: 'utf8' })
    ok = r.status === 0
    if (!ok) detail = String(r.stdout || '').trim().split('\n').slice(0, 3).join(' / ') || String(r.stderr || '').trim().split('\n').slice(0, 3).join(' / ')
  }
  check(ok, p.files.join('、') + ' 在盘上（缺了就现场跑 ' + p.script + '）', detail)
}
const missingNow = GENERATED_FILES.filter((rel: string) => !fs.existsSync(path.join(ROOT, rel)))
check(missingNow.length === 0, '全部 ' + GENERATED_FILES.length + ' 份生成物都在盘上', '缺：' + missingNow.join('、'))
if (missingNow.length !== 0) {
  console.log('')
  console.log('生成物缺着，后面的断言判不可信，先看上面生成器为什么失败。')
  process.exit(1)
}

// ── 第 3 节：生成器 --check 全部通过，且配置生成的 src/ 源码不入 git 跟踪 ──
for (const p of PRODUCERS) {
  const r: any = spawnSync(process.execPath, [path.join(ROOT, p.script), '--check'], { cwd: ROOT, encoding: 'utf8' })
  check(
    r.status === 0,
    p.script + ' --check 通过（生成物与真源一致）',
    String(r.stderr || r.stdout || '').trim().split('\n')[0],
  )
}
const trackedOut = spawnSync('git', ['ls-files', ...BUILD_PRODUCERS.flatMap((p) => p.files)], { cwd: ROOT, encoding: 'utf8' })
const trackedBuildGen = String(trackedOut.stdout || '').trim().split(/\r?\n/).filter(Boolean)
check(
  trackedOut.status === 0 && trackedBuildGen.length === 0,
  '构建期生成物不入 git 源码跟踪（避免与 YAML 真源并存双写）',
  trackedBuildGen.join('、'),
)

// ── 第 4 节：判据认得出这些生成物（派生文件头在文件最前面） ──
for (const rel of GENERATED_FILES) {
  check(
    looksDerived(path.join(ROOT, rel)),
    rel + ' 带派生文件头（looksDerived() 认得）',
    '文件头 300 字符里没有 AUTO-GENERATED / 人手不改 / DO NOT EDIT；缺标记就会被当成输入',
  )
}

console.log('')
console.log(failed ? '失败 ' + total + ' 条断言' : '全部通过：' + total + ' 条断言')
process.exit(failed ? 1 : 0)