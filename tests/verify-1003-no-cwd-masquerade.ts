#!/usr/bin/env node
/**
 * verify-1003-no-cwd-masquerade.js —— 「拿不到工作区目录时，不许拿进程目录冒充」这条不变式的门禁。
 *
 * 依据：#1003 实施契约的期望行为第 9 条，以及维护者 2026-10-12 对第 3 个问题的拍板（选 A：同期收掉）。
 * 为什么单独立一扇：兜底值一旦回到「进程自己的目录」，缺目录的调用会静默落到一条真实存在的、
 * 别人的目录上——读会在错的仓库里读，写会在错的仓库里写，而且**不报错**，最难查。
 *
 * 钉两件事（都跑起来看结果，不读源码文本）：
 *   ① 凭据 git 出口（真会执行 git 的那一条）在空目录上如实失败，且一次都没有起进程；有目录时照常执行（对照）。
 *   ② 真宿主入口装配出来的那几条电话：从 src/host/index.js 的 apply 起，经它注册的 RPC 路由真调——
 *      后端探测（空目录时如实说「工作区还没就绪」、不产出任何后端、一次外部命令都不起）与按页取票
 *      （空目录时如实拒绝，且起过的命令里一条都不许带真实目录）；最后两条电话各给一个真目录作对照：
 *      后端探测照常干活、按页取票照常带着那条目录去起命令——证明上面拦的是「缺目录」，不是「功能整个关掉」。
 *
 * 为什么第 ② 条非有不可（2026-10-12 实测）：装配时递给各模块的兜底值，只有从真入口调一次才看得见。
 * 只给模块塞一个空串的话，把 src/host/index.js 里那一行改回进程自己的目录（也就是 #1003 的病根）
 * 也照样全绿——那一次负控证明了这一点。
 *
 * 用法：node tests/verify-1003-no-cwd-masquerade.ts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = path.resolve(import.meta.dirname, '..')
const imp = (rel: string) => import(pathToFileURL(path.join(ROOT, rel)).href)
let passed = 0
let failed = 0
const check = (ok: boolean, msg: string) => { if (ok) { console.log('  PASS ' + msg); passed++ } else { console.log('  FAIL ' + msg); failed++ } }

console.log('== ① 凭据 git 出口：空目录如实失败，且一次都没起进程 ==')
{
  const mod = await imp('src/refresh/rooms/host/gh-execution.js')
  const calls: Array<{ exe: unknown; cwd: unknown; argv: unknown }> = []
  const runGit = async function (exe: unknown, cwd: unknown, argv: unknown) { calls.push({ exe, cwd, argv }); return { kind: 'ok', stdout: 'ok', truncated: false } }
  const deps = {
    runGit,
    getPlatform: async () => ({ resolveExecutable: async () => '/usr/bin/git' }),
    getEnv: () => ({}),
    DEFAULT_CWD: '',
  }
  const safe = mod.createCredentialSafeGit(deps)

  const empty = await safe.runOnce({ args: ['status'], cwd: '' })
  check(empty && empty.ok === false, '空目录：如实失败（不返回成功）—— 实得 ' + JSON.stringify(empty))
  check(empty && empty.kind === 'cwd', '空目录：失败原因是「没有工作区目录」这一档 —— 实得 kind=' + (empty && empty.kind))
  check(calls.length === 0, '空目录：一次都没有起 git 进程（不拿进程目录顶上）—— 实得起了 ' + calls.length + ' 次')

  const blank = await safe.runOnce({ args: ['status'], cwd: '   ' })
  check(blank && blank.ok === false && calls.length === 0, '只有空白字符的目录：同样如实失败且不起进程')

  const withDir = await safe.runOnce({ args: ['status'], cwd: 'D:\\ws' })
  check(withDir && withDir.ok === true, '对照：有目录时照常执行（说明上面两条拦的就是「缺目录」，不是把功能整个关掉）')
  check(calls.length === 1 && calls[0].cwd === 'D:\\ws', '对照：这一趟确实带着那个目录起了进程 —— 实得 cwd=' + (calls[0] && calls[0].cwd))
}

console.log('')
console.log('== ② 真 Sidecar 装配入口：空目录调一次后端探测与按页取票，看它有没有拿进程目录顶上 ==')
{
  const { createSidecarAssembly } = await imp('src/server/assembly.ts')
  const { createPlatformChannel } = await imp('src/host/platformChannel.ts')
  const { createIssuePage } = await imp('src/host/issuePage.ts')
  const { createRepoKeys } = await imp('src/refresh/rooms/host/git-execution.ts')

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-1003-asm-'))
  const assembly = await createSidecarAssembly({
    dataDir: path.join(tmpRoot, 'data'),
    homeDir: path.join(tmpRoot, 'home'),
    stderrWrite: () => {},
  })

  try {
    check(typeof assembly.checks?.handleDetect === 'function' && typeof assembly.ticketOps?.handleIssuesPage === 'function',
      '真 Sidecar 装配把后端探测与按页取票电话装出来了（装不出来说明装配没起来，下面几条就不算数）')

    // 1) 直接测真实 Sidecar 装配点：空目录不产出任何后端、按页取票如实拒绝（不回落到进程目录）
    const emptyDetect = await assembly.checks.handleDetect({ cwd: '' }) as Record<string, any>
    check(emptyDetect && emptyDetect.workspaceNotReady === true, '真实 Sidecar 装配：空目录 handleDetect 如实说「工作区还没就绪」—— 实得 ' + JSON.stringify(emptyDetect).slice(0, 180))
    check(emptyDetect?.selection === null || emptyDetect?.selection === undefined, '真实 Sidecar 装配：空目录不产出任何后端 —— 实得 ' + JSON.stringify(emptyDetect?.selection))

    const emptyPage = await assembly.ticketOps.handleIssuesPage({}) as Record<string, any>
    check(emptyPage && emptyPage.ok === false, '真实 Sidecar 装配：空目录 handleIssuesPage 如实拒绝 —— 实得 ' + JSON.stringify(emptyPage).slice(0, 180))

    // 2) 用可观测 spawns 的 ProcessPort 形状直连去壳宿主组件（DEFAULT_CWD=''），验证 0 次进程 vs 带真目录 ROOT 的对照
    const spawns: Array<{ argv: unknown; cwd: unknown }> = []
    const subprocess = {
      resolveExecutable: async (n: unknown) => (n === 'git' ? 'C:/verify/git.exe' : (n === 'gh' ? 'C:/verify/gh.exe' : null)),
      spawn: (o: { argv?: unknown; cwd?: unknown }) => {
        spawns.push({ argv: (o && o.argv) || [], cwd: o && o.cwd })
        return {
          pid: 1,
          terminate() {},
          done: Promise.resolve({ exitCode: 0 }),
          collected: { stdout: { readFrom: () => ({ text: '' }) }, stderr: { readFrom: () => ({ text: '' }) } },
        }
      },
    }
    const timer = { setTimeout: () => () => {}, clearTimeout: () => {}, setInterval: () => () => {}, delay: async () => {}, now: () => Date.now() }
    const fsStub = {
      readText: async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) },
      writeText: async () => {},
      exists: async () => false,
      mkdir: async () => {},
      resolve: (p: unknown) => String(p || ''),
      listDir: async () => [],
      unlink: async () => {},
      stat: async () => null,
      lstat: async () => null,
    }
    const platformStub = {
      os: 'win32',
      resolveExecutable: async (n: unknown) => (n === 'git' ? 'C:/verify/git.exe' : (n === 'gh' ? 'C:/verify/gh.exe' : null)),
      path: {
        join: (...p: unknown[]) => p.filter(Boolean).join('/'),
        sep: '/',
        dirname: (p: unknown) => String(p).replace(/[\\/][^\\/]*$/, ''),
        basename: (p: unknown) => String(p).split(/[\\/]/).pop() || '',
        resolve: (...p: unknown[]) => p.filter(Boolean).join('/'),
        normalize: (p: unknown) => String(p),
        isAbsolute: (p: unknown) => /^([A-Za-z]:[\\/]|\/)/.test(String(p)),
        relative: (_a: unknown, b: unknown) => String(b),
        joinHome: async (...p: unknown[]) => ['C:/verify-home', ...p].join('/'),
      },
      fs: fsStub,
      getHome: async () => 'C:/verify-home',
      env: { get: () => undefined, has: () => false },
    }
    const channel = createPlatformChannel({
      subprocess,
      timer,
      fs: fsStub,
      platform: platformStub,
      DEFAULT_CWD: '',
      TIMEOUT_MS: 5000,
      getMattSkillProbeNames: () => [],
      probeSkill: async () => ({ ok: true, level: 'ok' }),
      logCtx: null,
    })
    const repoKeys = createRepoKeys({
      subprocess,
      timer: { timeout: () => Promise.resolve() },
      fs: fsStub as any,
      DEFAULT_CWD: '',
      TIMEOUT_MS: 5000,
      repoKeys: {},
      repoRoots: {},
      getGhPath: () => null,
      setGhPath: () => {},
      getGhLastError: () => null,
      setGhLastError: () => {},
      getPlatform: async () => platformStub as any,
      getWorkspaceStore: channel.getWorkspaceStore as any,
      setCache: () => {},
      namingSweepSoon: () => {},
      parseGithubRepo: () => null,
      logCtx: { isEnabled: () => false, fire: () => {} },
    })
    const issuePage = createIssuePage({
      normCwd: (c: unknown) => Promise.resolve(typeof c === 'string' ? c.trim() : ''),
      selectEarly: () => null,
      getTrackerRegistry: channel.getTrackerRegistry,
      getPlatform: channel.getPlatform,
      getRepoKey: repoKeys.getRepoKey,
      fs: fsStub,
      DEFAULT_CWD: '',
      detectionExec: channel.detectionExec,
      logCtx: { isEnabled: () => false, fire: () => {} },
      openSession: async () => ({ ok: false, reason: 'no-backend' }),
    })

    // 甲、空目录 detect：不选出任何后端、一次外部命令都不起
    const before = spawns.length
    const svc = await channel.getDetectionService()
    const emptyDet = await svc.detect({ cwd: '' }) as Record<string, any>
    check(emptyDet && (emptyDet.selection === null || emptyDet.selection === undefined) && emptyDet.preflight === null, '空目录（去壳直连）：不产出任何后端且不跑预检')
    check(spawns.length === before, '空目录（去壳直连）：一次外部命令都没起 —— 实得起了 ' + (spawns.length - before) + ' 次')

    // 乙、空目录按页取票：拒绝且不带真实目录起进程
    const before2 = spawns.length
    const pageEmpty = await issuePage.handleIssuesPage({}) as Record<string, any>
    const pageCwds = spawns.slice(before2).map((s) => s.cwd)
    check(pageEmpty && pageEmpty.ok === false, '空目录：按页取票如实拒绝（不许产出一份「读成功」的回话）—— 实得 ' + JSON.stringify(pageEmpty).slice(0, 180))
    check(pageCwds.every((c) => !c || String(c).trim() === ''), '空目录：起过的命令里没有一条带真实目录（不拿进程目录顶上）—— 实得 ' + JSON.stringify(pageCwds))

    // 构造一个带 GitHub .git/config 的临时工作区（不碰仓库根目录，且必定触发 git/gh 探测与取票流程）
    const wsWithGit = path.join(tmpRoot, 'ws-github')
    fs.mkdirSync(path.join(wsWithGit, '.git'), { recursive: true })
    fs.writeFileSync(path.join(wsWithGit, '.git', 'config'), '[remote "origin"]\n\turl = https://github.com/acme/demo.git\n', 'utf8')
    const fsStubWithGit = {
      ...fsStub,
      readText: async (target: unknown) => {
        const p = String(target || '').replace(/\\/g, '/')
        if (p.endsWith('/.git/config')) return '[remote "origin"]\n\turl = https://github.com/acme/demo.git\n'
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      },
      lstat: async (target: unknown) => {
        const p = String(target || '').replace(/\\/g, '/')
        if (p.endsWith('/.git/config')) return { isFile: () => true, isDirectory: () => false }
        return null
      },
      stat: async (target: unknown) => {
        const p = String(target || '').replace(/\\/g, '/')
        if (p.endsWith('/.git/config')) return { isFile: () => true, isDirectory: () => false }
        return null
      },
    }
    const platformWithGit = { ...platformStub, fs: fsStubWithGit }
    const channelWithGit = createPlatformChannel({
      subprocess,
      timer,
      fs: fsStubWithGit,
      platform: platformWithGit,
      DEFAULT_CWD: '',
      TIMEOUT_MS: 5000,
      getMattSkillProbeNames: () => [],
      probeSkill: async () => ({ ok: true, level: 'ok' }),
      logCtx: null,
    })
    const svcWithGit = await channelWithGit.getDetectionService()
    const issuePageWithGit = createIssuePage({
      normCwd: (c: unknown) => Promise.resolve(typeof c === 'string' ? c.trim() : ''),
      selectEarly: () => null,
      getTrackerRegistry: channelWithGit.getTrackerRegistry,
      getPlatform: channelWithGit.getPlatform,
      getRepoKey: repoKeys.getRepoKey,
      fs: fsStubWithGit,
      DEFAULT_CWD: '',
      detectionExec: channelWithGit.detectionExec,
      logCtx: { isEnabled: () => false, fire: () => {} },
      openSession: async () => ({ ok: false, reason: 'no-backend' }),
    })

    // 丙、对照：给一个真目录时照常干活
    const before3 = spawns.length
    const withDir = await svcWithGit.detect({ cwd: wsWithGit }) as Record<string, any>
    check(withDir && withDir.workspaceNotReady !== true, '对照：给一个真目录时它照常干活（说明上面拦的是「缺目录」，不是把功能整个关掉）')
    check(spawns.length > before3, '对照：给真目录时确实去看了那个目录（起了外部命令）—— 实得起了 ' + (spawns.length - before3) + ' 次')

    // 丁、对照：给一个真目录时，按页取票确实带着那条目录去起命令
    const before4 = spawns.length
    const pageWithDir = await issuePageWithGit.handleIssuesPage({ cwd: wsWithGit }) as Record<string, any>
    const pageWithDirCwds = spawns.slice(before4).map((s) => s.cwd)
    const sameDir = (p: unknown) => String(p || '').replace(/[\\/]+$/, '').toLowerCase()
    check(pageWithDir !== undefined && pageWithDir !== null, '对照：给真目录时按页取票正常走入宿主处理')
    check(pageWithDirCwds.some((c) => sameDir(c) === sameDir(wsWithGit)), '对照：它确实带着我给的那条目录去起命令（上面「不带真实目录」才有意义）—— 实得 ' + JSON.stringify(pageWithDirCwds))
  } finally {
    await assembly.dispose()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  }
}

console.log('')
console.log(failed ? '存在失败 — 空目录冒充不变式没守住（' + passed + ' 项通过、' + failed + ' 项失败）' : '全部通过 — 空目录不许冒充工作区（' + passed + ' 项断言）')
process.exit(failed ? 1 : 0)
