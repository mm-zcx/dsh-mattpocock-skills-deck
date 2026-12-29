/**
 * tests/r10-mcp-hooks-resilience.test.mts —— R10 薄 MCP 代理、生命周期钩子与 deck_context 容灾回归测试
 *
 * 覆盖四项验收目标：
 *   1. Thin MCP 4s 退避序列、sidecar-unreachable 文案、写操作断连绝不重发与凭证/堆栈脱敏；
 *   2. 多 worktree 并发会话 sessionId 精确匹配（防前缀/嵌套误匹配、盘符大小写、brain/ 穿越过滤、同毫秒刷新）；
 *   3. hooks/sync-workspace.mjs 原子写并发无 .tmp 残留、锁失败清理、坏 JSON 恢复与缺失环境变量 fail-open；
 *   4. deck_context 调用 preflight 时透传非空 refId（repo.refId / opCtx.refId），空值不破坏既有调用形状与金标准回执。
 */

import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'

import {
  createThinMcpIpcClient,
  DEFAULT_IPC_BACKOFF_SCHEDULE_MS,
  DEFAULT_MAX_CONNECT_WAIT_MS,
  isSidecarUnreachablePayload,
  SidecarWriteDisconnectedError,
  type ThinMcpIpcClient,
} from '../src/mcp/ipc-client.js'
import { sanitizeDiagnosticText } from '../src/mcp/ipc-transport.js'
import { createThinMcpServer } from '../src/mcp/server.js'
import { createThinWorkspaceResolver } from '../src/mcp/workspace-resolver.js'
import { createDeckContext } from '../src/deck/tools/context.js'
import { preflightCacheKey } from '../src/tracker/kernel/preflight.js'
import { chooseWorkspace, makeDecideStub } from './lib/deck-decide-stub.js'

const execFileAsync = promisify(execFile)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOOK_SCRIPT = path.join(REPO_ROOT, 'hooks', 'sync-workspace.mjs')

function makeTempDir(tag: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `msd-r10-${tag}-`))
}

function writeDiscovery(discoveryPath: string, port: number, instanceId = 'inst-r10', pid = process.pid): void {
  fs.mkdirSync(path.dirname(discoveryPath), { recursive: true })
  fs.writeFileSync(
    discoveryPath,
    JSON.stringify({
      schemaVersion: 1,
      host: '127.0.0.1',
      port,
      pid,
      instanceId,
      token: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      pluginVersion: '2.0.0',
      startedAt: Date.now(),
    }),
    'utf8',
  )
}

async function closeServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

