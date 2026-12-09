// smoke-comment-passthrough.test.ts — #255 宿主评论透传冒烟（直连新 Sidecar 装配与评论管线）
// 断言：
//   1. 新 Sidecar 装配入口（src/server/assembly.ts）与评论线程模块（comment-thread-fetch.ts）语法/编译有效，且暴露 handleCommentIssue；
//   2. 写会话 → 裁决 → tracker.comment 全链路转发、参数无损、错误 kind 直透（G5 无能力表）；
//   3. 缺 body / 缺 number → parse；未实现 comment → unsupported；选不出后端 → env（写会话没开成）。
// 用法: node --import ./scripts/ts-hook.mts tests/smoke-comment-passthrough.test.ts
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as esbuild from 'esbuild'
import { createSidecarAssembly } from '../src/server/assembly.ts'
import { createSessionOpener } from '../src/refresh/rooms/host/session-opener.ts'
import { createCommentThreads } from '../src/refresh/rooms/host/comment-thread-fetch.ts'

let failures = 0
const check = (ok: unknown, msg: string): void => {
  console.log((ok ? '  PASS ' : '  FAIL ') + msg)
  if (!ok) failures++
}

// ---- TS/ESM 语法编译门禁（直接校验新装配点与评论模块源码）----
try {
  esbuild.transformSync(fs.readFileSync('src/server/assembly.ts', 'utf8'), { loader: 'ts', format: 'esm' })
  esbuild.transformSync(fs.readFileSync('src/refresh/rooms/host/comment-thread-fetch.ts', 'utf8'), { loader: 'ts', format: 'esm' })
  check(true, 'Sidecar assembly.ts 与 comment-thread-fetch.ts 语法编译 OK')
} catch (e: unknown) {
  check(false, 'TS 语法编译失败: ' + (e instanceof Error ? e.message : String(e)))
}

// ---- 真实 Sidecar 装配点冒烟（隔离临时 dataDir/homeDir，不污染仓内目录）----
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-comment-'))
const assembly = await createSidecarAssembly({
  dataDir: path.join(tmpRoot, 'data'),
  homeDir: path.join(tmpRoot, 'home'),
  stderrWrite: () => {},
})
try {
  check(typeof assembly.ticketOps?.handleCommentIssue === 'function', 'createSidecarAssembly 暴露 ticketOps.handleCommentIssue')
  const asmMissingBody = (await assembly.ticketOps.handleCommentIssue({ number: 255, cwd: 'D:/work/repo' })) as Record<string, unknown>
  check(asmMissingBody?.ok === false && (asmMissingBody.error as { kind?: string })?.kind === 'parse', '真实 Sidecar 装配：缺 body → {ok:false,kind:parse}')
} finally {
  await assembly.dispose()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}

// ---- 假 registry 注入真实 createSessionOpener + createCommentThreads 透传验证 ----
const calls: Array<{ repoRef: { refId: string }; key: unknown; body: string }> = []
const ghTracker: { id: string; describe: (...args: unknown[]) => unknown; comment: (...args: unknown[]) => Promise<unknown> } = {
  id: 'github',
  describe: () => ({ backend: 'github', refId: 'FeatherHunter/dsh-mattpocock-skills-deck', name: 'dsh-mattpocock-skills-deck', url: 'https://github.com/FeatherHunter/dsh-mattpocock-skills-deck' }),
  comment: async (repoRef, key, body) => {
    calls.push({ repoRef: repoRef as { refId: string }, key, body: body as string })
    return { ok: true, data: { id: '42', author: { login: 'tester' }, body } }
  },
}
const badTracker = { id: 'gitlab-x', describe: () => ({ backend: 'gitlab-x', refId: 'grp/proj', name: 'proj', url: '' }) }
const githubBudget = { kind: 'two-buckets', countsRequests: true, countsPoints: true, independentBuckets: true }
const offNetworkBudget = { kind: 'off-network', countsRequests: false, countsPoints: false, independentBuckets: false }

let selectResult: unknown = { backendId: 'github', source: 'explicit', canWrite: true, reason: '工作区文件里人显式选过' }
const fakeRegistry = {
  has: (id: string) => id === 'github' || id === 'gitlab-x',
  select: async () => selectResult,
  describe: (_handle: unknown, backendId: string) => ({ backend: backendId, refId: 'FeatherHunter/dsh-mattpocock-skills-deck', name: 'dsh-mattpocock-skills-deck', url: 'https://github.com/FeatherHunter/dsh-mattpocock-skills-deck' }),
  get: (id: string) => (id === 'github' ? ghTracker : badTracker),
  modules: () => [
    { id: 'github', budget: githubBudget },
    { id: 'gitlab-x', budget: offNetworkBudget },
  ],
}

