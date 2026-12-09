// tests/verify-chain-env-e2e.ts —— 门禁：**进工作区之后「环境」那一格真的被检测过一次**（#724）
// 阶段三去 DSH 壳适配：直连 Sidecar 真实核心模块装配链（createPlatformChannel + createRegistry + createRepoKeys
// + createSessionOpener + createSkillProbe + createDetectChain + createChainBackoff）与真实客户端
// `probe-chain-subscription.ts`；绝不读写仓库根目录，仅使用 os.tmpdir() 隔离临时目录。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { compileFn } from './lib/eval-probe.js'
import { spliceableJs } from './lib/source-text.ts'
import { createPlatform } from '../src/host/platform/index.js'
import { createPlatformChannel } from '../src/host/platformChannel.js'
import { createSkillProbe } from '../src/host/skillProbe.js'
import { createRemotePredicates } from '../src/host/remotePredicates.js'
import { createRegistry } from '../src/tracker/registry/core.js'
import { loadBuiltinBackendModules } from '../src/tracker/registry/builtins.js'
import { createLedger } from '../src/refresh/rooms/host/quota-ledger.js'
import { createGate } from '../src/refresh/rooms/host/refresh-gate.js'
import { createBudgetModel } from '../src/refresh/rooms/host/budget-model.js'
import { createRepoKeys } from '../src/refresh/rooms/host/git-execution.js'
import { createOutboundControl } from '../src/refresh/rooms/host/outbound-control.js'
import { createSessionOpener } from '../src/refresh/rooms/host/session-opener.js'
import { createChainBackoff } from '../src/refresh/rooms/host/chain-backoff.js'
import { createDetectChain } from '../src/refresh/rooms/host/check-chain-evaluation.js'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
let failed = false
let total = 0
const check = (ok: unknown, msg: string): void => {
  total += 1
  console.log((ok ? '  PASS ' : '  FAIL ') + msg)
  if (!ok) failed = true
}
const imp = (rel: string) => import(pathToFileURL(path.join(ROOT, rel)).href)

const noopLogCtx = {
  isEnabled: () => false,
  fire: () => {},
}