test('1. Thin MCP 4s 退避、sidecar-unreachable 指引、写断连禁重发与脱敏', async (t) => {
  const root = makeTempDir('ipc')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  // 1a. 默认退避阶梯累计刚好 4000ms
  const sum = DEFAULT_IPC_BACKOFF_SCHEDULE_MS.reduce((acc, n) => acc + n, 0)
  assert.equal(DEFAULT_MAX_CONNECT_WAIT_MS, 4000)
  assert.equal(sum, 4000)

  // 1b. sidecar-unreachable 明确告知「尚未发往 Sidecar」
  const discPath = path.join(root, 'sidecar-ipc.json')
  const unreachableClient = createThinMcpIpcClient({
    discoveryFilePath: discPath,
    backoffScheduleMs: [10, 20],
    maxConnectWaitMs: 60,
  })
  const unreachable = await unreachableClient.checkHealth()
  assert.equal(isSidecarUnreachablePayload(unreachable), true)
  if (isSidecarUnreachablePayload(unreachable)) {
    assert.ok(unreachable.message.includes('60ms'), '自定义退避窗口应反映真实等待时间')
    assert.ok(unreachable.message.includes('尚未发往 Sidecar'), '不可达提示应明确尚未发往 Sidecar')
    assert.equal(unreachable.hints.length, 3)
  }

  // 1c. isProcessAlive 抛出异常时不得向调用方泄露裸堆栈
  writeDiscovery(discPath, 19999)
  const diagnostics: string[] = []
  const throwingProbeClient = createThinMcpIpcClient({
    discoveryFilePath: discPath,
    backoffScheduleMs: [10],
    maxConnectWaitMs: 40,
    isProcessAlive: () => {
      throw new Error('probe boom Bearer sk-secret-123456\n    at secretFn (C:/foo/bar.ts:1:1)')
    },
    onDiagnostic: (e) => diagnostics.push(e.message),
  })
  const probeRes = await throwingProbeClient.checkHealth()
  assert.equal(isSidecarUnreachablePayload(probeRes), true)
  assert.ok(diagnostics.some((m) => m.includes('Bearer ***') && !m.includes('sk-secret-123456') && !m.includes('at secretFn')))

  // 1d. 写操作在发出后遭遇连接中断：必须抛出 SidecarWriteDisconnectedError 且仅发出 1 次请求
  let writeHits = 0
  const server = http.createServer((req, res) => {
    if (req.url === '/ipc/v1/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, data: { pid: process.pid, instanceId: 'inst-r10', version: '2.0.0', uptimeMs: 1, webPort: 0 } }))
      return
    }
    if (req.url === '/ipc/v1/deck.exec') {
      writeHits += 1
      req.resume()
      req.on('end', () => {
        res.socket?.destroy()
      })
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => closeServer(server))
  const port = (server.address() as { port: number }).port
  writeDiscovery(discPath, port)

  const liveClient = createThinMcpIpcClient({
    discoveryFilePath: discPath,
    backoffScheduleMs: [10, 20, 40],
    maxConnectWaitMs: 200,
    requestTimeoutMs: 2000,
  })
  await assert.rejects(
    () => liveClient.execDeckTool({ tool: 'deck_issue_create', args: { title: 'x' }, cwd: root, sessionId: 's1' }),
    (err: unknown) => {
      assert.equal(err instanceof SidecarWriteDisconnectedError, true)
      const discErr = err as SidecarWriteDisconnectedError
      assert.equal(discErr.code, 'write_disconnected_after_send')
      assert.ok(discErr.message.includes('先查询确认落盘状态'))
      assert.ok(discErr.message.includes('严禁自动重发'))
      return true
    },
  )
  assert.equal(writeHits, 1, '写操作发出后断连严禁自动重发')

  // 1e. sanitizeDiagnosticText 脱敏 Bearer 与堆栈
  const cleaned = sanitizeDiagnosticText('fail Bearer abc.def.ghi token=xyz123\n    at secret (file.ts:9:2)')
  assert.equal(cleaned.includes('abc.def.ghi'), false)
  assert.equal(cleaned.includes('xyz123'), false)
  assert.equal(cleaned.includes('at secret'), false)
  assert.ok(cleaned.includes('Bearer ***'))

  // 1f. MCP server 对畸形 ok:true 响应与未捕获异常均友好收口，不抛裸栈
  const stderrLines: string[] = []
  const weirdIpc = {
    async execDeckTool() {
      return { ok: true, data: {} }
    },
  } as unknown as ThinMcpIpcClient
  const thin = createThinMcpServer({
    dataDir: root,
    env: {},
    ipcClient: weirdIpc,
    stderrWrite: (line) => stderrLines.push(line),
  })
  t.after(() => thin.close())
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handler = (thin.server as any)._requestHandlers.get(CallToolRequestSchema.shape.method.value)
  const malformedRes = await handler({
    method: 'tools/call',
    params: { name: 'deck_issue_list', arguments: { cwd: root } },
  })
  assert.equal(malformedRes.isError, true)
  assert.equal(malformedRes.structuredContent.error, 'invalid_sidecar_response')
})

test('2. workspace-resolver 多 worktree 并发会话精确匹配与 brain/ 穿越过滤', async (t) => {
  const root = makeTempDir('resolver')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const dataDir = path.join(root, 'plugin_data')
  const repoMain = path.join(root, 'Repo')
  const repoWt = path.join(root, 'Repo-wt')
  const repoSub = path.join(root, 'Repo', 'sub')
  const brainDir = path.join(root, '.gemini', 'antigravity', 'brain', 'sess-1', 'scratch')
  const brainTraversal = path.join(root, '.gemini', 'antigravity', 'worktrees', 'x', '..', '..', 'brain', 'sess-2')
  const validWt = path.join(root, '.gemini', 'antigravity', 'worktrees', 'proj', 'swarm-a')
  for (const dir of [dataDir, repoMain, repoWt, repoSub, brainDir, validWt]) {
    fs.mkdirSync(dir, { recursive: true })
  }

  const statePath = path.join(dataDir, 'host-workspace.json')
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      cwd: brainTraversal,
      conversationId: 'conv-top',
      workspacePaths: [brainDir, repoMain],
      byConversation: {
        'conv-main': { cwd: repoMain, workspacePaths: [repoMain], updatedAt: 100 },
        'conv-wt-primary': { cwd: repoWt, workspacePaths: [repoWt], updatedAt: 120 },
        'conv-multi-secondary': { cwd: repoMain, workspacePaths: [repoMain, repoWt], updatedAt: 999 },
        'conv-sub': { cwd: repoSub, workspacePaths: [repoSub], updatedAt: 300 },
        'conv-valid-wt': { cwd: validWt, workspacePaths: [validWt], updatedAt: 400 },
        'conv-brain-fallback': { cwd: brainTraversal, workspacePaths: [brainDir, validWt], updatedAt: 500 },
        'conv-nan-ts': { cwd: repoMain, updatedAt: Number.NaN },
      },
    }),
    'utf8',
  )

  const resolver = createThinWorkspaceResolver({ dataDir, env: {} })

  // 顶层 cwd 为 brain/ 穿越路径时仍能过滤掉，回落到合法 repoMain
  assert.equal(await resolver.resolveCwd(), repoMain)
  // 对话主 cwd 为 brain/ 时回落到该对话自己的 workspacePaths，而不窜到顶层 repoMain
  assert.equal(await resolver.resolveCwd(undefined, { conversationId: 'conv-brain-fallback' }), validWt)
  // 原型键不得引起报错或命中内置属性
  assert.equal(await resolver.resolveCwd(undefined, { conversationId: 'toString' }), repoMain)

  // 主 cwd 精确匹配优先于多根会话的次目录（即使次目录 updatedAt 更新）
  assert.equal(await resolver.resolveSessionId(repoWt), 'conv-wt-primary')
  // 同前缀与嵌套目录严格隔离
  assert.equal(await resolver.resolveSessionId(repoSub), 'conv-sub')
  assert.equal(await resolver.resolveSessionId(repoMain), 'conv-multi-secondary')
  assert.equal(await resolver.resolveSessionId(validWt), 'conv-valid-wt')
  assert.equal(await resolver.resolveSessionId(path.join(root, 'Repo-other')), '')

  // Windows 盘符大小写与尾斜杠归一化一致
  if (process.platform === 'win32') {
    const flipped = `${repoWt[0].toLowerCase()}${repoWt.slice(1).replace(/\\/g, '/')}/`
    assert.equal(await resolver.resolveSessionId(flipped), 'conv-wt-primary')
  }

  // 同毫秒内容变更（size 变化）必须刷新缓存，不得读到旧会话
  const updatedJson = JSON.stringify({
    cwd: repoWt,
    conversationId: 'conv-wt-fresh',
    workspacePaths: [repoWt],
    byConversation: {
      'conv-wt-fresh': { cwd: repoWt, workspacePaths: [repoWt], updatedAt: 2000 },
    },
  })
  const prevStat = fs.statSync(statePath)
  const tmpReplace = `${statePath}.replace.tmp`
  fs.writeFileSync(tmpReplace, updatedJson, 'utf8')
  fs.utimesSync(tmpReplace, prevStat.atime, prevStat.mtime)
  fs.renameSync(tmpReplace, statePath)
  assert.equal(await resolver.resolveSessionId(repoWt), 'conv-wt-fresh')
})