const backendCtxObj = {
  cwd: 'D:/work/repo',
  platform: {
    resolveExecutable: async () => 'gh',
    fs: { resolve: async (r: string) => r, readText: async () => '' },
  },
  fs: null,
  timers: { setTimeout, clearTimeout },
  exec: async () => ({ stdout: '', stderr: '', code: 0 }),
  logEvent: () => {},
  isEnabled: () => false,
  outbound: { acquire: async () => () => {}, isCancelled: () => false, noteWrite: () => {}, reportTransportFailure: () => {}, reportSuccess: () => {} },
}

const openSession = createSessionOpener({
  getTrackerRegistry: async () => fakeRegistry,
  ledger: { spend: () => {}, ensureBackend: () => {} },
  backendCtx: () => backendCtxObj,
  ensureBackend: () => {},
  logCtx: null,
})

const threads = createCommentThreads({
  normCwd: async (c: unknown) => (typeof c === 'string' ? c.trim() : ''),
  selectEarly: async () => selectResult,
  isComposerSelection: () => false,
  getTrackerRegistry: async () => fakeRegistry,
  getPlatform: async () => backendCtxObj.platform,
  ctx: { get: () => null },
  timer: { timeout: (ms: number) => new Promise((r) => setTimeout(r, ms)) },
  DEFAULT_CWD: '',
  errText: (e: unknown) => String((e as { message?: unknown })?.message || e),
  isRateLimitError: () => false,
  getRepoKey: async () => null,
  execProc: async () => ({ ok: true, text: '', code: 0 }),
  fetchIssueIndex: async () => ({ ok: false }),
  issueIndexFromSnapshot: () => ({}),
  setCache: () => {},
  openSession,
  logCtx: null,
} as never)

type EndpointReply = { ok?: boolean; error?: { kind?: string; message?: string } } | null | undefined

const bad = (await threads.handleCommentIssue({ number: 255, cwd: 'D:/work/repo' })) as EndpointReply
check(!!bad && bad.ok === false && bad.error?.kind === 'parse', '缺 body → {ok:false,kind:parse}')

const badN = (await threads.handleCommentIssue({ body: 'hi', cwd: 'D:/work/repo' })) as EndpointReply
check(!!badN && badN.ok === false && badN.error?.kind === 'parse', '缺 number → {ok:false,kind:parse}')

const good = (await threads.handleCommentIssue({ number: 255, body: 'hello #255', cwd: 'D:/work/repo' })) as EndpointReply
check(!!good && good.ok === true, '透传成功 ok=true')
check(calls.length >= 1 && String(calls[0].key) === '255', 'tracker.comment 收到 key=255')
check(calls.length >= 1 && calls[0].body === 'hello #255', 'body 原文透传')
check(calls.length >= 1 && calls[0].repoRef?.refId === 'FeatherHunter/dsh-mattpocock-skills-deck', 'repoRef.refId 由写会话按注册表 describe 补齐')

ghTracker.comment = async () => ({ ok: false, error: { kind: 'auth', message: 'not logged in' } })
const authed = (await threads.handleCommentIssue({ number: 255, body: 'x', cwd: 'D:/work/repo' })) as EndpointReply
check(!!authed && authed.ok === false && authed.error?.kind === 'auth', 'TrackerError{kind:auth} 直透')

selectResult = { backendId: 'gitlab-x', source: 'explicit', canWrite: true, reason: '工作区文件里人显式选过' }
const unsup = (await threads.handleCommentIssue({ number: 255, body: 'y', cwd: 'D:/work/repo' })) as EndpointReply
check(!!unsup && unsup.ok === false && unsup.error?.kind === 'unsupported', '后端无 comment 方法 → kind:unsupported')

selectResult = null
const nosel = (await threads.handleCommentIssue({ number: 255, body: 'z', cwd: 'D:/work/repo' })) as EndpointReply
check(!!nosel && nosel.ok === false && nosel.error?.kind === 'env', 'selection 为空 → kind:env（写会话没开成）')
check(!!nosel && !!nosel.error && /写会话没开成/.test(String(nosel.error.message || '')), '那一句文案说清是写会话没开成')

console.log(failures ? `\n评论透传冒烟失败 ${failures} 项` : '\n评论透传冒烟全部通过')
process.exit(failures ? 1 : 0)