// ── 一个最小去壳装配：只给后端检测链真正用到的外部 IO 桩（subprocess / 临时目录 fs） ──
async function makeDeshelledHost(tmpRoot: string) {
  const seen: { spawn: string[] } = { spawn: [] }
  const replyFor = function (argv: string[]) {
    const argv0 = String(argv[0] || '')
    const a = argv.slice(1).map(String).join(' ')
    if (/git(\.exe)?$/i.test(argv0)) {
      return a.indexOf('remote get-url origin') >= 0 ? 'git@github.com:FeatherHunter/ilife.git\n' : ''
    }
    if (a === 'auth status') return 'github.com\n  ok Logged in to github.com account FeatherHunter (keyring)\n'
    if (a.indexOf('api user') === 0) return 'FeatherHunter\n'
    if (a.indexOf('api repos/') === 0) return '{}\n'
    if (a === '--version') return 'gh version 2.62.0 (2025-01-01)\n'
    return '{}\n'
  }
  const subprocess = {
    async resolveExecutable(n: string) {
      return String(n) === 'gh' ? 'C:/fake/gh.exe' : 'C:/fake/git.exe'
    },
    spawn(req: any) {
      const argv: string[] = ((req && req.argv) || []).map(String)
      const out = replyFor(argv)
      seen.spawn.push(argv.join(' ') || '(空 argv)')
      return {
        stdout: { on: () => {} },
        stderr: { on: () => {} },
        on: () => {},
        terminate: () => {},
        done: Promise.resolve({ exitCode: 0 }),
        collected: { stdout: { readFrom: () => ({ text: out }) }, stderr: { readFrom: () => ({ text: '' }) } },
      }
    },
  }
  const timer = {
    timeout: (a: any, b?: number) => (typeof a === 'function' ? setTimeout(a, b) : new Promise((r) => setTimeout(r, a))),
    setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  }
  const fsSyncStub = {
    readFileSync: () => '',
    writeFileSync: () => {},
    existsSync: () => false,
    mkdirSync: () => {},
    readdirSync: () => [],
    statSync: () => ({ isDirectory: () => false }),
    promises: {
      readFile: async () => '',
      writeFile: async () => {},
      mkdir: async () => {},
      readdir: async () => [],
      stat: async () => null,
    },
  }
  const gitConfig = '[remote "origin"]\n\turl = git@github.com:FeatherHunter/ilife.git\n'
  const enoent = (p: string) => {
    const e: any = new Error("ENOENT: no such file or directory, open '" + p + "'")
    e.code = 'ENOENT'
    return e
  }
  const asyncFs = {
    async resolve(p: unknown, opts?: { cwd?: string }) {
      const s = String(p)
      if (/^(?:[A-Za-z]:[\\/]|\/)/.test(s)) return s.replace(/\\/g, '/')
      return path.join(opts?.cwd || '', s).replace(/\\/g, '/')
    },
    async readText(p: unknown) {
      const k = String(p).replace(/\\/g, '/')
      if (k.endsWith('/.git/config')) return gitConfig
      throw enoent(k)
    },
    async writeText() {},
    async rm() {},
    async mkdir() {},
    async lstat(p: unknown) {
      const k = String(p).replace(/\\/g, '/')
      if (k.endsWith('/.git/config')) return { type: 'file' }
      return undefined
    },
    async stat(p: unknown) {
      const k = String(p).replace(/\\/g, '/')
      if (k.endsWith('/.git/config')) return { type: 'file' }
      return undefined
    },
    async exists(p: unknown) {
      const k = String(p).replace(/\\/g, '/')
      return k.endsWith('/.git/config')
    },
    async listDir() { return [] },
  }
  const platform = createPlatform({
    os: 'win32',
    homedir: async () => path.join(tmpRoot, 'home'),
    envGet: () => undefined,
    envHas: () => false,
  })
  const envVars = { get: () => undefined, has: () => false }
  const homeResolver = { getHome: async () => path.join(tmpRoot, 'home') }
  const roomTimers = { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) }

  let platformChannelRef: ReturnType<typeof createPlatformChannel> | null = null
  const trackerRegistry = createRegistry({
    platform: {
      os: platform.os,
      env: envVars,
    },
    fs: asyncFs as any,
    timers: roomTimers,
    exec: (cmd, args, opts) =>
      platformChannelRef
        ? (platformChannelRef.detectionExec(cmd, args, opts, 'backend') as any)
        : Promise.resolve({ stdout: '', stderr: 'not-ready', code: -1 }),
    logEvent: noopLogCtx.fire,
    isEnabled: noopLogCtx.isEnabled,
    outbound: createOutboundControl(noopLogCtx),
  })
  const builtins = await loadBuiltinBackendModules()
  for (const mod of builtins) {
    try { trackerRegistry.register(mod) } catch {}
  }

  const ledger = createLedger({ logCtx: noopLogCtx, now: () => Date.now() })
  const budgetModel = createBudgetModel({ getTrackerRegistry: () => trackerRegistry })
  await budgetModel.ensure()
  const gate = createGate({
    ledger: {
      view(backendId: string, bucketName: string) {
        return { bucket: bucketName, ...ledger.view(backendId, bucketName) }
      },
      noteRateLimited(backendId: string, bucketName: string, seconds: unknown, at: number) {
        return ledger.noteRateLimited(backendId, bucketName, seconds, at)
      },
      hourOf(accountName: string, backendId: string) {
        return ledger.hourOf(accountName, backendId)
      },
      syncDue(backendId: string, at?: unknown) {
        return ledger.syncDue(backendId, at)
      },
    },
    logCtx: noopLogCtx,
    now: () => Date.now(),
    hash8: (s: unknown) => String(s || '').slice(0, 8),
    budget: { MAX_PAGES: 10 },
    budgetModelOf: (backendId: string) => {
      const m = budgetModel.budgetModelOf(backendId) as { kind?: any } | null | undefined
      return m && m.kind ? { kind: m.kind } : { kind: 'unknown' }
    },
  })

  const skillProbe = createSkillProbe({
    skills: { async get() { return null }, on: () => () => {} },
    fs: asyncFs,
    getPlatform: async () => platform,
    getWorkspaceStore: async () => platformChannelRef?.getWorkspaceStore(),
    resetChainCache: () => {},
    logCtx: noopLogCtx,
  })

  const platformChannel = createPlatformChannel({
    subprocess,
    timer,
    fs: fsSyncStub,
    platform: { ...platform, fs: asyncFs, resolveExecutable: subprocess.resolveExecutable, env: envVars, getHome: homeResolver.getHome },
    trackerRegistry,
    homedir: homeResolver,
    envVars,
    DEFAULT_CWD: tmpRoot,
    TIMEOUT_MS: 30000,
    getMattSkillProbeNames: async () => [],
    getChainSkillNames: async () => ['wayfinder'],
    probeSkill: skillProbe.probeSkill,
    logCtx: noopLogCtx,
    gate,
    getGate: () => gate,
  })
  platformChannelRef = platformChannel

  const ghState = { path: null as string | null, lastError: null as string | null }
  const repoKeys = createRepoKeys({
    subprocess,
    timer: timer as any,
    fs: asyncFs,
    DEFAULT_CWD: tmpRoot,
    TIMEOUT_MS: 30000,
    repoKeys: {},
    repoRoots: {},
    getGhPath: () => ghState.path,
    setGhPath: (v) => { ghState.path = v; return v },
    getGhLastError: () => ghState.lastError,
    setGhLastError: (v) => { ghState.lastError = v; return v },
    getPlatform: platformChannel.getPlatform as any,
    getWorkspaceStore: platformChannel.getWorkspaceStore as any,
    setCache: () => {},
    clearWorkspaceStore: platformChannel.clearWorkspaceStore,
    namingSweepSoon: () => {},
    parseGithubRepo: (raw: unknown) => {
      const m = String(raw || '').match(/github\.com[:/]([^/\s]+)\/([^/\s.]+?)(?:\.git)?$/i)
      return m ? { owner: m[1], name: m[2] } : null
    },
    logCtx: noopLogCtx,
    gate,
    getGate: () => gate,
    cacheDir: path.join(tmpRoot, 'cache'),
    resolveCacheDir: () => path.join(tmpRoot, 'cache'),
  })

  const backendObj = {
    platform,
    fs: asyncFs,
    timers: roomTimers,
    exec: platformChannel.detectionExec,
    logEvent: noopLogCtx.fire,
    isEnabled: noopLogCtx.isEnabled,
    outbound: createOutboundControl(noopLogCtx),
  }

  const openSession = createSessionOpener({
    getTrackerRegistry: () => trackerRegistry,
    ledger,
    backendCtx: () => backendObj as any,
    logCtx: noopLogCtx as any,
    getDecisionFn: platformChannel.getDecisionFn,
    ensureBackend: (backendId: string, budget: unknown) => {
      try { ledger.ensureBackend?.(String(backendId), budget as any) } catch {}
    },
  })

  const remotePredicates = createRemotePredicates()
  const chainBackoff = createChainBackoff({ logCtx: noopLogCtx })
  const chainByKey = new Map<string, { ts: number; key: string; value: unknown }>()
  const detectChain = createDetectChain({
    gate,
    openSession: openSession as any,
    canonicalKey: async (raw: string) => String(raw || '').replace(/\\/g, '/').replace(/\/+$/, ''),
    DEFAULT_CWD: tmpRoot,
    resetGhCache: repoKeys.resetGhCache,
    getDetectionService: platformChannel.getDetectionService as any,
    getPlatform: async () => platform,
    getTrackerRegistry: async () => trackerRegistry as any,
    getRepoKey: repoKeys.getRepoKey,
    getRepoIdentity: (async (cwd: string) => repoKeys.getRepoIdentity(cwd)) as any,
    timer,
    probeSkill: skillProbe.probeSkill,
    mdPredicate: remotePredicates.mdPredicate as any,
    getChainCache: (key: unknown) => {
      if (!key) return { ts: 0, key: null, value: null }
      const k = String(key)
      return chainByKey.get(k) ?? { ts: 0, key: k, value: null }
    },
    setChainCache: (v: any) => {
      if (!v || !v.key) { chainByKey.clear(); return }
      chainByKey.set(String(v.key), { ts: v.ts, key: String(v.key), value: v.value })
    },
    getChainBackoff: async () => chainBackoff,
    sandboxPolicyFor: async () => null,
    logCtx: noopLogCtx,
  })

  async function dispatch(endpoint: string, args: Record<string, unknown>) {
    try {
      const value = endpoint === 'chain' ? await detectChain.handleChain(args as any) : null
      return { ok: true, value, error: undefined as string | undefined }
    } catch (err: any) {
      return { ok: false, value: null, error: String(err?.message || err) }
    }
  }

  return { dispatch, seen }
}