test('3. hooks/sync-workspace.mjs 原子写并发无 .tmp 残留、坏 JSON 恢复与缺失环境变量 fail-open', async (t) => {
  const root = makeTempDir('hook')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const dataDir = path.join(root, 'plugin_data')
  const repoA = path.join(root, 'RepoA')
  const repoB = path.join(root, 'RepoB')
  const brainTraversal = path.join(root, '.gemini', 'antigravity', 'worktrees', 'x', '..', '..', 'brain', 'bad')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(repoA, { recursive: true })
  fs.mkdirSync(repoB, { recursive: true })

  const statePath = path.join(dataDir, 'host-workspace.json')

  // 3a. 畸形 stdin 均 100% fail-open 输出 {}
  for (const rawInput of ['', '   ', '{not-json', 'null', '[]', '123', '"str"']) {
    const out = execFileSync(process.execPath, [HOOK_SCRIPT], {
      input: rawInput,
      encoding: 'utf8',
      env: { ...process.env, PLUGIN_DATA: dataDir },
    })
    assert.equal(out.trim(), '{}')
  }

  // 3b. 缺失所有环境变量时仍零崩溃 fail-open
  const minimalEnv: NodeJS.ProcessEnv = {
    PLUGIN_DATA: '',
    ANTIGRAVITY_SIDECAR_APP_DATA_DIR: '',
    ANTIGRAVITY_EXECUTABLE_DATA_DIR: '',
    USERPROFILE: '',
    HOME: '',
    PATH: process.env.PATH,
  }
  const missingEnvOut = execFileSync(process.execPath, [HOOK_SCRIPT], {
    input: JSON.stringify({ hookEventName: 'SessionStart', conversationId: 'c0', cwd: repoA }),
    encoding: 'utf8',
    env: minimalEnv,
  })
  assert.equal(missingEnvOut.trim(), '{}')

  // 3c. 坏 JSON 与 brain/ 穿越路径恢复
  fs.writeFileSync(statePath, '{corrupted json', 'utf8')
  execFileSync(process.execPath, [HOOK_SCRIPT], {
    input: JSON.stringify({
      hookEventName: 'SessionStart',
      conversationId: 'c-recover',
      cwd: brainTraversal,
      workspacePaths: [brainTraversal, repoA],
    }),
    encoding: 'utf8',
    env: { ...process.env, PLUGIN_DATA: dataDir },
  })
  const recovered = JSON.parse(fs.readFileSync(statePath, 'utf8')) as { cwd: string; workspacePaths: string[] }
  assert.equal(recovered.cwd, repoA)
  assert.deepEqual(recovered.workspacePaths, [repoA])

  // 3d. 并发写入后 host-workspace.json 合法且零 .tmp 垃圾残留
  await Promise.all(
    Array.from({ length: 6 }, (_, i) => {
      const child = execFileAsync(process.execPath, [HOOK_SCRIPT], {
        env: { ...process.env, PLUGIN_DATA: dataDir },
      })
      child.child.stdin?.end(
        JSON.stringify({
          hookEventName: 'SessionStart',
          conversationId: `c-par-${i}`,
          cwd: i % 2 === 0 ? repoA : repoB,
        }),
      )
      return child
    }),
  )
  const afterConcurrent = JSON.parse(fs.readFileSync(statePath, 'utf8')) as { cwd: string }
  assert.ok(afterConcurrent.cwd === repoA || afterConcurrent.cwd === repoB)
  const leftTmps = fs.readdirSync(dataDir).filter((f) => f.endsWith('.tmp'))
  assert.deepEqual(leftTmps, [], '并发原子写后不得遗留 .tmp 临时文件')

  // 3e. rename 目标异常（用同名目录制造 EISDIR/EPERM）时 fail-open 且清理 .tmp
  const blockedDataDir = path.join(root, 'blocked_data')
  fs.mkdirSync(path.join(blockedDataDir, 'host-workspace.json'), { recursive: true })
  const blockedOut = execFileSync(process.execPath, [HOOK_SCRIPT], {
    input: JSON.stringify({ hookEventName: 'SessionStart', conversationId: 'c-block', cwd: repoA }),
    encoding: 'utf8',
    env: { ...process.env, PLUGIN_DATA: blockedDataDir },
  })
  assert.equal(blockedOut.trim(), '{}')
  const blockedTmps = fs.readdirSync(blockedDataDir).filter((f) => f.endsWith('.tmp'))
  assert.deepEqual(blockedTmps, [], 'rename 失败异常分支不得遗留 .tmp 临时文件')
})

