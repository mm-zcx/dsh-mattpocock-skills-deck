// tests/verify-1474-chain-auto-retry.ts —— 门禁：#1474 宿主检测链并发单飞、强制清缓存与背景/手动串行不重叠（阶段四单核适配）
//
// 保留原 #1474 F 段（宿主 src/refresh/rooms/host/check-chain-evaluation.ts 领域不变量）：
//   F1 连点两下「重新检查」（force + trigger='user-recheck'）在途合并、只清一次 gh 解析缓存；
//   F2 自动/后台触发撞上手动在途时共用一份求值；
//   F3/F4 非强制（auto-retry）不清理 gh 解析缓存，手动强制清一次；
//   F5/F6 后台先起时手动随后排队顺序执行（maxActive === 1），两轮绝不重叠；
//   G 核对 Sidecar ChecksSkillsService（checks.run 带 trigger='user-recheck'、checks.list 不带）与旧客户端已清除。
//
// 门禁归属: src/refresh/rooms/host/check-chain-evaluation.ts
// 门禁归属: src/server/services/checks-skills-service.ts
//
// 用法（在插件根目录）：
//   node --import ./scripts/ts-hook.mts tests/verify-1474-chain-auto-retry.ts
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('../', import.meta.url)))
const url = (rel: string): string => pathToFileURL(path.join(ROOT, rel)).href