/** 这一份回话客户端认不认（口径逐字取自 src/refresh/rooms/client/probe-chain-subscription.ts）。 */
const clientAccepts = (v: any) => !!(v && v.ok === true && (v.fullSnapshot || v.snapshot))
/** 宿主的兜底 catch 交出来的那一份（回话里明说失败）。 */
const isFailureEnvelope = (v: any) => !!(v && v.ok === false)

/** 退避挡下时回的那一份与真算一次回的那一份，步骤读数必须一致（不是空的、也不是别的工作区的）。 */
const stepIds = (v: any) => {
  const s = (v && (v.fullSnapshot || v.snapshot)) || null
  return (s && Array.isArray(s.steps)) ? s.steps.map((x: any) => String(x.id) + ':' + String(x.status)) : []
}

async function main() {
  console.log('进工作区之后「环境」真的被检测过一次（#724：去壳生产链模块 + 真客户端）')

  // 确认生产 Sidecar 入口同样装配了整套检测链
  const assemblySrc = readFileSync(path.join(ROOT, 'src/server/assembly.ts'), 'utf8')
  check(
    assemblySrc.includes('createDetectChain') &&
      assemblySrc.includes('createChainBackoff') &&
      assemblySrc.includes('createPlatformChannel') &&
      assemblySrc.includes('createSessionOpener'),
    'src/server/assembly.ts 装配完整检测链（createDetectChain / createChainBackoff / createPlatformChannel / createSessionOpener）',
  )

  const tmpRoot = mkdtempSync(path.join(tmpdir(), 'e2e-724-'))
  const wsDir = path.join(tmpRoot, 'repo')
  mkdirSync(path.join(wsDir, '.git'), { recursive: true })
  writeFileSync(path.join(wsDir, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:FeatherHunter/ilife.git\n', 'utf8')

  try {
    // ── 一、宿主侧：按去壳生产核心模块把 wf.chain 装起来，打三笔电话 ──
    const host = await makeDeshelledHost(tmpRoot)
    const dispatch = host.dispatch
    const CWD = wsDir

    const first = await dispatch('chain', { cwd: CWD, lang: 'zh' })
    check(!!first.ok, '第一笔不带 force 的 wf.chain 分发成功')
    check(clientAccepts(first.value), '第一笔回话里真的有链快照（res.ok && (fullSnapshot||snapshot)）')
    check(!isFailureEnvelope(first.value), '第一笔不是「宿主兜底 catch」那一份（value.ok 不是 false）')

    // 第二笔是这次故障的正身：退避挡下时回的是不是完整回话。
    const second = await dispatch('chain', { cwd: CWD, lang: 'zh' })
    check(!!second.ok, '第二笔不带 force 的 wf.chain 分发成功')
    check(clientAccepts(second.value), '第二笔（退避挡下直接回上一份的那一路）回话里同样有链快照')
    check(stepIds(second.value).length > 0, '第二笔回话里带着步骤读数（实得 ' + stepIds(second.value).length + ' 步），不是一份空壳')
    check(JSON.stringify(stepIds(second.value)) === JSON.stringify(stepIds(first.value)), '退避挡下回的那一份与真算一次回的那一份步骤读数一致')

    const third = await dispatch('chain', { cwd: CWD, lang: 'zh', force: true, trigger: 'user-recheck' })
    check(clientAccepts(third.value), '第三笔（人点「重新检查」，带 trigger=user-recheck）回话里也有链快照')

    // ── 二、环境那几步有结论（用真客户端的读数口径算，不另写一份）──
    const probeMod = await imp('src/refresh/rooms/client/probe-chain-subscription.js')
    const stOf = (v: any) => ({ cwd: CWD, chainSnapshot: (v && (v.fullSnapshot || v.snapshot)) || null })
    const snapSt = stOf(third.value)
    const nonPending = probeMod.envTotal(snapSt)
    const doneN = probeMod.readyCount(snapSt)
    check(nonPending > 0, '环境那几步有结论：非 pending 的步数实得 ' + nonPending + ' 步（为 0 就是客户端那个 `--`）')
    check(doneN >= 0, '其中判成 done 的步数实得 ' + doneN + ' 步（-1 = 一步都没算出来）')
    check(probeMod.envLabel(snapSt) !== '--', '真客户端的 envLabel 不再是 `--`（实得 ' + probeMod.envLabel(snapSt) + '）')
    console.log('  这一份链的步骤读数：' + stepIds(third.value).join(' | '))

    // ── 三、客户端侧：真 loadChain（直接经去壳 dispatch 调 wf.chain）跑完会话状态里必须有链快照 ──
    const chainSrc = spliceableJs('src/refresh/rooms/client/probe-chain-subscription.js')
    const cache = new Map<string, unknown>()
    const keyOf = (cwd: unknown, bid: unknown, lang: unknown) => String(cwd) + '|' + String(bid || '') + '|' + String(lang || '')
    const directHost = {
      call: async (endpoint: string, body: Record<string, unknown>) => {
        if (endpoint === 'wf.chain') {
          const r = await dispatch('chain', body || {})
          return r.ok ? r.value : { ok: false, error: r.error }
        }
        return { ok: false, error: 'unsupported:' + endpoint }
      },
    }
    const sandbox: Record<string, unknown> = {
      host: directHost,
      userHintOf: () => null,
      wsKeyOf: (p: unknown) => String(p || '').replace(/\\/g, '/').toLowerCase(),
      getChainCacheKey: keyOf,
      getCachedChain: (cwd: unknown, bid: unknown, lang: unknown) => cache.get(keyOf(cwd, bid, lang)) || null,
      setCachedChain: (cwd: unknown, bid: unknown, lang: unknown, snap: unknown) => { cache.set(keyOf(cwd, bid, lang), snap) },
      promptLang: () => 'zh',
      isEnabled: () => false,
      log: () => {},
      dswsLogHash: (s: unknown) => 'h' + String(s || '').length,
      dswsLogTrunc: (s: unknown) => String(s || '').slice(0, 120),
      emit: () => {},
      nowStr: () => '00:00:00',
      setTimeout: setTimeout,
      clearTimeout: clearTimeout,
      console: { log() {}, warn() {}, error() {} },
    }
    const names = Object.keys(sandbox)
    const body = chainSrc.replace(/^[ \t]*export[ \t]+/gm, '') + '\n;return { loadChain: loadChain, envLabel: envLabel, envTotal: envTotal }'
    const client = compileFn(names, body)(...names.map((n) => sandbox[n]))

    const st: any = { cwd: CWD, selection: null, chainSnapshot: null }
    const r1 = await client.loadChain(st, false)
    check(!!r1, '真客户端的 loadChain（不带 force，进工作区那一路）拿到了读数')
    check(!!st.chainSnapshot && Array.isArray(st.chainSnapshot.steps) && st.chainSnapshot.steps.length > 0, '这一跑之后会话状态里真的有了链快照（' + (st.chainSnapshot ? st.chainSnapshot.steps.length : 0) + ' 步）')
    check(client.envLabel(st) !== '--', '状态栏「环境」那一格算得出读数（envLabel = ' + client.envLabel(st) + '），不再是红色 `--`')

    const r2 = await client.loadChain(st, false)
    check(!!r2, '紧接着的第二笔（退避挡下那一路）也拿到了读数')
    check(client.envLabel(st) !== '--', '第二笔之后那一格仍然有读数（envLabel = ' + client.envLabel(st) + '）')

    console.log('\n  这一跑起过的进程：' + (host.seen.spawn.length ? host.seen.spawn.join(' / ') : '（一次都没起）'))
    console.log('\n' + (failed ? '存在失败' : '全部通过 — 进工作区之后「环境」真的被检测过一次（' + total + ' 条断言）'))
    process.exit(failed ? 1 : 0)
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
}

main().catch((e) => {
  console.error('门禁执行异常：' + ((e && e.stack) || e))
  process.exit(1)
})