test('4. deck_context 调用 preflight 时透传非空 refId 以对齐缓存键', async () => {
  const seenHandles: Array<Record<string, unknown>> = []
  const cwd = path.resolve(REPO_ROOT)
  chooseWorkspace(cwd, 'stub')

  const mkDeps = (refId: string, opCtxRefId?: string) => {
    const tracker = {
      async preflight(handle: Record<string, unknown>) {
        seenHandles.push(handle)
        return { ok: true }
      },
      async list() {
        return { ok: true, data: [] }
      },
    }
    const registry = {
      select: async () => ({
        backendId: 'stub',
        source: 'explicit',
        ref: { backend: 'stub', refId, name: refId, url: '' },
        pending: false,
      }),
      get: () => tracker,
      has: () => true,
      modules: () => [{ id: 'stub', budget: { kind: 'off-network', countsRequests: false, countsPoints: false, independentBuckets: false } }],
      describe: () => ({ backend: 'stub', refId, name: refId, url: '' }),
    }
    return {
      registry,
      decideBackend: makeDecideStub(registry),
      estimate: () => ({ points: 1, requests: 1, tickets: 0, withinCallCap: true, shards: 1, perShard: 60, text: '' }),
      costInputFrom: () => ({ tool: 'deck_context' }),
      backendCtx: opCtxRefId ? { refId: opCtxRefId } : {},
      handleFor: (s: { cwd?: string }) => ({ cwd: s?.cwd || '' }),
      canonicalKey: async (raw: string) => raw,
      workspaceKeyOf: () => 'ws-r10',
      toolTimeoutMs: 2000,
      toolMarginMs: 500,
      now: () => Date.now(),
    }
  }

  const exec = { agent: { session: { cwd, id: 's-r10' } } }

  // 4a. repo.refId 非空：透传 { cwd, refId }，缓存键与调用方一致
  const ctxWithRef = createDeckContext(mkDeps('owner/repo'))
  const resWithRef = (await ctxWithRef.run(exec, {})) as { ok: boolean; status: string }
  assert.equal(resWithRef.ok, true)
  assert.equal(resWithRef.status, 'ok')
  assert.deepEqual(seenHandles[0], { cwd, refId: 'owner/repo' })
  assert.equal(
    preflightCacheKey('stub', cwd, seenHandles[0].refId),
    preflightCacheKey('stub', cwd, 'owner/repo'),
  )

  // 4b. repo.refId 为空且无 opCtx.refId：保持 { cwd } 原样
  const ctxNoRef = createDeckContext(mkDeps('   '))
  await ctxNoRef.run(exec, {})
  assert.deepEqual(seenHandles[1], { cwd })
  assert.equal('refId' in seenHandles[1], false)

  // 4c. repo.refId 为空但 opCtx.refId 非空：回落透传 opCtx.refId
  const ctxOpRef = createDeckContext(mkDeps('', 'org/from-ctx'))
  await ctxOpRef.run(exec, {})
  assert.deepEqual(seenHandles[2], { cwd, refId: 'org/from-ctx' })
})
