/*
 * verify-rest-fallback-reason.ts — 降级横幅「按原因选句」的门禁（#734）
 * 用法: 在插件根目录执行 node tests/verify-rest-fallback-reason.ts
 *
 * 写法说明：本文件是 CommonJS 写法的 TypeScript（用 require 与 __dirname，不写 import 语句），
 * Node 自己剥离类型就能执行，不需要装载钩子。这正是全仓最终只留 TypeScript 的路径：
 * 测试按单元改名成 .ts，行为一行不变，旧语言棘轮跟着缩一条（见 AGENTS.md「TypeScript 优先」）。
 *
 * 这一条盯的是 #734 的硬规矩：不真耗尽，不许说「耗尽」。
 * 面板新链路里任何 GraphQL 失败都会掉到 REST 并回 `fallback:'rest'`，而横幅的判据
 * （snapshot.js 的 `fallback === 'rest'`）根本不是配额检查 —— 所以它会在账号还剩
 * 4983 点时照样说「配额已耗尽」。旧判据 isRateLimitError 更是裸 403 也算限流。
 *
 * 修法（判据 → 原因 → 文案 → 门禁）：
 *   原因住在宿主侧：快照除 fallback / fallbackAt 之外再带 fallbackReason，
 *   取值 quota（真配额耗尽）/ other（其它原因走了 REST）/ 未知=null（判不出来）；
 *   界面只读：只有 quota 才说「配额已耗尽」，other 与未知一律说中性那句，
 *   中性句里一个字不许提配额。旧判据与额度常量一处不动。
 *
 * 反证：造一个非配额的 403（权限类，不带限流文案）→ 那句话里不许出现「配额」二字；
 *   把选句改坏（例如所有原因都说配额句）→ 本门禁当场变红。
 */
const fs = require('fs')
const path = require('path')
const { sourceText } = require('./lib/source-text.ts')
const { L_FLOW, L_PAGES, L_WORD } = require('../src/web/generated/locale-data.ts')
const ROOT = path.join(__dirname, '..')
let failed = false
const check = function (cond, msg) {
  if (cond) console.log('PASS ' + msg)
  else { failed = true; console.log('FAIL ' + msg) }
  return !!cond
}

// ── 一、原因分类：限流与非配额 403 分得开 ──
// 直接引真源模块，不再读文本求值。说明符写显式 .ts：这份真源今天只有 import type（加载时会被剥掉），
// 所以人手裸跑、链上挂钩子跑，两种跑法都能跑。哪天它长出运行时 import 或值导出以外的语法，
// 就把说明符改回 .js —— 本门禁已在 package.json 的 verify 链上，链会自动挂 scripts/ts-hook.mts
// （docs/agents/verification.md 第三节）；那时人手裸跑要自己加 --import ./scripts/ts-hook.mts。
let pick = null
try {
  pick = require('../src/tracker/rooms/github/routing/fallback-reason.ts').pickFallbackReason
} catch (e) {
  console.log('FAIL 引真源 fallback-reason.ts 拿不到 pickFallbackReason：' + String(e && e.message))
}
if (typeof pick !== 'function') {
  console.log('FAIL 没有 pickFallbackReason 这个分类函数')
  process.exit(1)
}
check(pick({ message: 'API rate limit exceeded for user' }) === 'rate-limit', '限流文案 → rate-limit（实测 ' + pick({ message: 'API rate limit exceeded for user' }) + '）')
// 反证的核心现场：非配额的 403（权限类，不带限流文案）必须不算限流，否则界面就会误报配额耗尽。
check(pick({ message: '403 Forbidden: Resource protected by organization SAML enforcement' }) !== 'rate-limit',
  '非配额 403（权限类）不算限流（实测 ' + pick({ message: '403 Forbidden: Resource protected by organization SAML enforcement' }) + '）')
check(pick({ message: 'unexpected EOF' }) !== 'rate-limit', 'EOF 不算限流（实测 ' + pick({ message: 'unexpected EOF' }) + '）')


// ── 三、词表与宿主透传：中性句里一个字不许提配额，配额句与降级原因透传一字不动 ──
check(!fs.existsSync(path.join(ROOT, 'src/client')), '旧 src/client 壳已物理删除')

const textsOf = function (k) {
  const out = []
  for (const lang of ['zh', 'en']) {
    const v = (L_PAGES[lang] && L_PAGES[lang][k]) || (L_FLOW[lang] && L_FLOW[lang][k]) || (L_WORD[lang] && L_WORD[lang][k])
    if (typeof v === 'string' && v.length > 0) out.push(v)
  }
  return out
}
;['list.restFallbackNonQuota', 'list.restFallbackStaleNonQuota'].forEach(function (k) {
  const texts = textsOf(k)
  check(texts.length === 2, '原生词表 ' + k + ' 中英各一条（实测 ' + texts.length + ' 条）')
  const withQuota = texts.filter(function (s) { return /配额|quota/i.test(s) })
  check(texts.length === 2 && withQuota.length === 0, '原生词表 ' + k + ' 一个字不许提配额（实测 ' + JSON.stringify(texts) + '）')
  const badTri = texts.filter(function (s) { return /[⚠️]/.test(s) })
  check(texts.length === 2 && badTri.length === 0, '原生词表 ' + k + ' 没有字符版警告三角（三角由画面画一次）')
})
check(textsOf('list.restFallback').length === 2, '配额句 list.restFallback 中英仍在原生词表')
check(textsOf('list.restFallbackStale').length === 2, '配额句 list.restFallbackStale 中英仍在原生词表')

// 核查后端工具与宿主降级透传仍按 fallbackReason === 'quota' 区分（非 quota 一律中性表述）
const issueListTool = sourceText('src/deck/tools/issue-list.ts')
check(/fallbackReason\s*===\s*'quota'/.test(issueListTool), 'src/deck/tools/issue-list.ts 仅 fallbackReason === quota 才提示配额耗尽')
const ghIssuesRead = sourceText('src/tracker/rooms/github/read/issues.ts')
check(/fallbackReason:\s*fbCause/.test(ghIssuesRead), 'src/tracker/rooms/github/read/issues.ts 回传真实 fallbackReason 原因')
check(/fallbackReason/.test(sourceText('src/host/snapshotEnvelope.ts')), 'src/host/snapshotEnvelope.ts 透传降级原因（fallbackReason）')
check(/fallbackReason/.test(sourceText('src/refresh/rooms/host/session-snapshot-cache.ts')), 'src/refresh/rooms/host/session-snapshot-cache.ts 透传降级原因（fallbackReason）')
check(Number(require('../src/shared/time-config/values.js').REST_FALLBACK_STALE_MS) === 3600000, 'REST_FALLBACK_STALE_MS 中央时间阈值保持 3600000ms')

console.log(failed ? '\nFAIL — 降级按原因选句门禁未通过' : '\n全部通过 — 只有 quota 才说配额耗尽，非配额 403 不再误报（#734 门禁生效）')
process.exit(failed ? 1 : 0)