let failed = false
let total = 0
const check = function (cond: boolean, msg: string, detail?: unknown): void {
  total += 1
  if (cond) { console.log('  PASS ' + msg); return }
  failed = true
  console.log('  FAIL ' + msg + (detail === undefined ? '' : ' — ' + String(detail).slice(0, 400)))
}
const sleep = function (ms: number): Promise<void> {
  return new Promise(function (resolve) { setTimeout(resolve, ms) })
}
const readSource = function (rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

type AnyObj = { [key: string]: any }

const partF = async function (): Promise<void> {
  console.log('#1474 F. 宿主：所有求值共用一份在途合并，自动复查不带 force 所以不清 gh 缓存')
  const { createDetectChain } = await import(url('src/refresh/rooms/host/check-chain-evaluation.ts'))
  const makeChain = function (opts?: AnyObj): AnyObj {
    const o = opts || {}
    let detects = 0
    let resets = 0
    let active = 0
    let maxActive = 0
    const chain = createDetectChain({
      canonicalKey: async function (raw: any): Promise<string> { return String(raw || '') },
      DEFAULT_CWD: 'D:/demo',
      resetGhCache: function (): void { resets += 1 },
      getDetectionService: async function (): Promise<AnyObj> {
        return {
          detect: async function (): Promise<AnyObj> {
            detects += 1
            active += 1
            maxActive = Math.max(maxActive, active)
            try {
              if (o.detectMs) await sleep(o.detectMs)
              return { selection: { backendId: 'github', source: 'auto' } }
            } finally { active -= 1 }
          },
        }
      },
      getPlatform: async function (): Promise<AnyObj> { return { os: 'win32', path: path, async getHome(): Promise<string> { return 'C:/Users/fake' } } },
      getTrackerRegistry: async function (): Promise<AnyObj> { return { modules: function (): any[] { return [] } } },
      getRepoKey: async function (): Promise<AnyObj> { return { owner: 'acme', name: 'demo' } },
      timer: { timeout: function (ms: number): Promise<void> { return sleep(ms) } },
      probeSkill: async function (): Promise<AnyObj> { return { ok: true, level: 'ok', detail: 'fake' } },
      mdPredicate: async function (): Promise<AnyObj> { return { status: 'pass', detail: 'fake' } },
      getChainCache: function (): any { return null },
      setChainCache: function (): void {},
      getChainBackoff: async function (): Promise<AnyObj> {
        return {
          verdict: async function (): Promise<AnyObj> { return { needed: true, reason: 'test-always-due', waitMs: 0, cached: null } },
          note: async function (): Promise<AnyObj> { return {} },
        }
      },
      logCtx: null,
      gate: null,
      openSession: null,
      getRepoIdentity: undefined,
    })
    return { chain: chain, detects: function (): number { return detects }, resets: function (): number { return resets }, maxActive: function (): number { return maxActive } }
  }
  const argsOf = function (o: AnyObj): AnyObj {
    return Object.assign({ cwd: 'D:/demo', backendId: 'github', lang: 'zh' }, o)
  }

  // F1 连点两下「重新检查」：都带 force，同一时刻只真算一次。
  {
    const m = makeChain({ detectMs: 20 })
    const p1 = m.chain.handleChain(argsOf({ force: true, trigger: 'user-recheck' }))
    const p2 = m.chain.handleChain(argsOf({ force: true, trigger: 'user-recheck' }))
    const r = await Promise.all([p1, p2])
    check(m.detects() === 1, '连点两下重新检查：同一时刻只真算一次（实得 ' + m.detects() + ' 次）')
    check(m.chain.rideStats().merged >= 1, '第二下搭上第一趟车（合并计数 +1，实得 ' + JSON.stringify(m.chain.rideStats()) + '）')
    check(r[0] && r[0].ok === true && r[1] && r[1].ok === true, '两下都拿到成功回包')
    check(r[0] && r[1] && r[0].backendId === 'github' && r[1].backendId === 'github', '两路回包都带着同一条链的判定（真算次数见上一条，没有各算一份）')
    check(m.resets() === 1, '连点两下只清一次 gh 解析缓存（搭车那一下不再白清，实得 ' + m.resets() + ' 次）')
  }

  // F2 自动复查（不带 force）撞上人手那一次（带 force）：也只真算一次；清 gh 解析缓存只发生在人手那一路。
  {
    const m = makeChain({ detectMs: 20 })
    const pForce = m.chain.handleChain(argsOf({ force: true, trigger: 'user-recheck' }))
    const pAuto = m.chain.handleChain(argsOf({ trigger: 'auto-retry' }))
    const r = await Promise.all([pForce, pAuto])
    check(m.detects() === 1, '自动复查与人在途的那一次共用一份求值（实得 ' + m.detects() + ' 次）')
    check(m.resets() === 1, '清 gh 解析缓存只发生在人手那一次（实得 ' + m.resets() + ' 次；自动复查这一路没有多清）')
    check(m.chain.rideStats().merged >= 1, '自动复查参与在途合并（实得 ' + JSON.stringify(m.chain.rideStats()) + '）')
    check(r[0] && r[0].ok === true && r[1] && r[1].ok === true, '两路都拿到成功回包')
  }

  // F3 自动复查单独跑一次：照常求值，但一个 gh 解析缓存都不清（下一次仍走真实命令）。
  {
    const m = makeChain()
    const r = await m.chain.handleChain(argsOf({ trigger: 'auto-retry' }))
    check(m.detects() === 1 && r && r.ok === true, '自动复查单独跑一次照常求值成功')
    check(m.resets() === 0, '自动复查单独跑一次没有清 gh 解析缓存（实得 ' + m.resets() + ' 次）')
  }

  // F4 人手点「重新检查」照旧：照常求值，并且照旧清一次 gh 解析缓存、永不降档。
  {
    const m = makeChain()
    const r = await m.chain.handleChain(argsOf({ force: true, trigger: 'user-recheck' }))
    check(m.detects() === 1 && r && r.ok === true, '人手重新检查照常求值成功')
    check(m.resets() === 1, '人手重新检查照旧清一次 gh 解析缓存（行为与今天一致，实得 ' + m.resets() + ' 次）')
  }

  // F5 反序：后台那一轮先跑起来，人手点「重新检查」后到 —— 先等后台收尾，再自己顺序算一轮。
  {
    const m = makeChain({ detectMs: 60 })
    const pAuto = m.chain.handleChain(argsOf({ trigger: 'auto-retry' }))
    await sleep(15)
    check(m.detects() === 1, '后台那一轮已经在路上（实得 ' + m.detects() + ' 次）')
    const pForce = m.chain.handleChain(argsOf({ force: true, trigger: 'user-recheck' }))
    const r = await Promise.all([pAuto, pForce])
    check(m.detects() === 2, '后台收尾之后人手那一下自己又算了一轮（不搭后台车，实得 ' + m.detects() + ' 次）')
    check(m.maxActive() === 1, '两轮严格先后跑，没有重叠（实测最大并发 ' + m.maxActive() + ' 轮）')
    check(m.resets() === 1, '清 gh 解析缓存只发生在人手真正开算之前（实得 ' + m.resets() + ' 次）')
    check(r[0] && r[0].ok === true && r[1] && r[1].ok === true, '两路都拿到成功回包')
  }

  // F6 后台在飞时连点两下「重新检查」：后台一轮 + 人手一轮共两轮，第二下人手搭第一下那轮。
  {
    const m = makeChain({ detectMs: 60 })
    const pAuto = m.chain.handleChain(argsOf({ trigger: 'auto-retry' }))
    await sleep(15)
    const p1 = m.chain.handleChain(argsOf({ force: true, trigger: 'user-recheck' }))
    await sleep(5)
    const p2 = m.chain.handleChain(argsOf({ force: true, trigger: 'user-recheck' }))
    const r = await Promise.all([pAuto, p1, p2])
    check(m.detects() === 2, '后台一轮 + 人手一轮共两轮（第二下人手点击不另算，实得 ' + m.detects() + ' 次）')
    check(m.maxActive() === 1, '任何时刻只有一轮求值（实测最大并发 ' + m.maxActive() + ' 轮）')
    check(m.chain.rideStats().merged >= 1, '第二下人手点击搭上第一下那轮（合并计数 ' + JSON.stringify(m.chain.rideStats()) + '）')
    check(m.resets() === 1, '两次人手点击只清一次 gh 解析缓存（实得 ' + m.resets() + ' 次）')
    check(r.every(function (x: any): boolean { return !!(x && x.ok === true) }), '三路都拿到成功回包')
  }
}

const partG = function (): void {
  console.log('#1474 G. Sidecar checks-skills-service 与旧 DSH 客户端移除核对')
  const svcSrc = readSource('src/server/services/checks-skills-service.ts')
  check(
    svcSrc.indexOf("trigger: 'user-recheck'") >= 0 && svcSrc.indexOf('assembly.checks.handleChain') >= 0,
    'checks-skills-service 在 checks.run 时传入 trigger: user-recheck 并交给宿主 handleChain',
  )
  check(!fs.existsSync(path.join(ROOT, 'src', 'refresh', 'rooms', 'client')), '旧 src/refresh/rooms/client 已物理退役')
}

const main = async function (): Promise<void> {
  await partF()
  partG()
  console.log('\n共 ' + total + ' 项，' + (failed ? '有失败' : '全绿'))
  process.exit(failed ? 1 : 0)
}
main().catch(function (e: any): void { console.error(e); process.exit(1) })
