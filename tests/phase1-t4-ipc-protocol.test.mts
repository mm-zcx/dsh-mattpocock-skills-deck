/**
 * tests/phase1-t4-ipc-protocol.test.mts
 *
 * 阶段一实施票 #04 内部 IPC 通道、原子发现文件与薄 MCP 容灾客户端协议验收测试：
 *   1. 安全与路由：401 缺/错令牌拦截、403 非法 Host 防 DNS Rebinding、诊断日志零令牌原文、4 条精确路由与方法校验；
 *   2. 原子发现文件：唯一临时文件原子替换、Windows EPERM/EACCES 锁重试、旧实例晚退不误删新实例发现文件；
 *   3. 陈旧/PID 复用识别：ESRCH 死 PID 快速剪枝、/ipc/v1/health instanceId/pid 不匹配自动跳过并重读切换；
 *   4. 真实双进程容灾：SIGKILL 强杀 Sidecar 子进程并在新端口拉起新子进程，只读调用在退避窗口内自动换端口重连；
 *   5. 写操作防重复铁律：服务端收到写请求后立即断连或超时，验证服务端严格只执行 1 次、客户端绝不重发并抛明确中文提示；
 *   6. 无 Sidecar 诚实降级：超过退避上限返回结构化 `sidecar-unreachable` 负载，绝不启动进程内宿主。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import * as crypto from 'node:crypto'
import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  apiErr,
  apiOk,
  DISCOVERY_SCHEMA_VERSION,
  IPC_ROUTES,
  IPC_WRITE_DECK_TOOLS,
  isDiscoveryFile,
  type DiscoveryFile,
} from '../src/shared/api-contract/index.js'
import {
  atomicWriteDiscoveryFile,
  startInternalIpcServer,
  type IpcDiagnosticEvent,
} from '../src/server/http/index.js'
import {
  createThinMcpIpcClient,
  isSidecarUnreachablePayload,
  SidecarWriteDisconnectedError,
} from '../src/mcp/index.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TS_HOOK_URL = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'ts-hook.mts')).href
const HTTP_INDEX_URL = pathToFileURL(path.join(REPO_ROOT, 'src', 'server', 'http', 'index.ts')).href

function rawHttpRequest(opts: {
  port: number
  method: string
  path: string
  headers?: Record<string, string>
  body?: string
}): Promise<{ statusCode: number; bodyText: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: opts.port,
        method: opts.method,
        path: opts.path,
        headers: opts.headers,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            bodyText: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    if (opts.body !== undefined) req.end(opts.body)
    else req.end()
  })
}

async function spawnRealSidecarChild(params: {
  dataDir: string
  pluginVersion?: string
  markerFile?: string
}): Promise<{
  pid: number
  port: number
  instanceId: string
  killHard: () => Promise<void>
  stopGraceful: () => Promise<number | null>
}> {
  const script = `
    import * as fsp from 'node:fs/promises';
    import { startInternalIpcServer } from ${JSON.stringify(HTTP_INDEX_URL)};

    const dataDir = process.env.TEST_IPC_DATA_DIR;
    const markerFile = process.env.TEST_IPC_MARKER_FILE || '';
    const srv = await startInternalIpcServer({
      dataDir,
      pluginVersion: process.env.TEST_IPC_VERSION || '2.0.0-e2e',
      handlers: {
        health: () => ({
          nodeVersion: process.versions.node,
          electronVersion: null,
          sqliteAvailable: true,
        }),
        deckExec: async (req) => {
          if (markerFile) {
            await fsp.appendFile(markerFile, JSON.stringify({ pid: process.pid, instanceId: srv.instanceId, tool: req.tool }) + '\\n', 'utf8');
          }
          return {
            content: [{ type: 'text', text: 'child:' + srv.instanceId + ':' + req.tool }],
            structuredContent: { pid: process.pid, instanceId: srv.instanceId, port: srv.port, tool: req.tool },
          };
        },
        statusBarRead: async (req) => ({
          cwd: req.cwd || '/demo',
          workspaceName: 'demo-ws',
          backendId: 'markdown',
          counts: { ready: 2, bugs: 1, diagnostics: 0, checksPassed: 4, checksTotal: 4 },
          prefs: { statusBarAuto: '1' },
          updatedAt: Date.now(),
        }),
        prefsMutate: async (req) => ({
          prefs: req.action === 'set' ? { [req.key]: req.value } : {},
        }),
      },
    });

    process.stdout.write('READY:' + JSON.stringify({ pid: srv.pid, port: srv.port, instanceId: srv.instanceId }) + '\\n');

    const shutdown = async () => {
      await srv.close();
      process.exit(0);
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
    process.on('message', (msg) => {
      if (msg === 'shutdown') void shutdown();
    });
    setInterval(() => {}, 60000);
  `

  const child = spawn(process.execPath, ['--import', TS_HOOK_URL, '--input-type=module', '-e', script], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      TEST_IPC_DATA_DIR: params.dataDir,
      TEST_IPC_VERSION: params.pluginVersion ?? '2.0.0-e2e',
      TEST_IPC_MARKER_FILE: params.markerFile ?? '',
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  })

  let stderrBuf = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderrBuf += chunk.toString('utf8')
  })

  let exited = false
  let exitCodeVal: number | null = null
  const exitPromise = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => {
      exited = true
      exitCodeVal = code
      resolve(code)
    })
  })

  const ready = await new Promise<{ pid: number; port: number; instanceId: string }>((resolve, reject) => {
    let stdoutBuf = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`等待 Sidecar 子进程就绪超时；stderr=${stderrBuf}`))
    }, 10000)

    const onEarlyExit = (code: number | null) => {
      clearTimeout(timer)
      reject(new Error(`Sidecar 子进程提前退出 code=${code}; stderr=${stderrBuf}`))
    }
    child.once('exit', onEarlyExit)

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf8')
      const idx = stdoutBuf.indexOf('\n')
      if (idx >= 0) {
        const line = stdoutBuf.slice(0, idx).trim()
        if (line.startsWith('READY:')) {
          clearTimeout(timer)
          child.off('exit', onEarlyExit)
          resolve(JSON.parse(line.slice('READY:'.length)) as { pid: number; port: number; instanceId: string })
        }
      }
    })
  })

  const waitExit = () => {
    if (exited || child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve(exitCodeVal ?? child.exitCode)
    }
    return exitPromise
  }

  return {
    pid: ready.pid,
    port: ready.port,
    instanceId: ready.instanceId,
    killHard: async () => {
      if (!exited && child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
      }
      await waitExit()
    },
    stopGraceful: async () => {
      if (!exited && child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') {
          child.send('shutdown')
        } else {
          child.kill('SIGTERM')
        }
      }
      return await waitExit()
    },
  }
}

test('1. 安全防线（401 令牌 / 403 非法 Host / 诊断日志零令牌原文）与 4 条精确路径路由', async (t) => {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-ipc-t4-sec-'))
  t.after(async () => {
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  })

  const diagnostics: IpcDiagnosticEvent[] = []
  const stderrLines: string[] = []
  const prefsStore: Record<string, string> = { bar: 'on' }

  const srv = await startInternalIpcServer({
    dataDir,
    pluginVersion: '2.0.0-test',
    onDiagnostic: (e) => diagnostics.push(e),
    stderrWrite: (line) => stderrLines.push(line),
    handlers: {
      health: () => ({
        nodeVersion: process.versions.node,
        electronVersion: null,
        sqliteAvailable: true,
      }),
      deckExec: (req) => {
        if (req.tool === 'deck_issue_get') {
          return apiErr('workspace_not_found', '测试透传业务错误', { detail: { cwd: req.cwd } })
        }
        return {
          content: [{ type: 'text', text: `ok:${req.tool}` }],
        }
      },
      statusBarRead: (req) => ({
        cwd: req.cwd ?? '/tmp/demo',
        workspaceName: 'demo',
        backendId: 'markdown',
        counts: { ready: 3, bugs: 1, diagnostics: 0, checksPassed: 5, checksTotal: 5 },
        prefs: { ...prefsStore },
        updatedAt: 1765270000000,
      }),
      prefsMutate: (req) => {
        if (req.action === 'set') prefsStore[req.key] = req.value
        else if (req.action === 'remove') delete prefsStore[req.key]
        return { prefs: { ...prefsStore } }
      },
    },
  })
  t.after(async () => {
    await srv.close()
  })

  assert.equal(srv.host, '127.0.0.1')
  assert.match(srv.token, /^[0-9a-f]{64}$/)

  // 1a. 缺少令牌 / 长度不等错误令牌 / 等长错误令牌 -> 一律 401 + auth_required
  const noAuth = await rawHttpRequest({ port: srv.port, method: 'GET', path: IPC_ROUTES.health.path })
  assert.equal(noAuth.statusCode, 401)
  assert.equal(JSON.parse(noAuth.bodyText).error.code, 'auth_required')

  const shortAuth = await rawHttpRequest({
    port: srv.port,
    method: 'GET',
    path: IPC_ROUTES.health.path,
    headers: { Authorization: 'Bearer short' },
  })
  assert.equal(shortAuth.statusCode, 401)

  const sameLenBadToken = (srv.token[0] === '0' ? '1' : '0') + srv.token.slice(1)
  const wrongSameLen = await rawHttpRequest({
    port: srv.port,
    method: 'GET',
    path: IPC_ROUTES.health.path,
    headers: { Authorization: `Bearer ${sameLenBadToken}` },
  })
  assert.equal(wrongSameLen.statusCode, 401)
  assert.equal(JSON.parse(wrongSameLen.bodyText).error.code, 'auth_required')

  // 1b. 非法 Host 头（DNS Rebinding 攻击）即使携带正确令牌也必须返回 403
  for (const evilHost of ['evil.example.com', 'evil.local:1234', '192.168.1.5:8080', '127.0.0.1:99999']) {
    const res = await rawHttpRequest({
      port: srv.port,
      method: 'GET',
      path: IPC_ROUTES.health.path,
      headers: {
        Host: evilHost,
        Authorization: `Bearer ${srv.token}`,
      },
    })
    assert.equal(res.statusCode, 403, `Host=${evilHost} 必须被 403 拦截`)
    assert.equal(JSON.parse(res.bodyText).error.code, 'auth_required')
  }

  // 1c. localhost 与 127.0.0.1 回环 Host 放行
  const localhostOk = await rawHttpRequest({
    port: srv.port,
    method: 'GET',
    path: IPC_ROUTES.health.path,
    headers: {
      Host: `localhost:${srv.port}`,
      Authorization: `Bearer ${srv.token}`,
    },
  })
  assert.equal(localhostOk.statusCode, 200)

  // 1d. 诊断日志与 stderr 零令牌原文泄露
  const allLogs = JSON.stringify(diagnostics) + '\n' + stderrLines.join('\n')
  assert.equal(allLogs.includes(srv.token), false, '诊断日志绝不允许出现 Bearer 令牌原文')
  assert.equal(allLogs.includes(sameLenBadToken), false, '诊断日志绝不允许记录调用方提交的令牌原文')
  assert.equal(noAuth.bodyText.includes(srv.token), false)

  // 1e. 4 条精确路由与客户端强类型调用 + 404/405 边界
  const client = createThinMcpIpcClient({ dataDir })
  const h = await client.checkHealth()
  assert.equal('ok' in h && h.ok, true)
  if ('ok' in h && h.ok) {
    assert.equal(h.data.pid, process.pid)
    assert.equal(h.data.instanceId, srv.instanceId)
    assert.equal(h.data.runtime.sqliteAvailable, true)
  }

  const execOk = await client.execDeckTool({ tool: 'deck_context', cwd: '/repo' })
  assert.deepEqual(execOk, { ok: true, data: { content: [{ type: 'text', text: 'ok:deck_context' }] } })

  const execBizErr = await client.execDeckTool({ tool: 'deck_issue_get', cwd: '/missing' })
  assert.equal('ok' in execBizErr && execBizErr.ok, false)
  if ('ok' in execBizErr && !execBizErr.ok) {
    assert.equal(execBizErr.error.code, 'workspace_not_found')
  }

  const bar = await client.readStatusBar({ cwd: '/repo' })
  assert.equal('ok' in bar && bar.ok, true)
  if ('ok' in bar && bar.ok) {
    assert.equal(bar.data.counts.ready, 3)
  }

  const prefsAfterSet = await client.mutatePrefs({ action: 'set', key: 'mode', value: 'compact' })
  assert.deepEqual(prefsAfterSet, { ok: true, data: { prefs: { bar: 'on', mode: 'compact' } } })

  const wrongMethod = await rawHttpRequest({
    port: srv.port,
    method: 'POST',
    path: IPC_ROUTES.health.path,
    headers: { Authorization: `Bearer ${srv.token}` },
  })
  assert.equal(wrongMethod.statusCode, 405)

  const unknownRoute = await rawHttpRequest({
    port: srv.port,
    method: 'POST',
    path: '/ipc/v1/not.exists',
    headers: { Authorization: `Bearer ${srv.token}` },
  })
  assert.equal(unknownRoute.statusCode, 404)
})

test('2. 原子发现文件权限/EPERM 重试与旧实例晚退不误删新实例发现文件', async (t) => {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-ipc-t4-atomic-'))
  t.after(async () => {
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  })

  // 2a. 模拟 Windows rename EPERM 读锁重试 3 次后成功落盘，且无残留临时文件
  const customDiscPath = path.join(dataDir, 'retry-test', 'sidecar-ipc.json')
  const sampleDisc: DiscoveryFile = {
    schemaVersion: DISCOVERY_SCHEMA_VERSION,
    pid: process.pid,
    instanceId: crypto.randomUUID(),
    startedAt: Date.now(),
    host: '127.0.0.1',
    port: 43210,
    token: crypto.randomBytes(32).toString('hex'),
    pluginVersion: '2.0.0',
  }
  let renameAttempts = 0
  await atomicWriteDiscoveryFile(customDiscPath, sampleDisc, {
    retryDelaysMs: [10, 10, 10, 10, 10],
    renameFn: async (oldP, newP) => {
      renameAttempts += 1
      if (renameAttempts <= 3) {
        const err = new Error('simulated EPERM lock') as NodeJS.ErrnoException
        err.code = 'EPERM'
        throw err
      }
      await fsp.rename(oldP, newP)
    },
  })
  assert.equal(renameAttempts, 4)
  const readBack = JSON.parse(await fsp.readFile(customDiscPath, 'utf8'))
  assert.equal(isDiscoveryFile(readBack), true)
  const retryEntries = await fsp.readdir(path.dirname(customDiscPath))
  assert.deepEqual(retryEntries, ['sidecar-ipc.json'])

  // 2b. 起实例 A -> 起实例 B 覆盖发现文件 -> 晚关实例 A 不得误删实例 B 的发现文件
  const liveDir = path.join(dataDir, 'live')
  const instA = await startInternalIpcServer({
    dataDir: liveDir,
    handlers: {
      deckExec: () => ({ content: [{ type: 'text', text: 'A' }] }),
      statusBarRead: () => ({
        cwd: '/a',
        workspaceName: 'a',
        backendId: null,
        counts: { ready: 0, bugs: 0, diagnostics: 0, checksPassed: 0, checksTotal: 0 },
        prefs: {},
        updatedAt: Date.now(),
      }),
      prefsMutate: () => ({ prefs: {} }),
    },
  })

  if (process.platform !== 'win32') {
    const dirStat = await fsp.stat(liveDir)
    const fileStat = await fsp.stat(instA.discoveryPath)
    assert.equal(dirStat.mode & 0o777, 0o700)
    assert.equal(fileStat.mode & 0o777, 0o600)
  }

  const instB = await startInternalIpcServer({
    dataDir: liveDir,
    handlers: {
      deckExec: () => ({ content: [{ type: 'text', text: 'B' }] }),
      statusBarRead: () => ({
        cwd: '/b',
        workspaceName: 'b',
        backendId: null,
        counts: { ready: 0, bugs: 0, diagnostics: 0, checksPassed: 0, checksTotal: 0 },
        prefs: {},
        updatedAt: Date.now(),
      }),
      prefsMutate: () => ({ prefs: {} }),
    },
  })

  // 确认磁盘上已是实例 B
  const diskAfterB = JSON.parse(await fsp.readFile(instB.discoveryPath, 'utf8')) as DiscoveryFile
  assert.equal(diskAfterB.instanceId, instB.instanceId)

  // 旧实例 A 晚退：绝不允许删除属于 B 的发现文件
  await instA.close()
  const diskAfterAClose = JSON.parse(await fsp.readFile(instB.discoveryPath, 'utf8')) as DiscoveryFile
  assert.equal(diskAfterAClose.instanceId, instB.instanceId, '旧实例 A 晚退不得误删新实例 B 的发现文件')

  // 新实例 B 正常退出：应清理属于自身的发现文件
  await instB.close()
  await assert.rejects(() => fsp.access(instB.discoveryPath))
})

test('3. 模拟陈旧 ESRCH 与 PID 复用（instanceId 不匹配）自动重读切换至新实例', async (t) => {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-ipc-t4-stale-'))
  t.after(async () => {
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  })

  const discoveryPath = path.join(dataDir, 'sidecar-ipc.json')

  // 3a. 先放一个已死 PID 的陈旧发现文件（同时起一个不同 instanceId 的假服务监听在那个端口上，证明 ESRCH 跳过建连）
  const wrongServer = await startInternalIpcServer({
    dataDir: path.join(dataDir, 'other-dir'),
    handlers: {
      deckExec: () => ({ content: [{ type: 'text', text: 'wrong' }] }),
      statusBarRead: () => ({
        cwd: '/w',
        workspaceName: 'w',
        backendId: null,
        counts: { ready: 0, bugs: 0, diagnostics: 0, checksPassed: 0, checksTotal: 0 },
        prefs: {},
        updatedAt: Date.now(),
      }),
      prefsMutate: () => ({ prefs: {} }),
    },
  })
  t.after(async () => {
    await wrongServer.close()
  })

  // 写入陈旧发现文件：使用一个存活的 fakePid 测试 PID 复用拦截（返回不同 instanceId）
  const mismatchedDiscovery: DiscoveryFile = {
    schemaVersion: 1,
    pid: process.pid,
    instanceId: crypto.randomUUID(), // 与 wrongServer.instanceId 不一致，模拟 PID 复用
    startedAt: Date.now(),
    host: '127.0.0.1',
    port: wrongServer.port,
    token: wrongServer.token,
    pluginVersion: '2.0.0',
  }
  await atomicWriteDiscoveryFile(discoveryPath, mismatchedDiscovery)

  let realServer: Awaited<ReturnType<typeof startInternalIpcServer>> | null = null
  t.after(async () => {
    if (realServer) await realServer.close()
  })

  // 90ms 后先切换到死 PID（模拟进程刚退出但磁盘还没更新），再在 180ms 后启动真服务
  const deadPid = 999_999_991
  const t1 = setTimeout(async () => {
    await atomicWriteDiscoveryFile(discoveryPath, {
      ...mismatchedDiscovery,
      pid: deadPid,
    })
  }, 60)
  const t2 = setTimeout(async () => {
    realServer = await startInternalIpcServer({
      dataDir,
      handlers: {
        deckExec: (req) => ({ content: [{ type: 'text', text: `real:${req.tool}` }] }),
        statusBarRead: () => ({
          cwd: '/real',
          workspaceName: 'real',
          backendId: 'markdown',
          counts: { ready: 1, bugs: 0, diagnostics: 0, checksPassed: 1, checksTotal: 1 },
          prefs: {},
          updatedAt: Date.now(),
        }),
        prefsMutate: () => ({ prefs: {} }),
      },
    })
  }, 150)
  t.after(() => {
    clearTimeout(t1)
    clearTimeout(t2)
  })

  const diagnostics: string[] = []
  const client = createThinMcpIpcClient({
    dataDir,
    backoffScheduleMs: [50, 80, 120, 200, 300],
    maxConnectWaitMs: 2500,
    isProcessAlive: (pid) => pid !== deadPid,
    onDiagnostic: (e) => diagnostics.push(e.event),
  })

  const res = await client.execDeckTool({ tool: 'deck_context' })
  assert.deepEqual(res, { ok: true, data: { content: [{ type: 'text', text: 'real:deck_context' }] } })
  assert.equal(diagnostics.includes('ipc_health_identity_mismatch'), true, '必须识别出 PID 复用导致的 instanceId 不匹配')
})

test('4. 真实双进程端到端：强杀 Sidecar 子进程后换新端口拉起新子进程，只读调用退避自动重连', async (t) => {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-ipc-t4-proc-'))
  t.after(async () => {
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  })

  const child1 = await spawnRealSidecarChild({ dataDir, pluginVersion: '2.0.0-p1' })
  let child2: Awaited<ReturnType<typeof spawnRealSidecarChild>> | null = null
  t.after(async () => {
    await child1.killHard().catch(() => {})
    if (child2) await child2.killHard().catch(() => {})
  })

  const client = createThinMcpIpcClient({ dataDir })
  const res1 = await client.execDeckTool({ tool: 'deck_context', cwd: '/ws-e2e' })
  assert.equal('ok' in res1 && res1.ok, true)
  if ('ok' in res1 && res1.ok) {
    assert.equal(res1.data.structuredContent?.instanceId, child1.instanceId)
    assert.equal(res1.data.structuredContent?.pid, child1.pid)
    assert.equal(res1.data.structuredContent?.port, child1.port)
  }

  // 强杀子进程 1（SIGKILL，模拟 Sidecar 崩溃留下陈旧发现文件）
  await child1.killHard()

  // 发起只读调用的同时，在 250ms 后拉起换了新端口的新 Sidecar 子进程 2
  const startChild2Timer = setTimeout(async () => {
    child2 = await spawnRealSidecarChild({ dataDir, pluginVersion: '2.0.0-p2' })
  }, 250)
  t.after(() => clearTimeout(startChild2Timer))

  const res2 = await client.execDeckTool({ tool: 'deck_issue_list', cwd: '/ws-e2e' })
  assert.ok(child2, '新 Sidecar 子进程 2 应在窗口内完成启动')
  assert.equal('ok' in res2 && res2.ok, true, '只读调用必须在 4 秒退避窗口内自动换端口重连成功')
  if ('ok' in res2 && res2.ok) {
    assert.equal(res2.data.structuredContent?.instanceId, child2.instanceId)
    assert.notEqual(res2.data.structuredContent?.pid, child1.pid)
    assert.notEqual(res2.data.structuredContent?.port, child1.port)
  }

  // 优雅停止子进程 2（SIGTERM），验证发现文件被清理
  const exitCode = await child2.stopGraceful()
  assert.equal(exitCode, 0)
  await assert.rejects(() => fsp.access(client.discoveryPath))
})

test('5. 写操作防重复铁律：请求发出后服务端断连或超时，严格只执行 1 次、绝不重发并抛中文提示', async (t) => {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-ipc-t4-write-'))
  t.after(async () => {
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {})
  })

  // 5a. 模拟服务端收到写 POST 请求后立刻强行销毁底层 socket（触发客户端 ECONNRESET / socket hang up）
  const instanceId = crypto.randomUUID()
  const token = crypto.randomBytes(32).toString('hex')
  let writeExecutionCount = 0
  let mode: 'drop' | 'hang' = 'drop'

  const rawServer = http.createServer((req, res) => {
    if (req.url === IPC_ROUTES.health.path && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify(
          apiOk({
            pid: process.pid,
            instanceId,
            startedAt: Date.now(),
            pluginVersion: '2.0.0-write-test',
            runtime: { nodeVersion: process.versions.node, electronVersion: null, sqliteAvailable: true },
          }),
        ),
      )
      return
    }
    if (req.url === IPC_ROUTES.deckExec.path && req.method === 'POST') {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        writeExecutionCount += 1
        if (mode === 'drop') {
          req.socket.destroy()
          return
        }
        // mode === 'hang': 故意延迟响应，触发客户端请求超时
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' }).end(
              JSON.stringify(apiOk({ content: [{ type: 'text', text: 'late' }] })),
            )
          }
        }, 300).unref?.()
      })
      return
    }
    res.writeHead(404).end()
  })

  await new Promise<void>((r) => rawServer.listen(0, '127.0.0.1', r))
  t.after(async () => {
    rawServer.closeIdleConnections?.()
    await new Promise<void>((r) => rawServer.close(() => r()))
  })

  const port = (rawServer.address() as { port: number }).port
  const discoveryPath = path.join(dataDir, 'sidecar-ipc.json')
  await atomicWriteDiscoveryFile(discoveryPath, {
    schemaVersion: 1,
    pid: process.pid,
    instanceId,
    startedAt: Date.now(),
    host: '127.0.0.1',
    port,
    token,
    pluginVersion: '2.0.0-write-test',
  })

  const client = createThinMcpIpcClient({
    dataDir,
    backoffScheduleMs: [30, 60, 90],
    maxConnectWaitMs: 1000,
    requestTimeoutMs: 100,
  })

  // 验证全部 4 个写类工具在断连后均严格只执行 1 次并直接报错
  for (const writeTool of IPC_WRITE_DECK_TOOLS) {
    const before = writeExecutionCount
    mode = 'drop'
    await assert.rejects(
      () => client.execDeckTool({ tool: writeTool, args: { title: 'demo' } }),
      (err: unknown) => {
        assert.ok(err instanceof SidecarWriteDisconnectedError, `${writeTool} 断连应抛出 SidecarWriteDisconnectedError`)
        assert.equal(err.tool, writeTool)
        assert.match(err.message, /请求发出后与 Sidecar 断开，请先查询确认落盘状态/)
        return true
      },
    )
    assert.equal(writeExecutionCount, before + 1, `${writeTool} 断连后绝不允许自动重发`)
  }

  // 验证写操作响应超时同样严禁自动重发
  const beforeTimeout = writeExecutionCount
  mode = 'hang'
  await assert.rejects(
    () => client.execDeckTool({ tool: 'deck_issue_create', args: { title: 'timeout-demo' } }),
    (err: unknown) => {
      assert.ok(err instanceof SidecarWriteDisconnectedError)
      assert.match(err.message, /请求发出后与 Sidecar 断开，请先查询确认落盘状态/)
      return true
    },
  )
  assert.equal(writeExecutionCount, beforeTimeout + 1, '写操作超时后绝不允许自动重发')
})

test('6. 无 Sidecar 时超退避上限诚实返回 sidecar-unreachable 结构化负载（绝不启动进程内宿主）', async (t) => {
  const emptyDataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'matt-ipc-t4-empty-'))
  t.after(async () => {
    await fsp.rm(emptyDataDir, { recursive: true, force: true }).catch(() => {})
  })

  const client = createThinMcpIpcClient({
    dataDir: emptyDataDir,
    backoffScheduleMs: [20, 40, 60],
    maxConnectWaitMs: 300,
  })

  const t0 = Date.now()
  const res = await client.execDeckTool({ tool: 'deck_issue_list', cwd: '/any' })
  const elapsed = Date.now() - t0

  assert.ok(elapsed >= 100, `应完整走完退避等待后再返回不可达（实际 ${elapsed}ms）`)
  assert.equal(isSidecarUnreachablePayload(res), true)
  if (isSidecarUnreachablePayload(res)) {
    assert.equal(res.status, 'unavailable')
    assert.equal(res.reason, 'sidecar-unreachable')
    assert.ok(res.message.length > 0)
    assert.ok(res.hints.length >= 2)
    assert.equal(res.hints.some((h) => h.includes(client.discoveryPath)), true)
  }

  // 默认 4 秒退避配置在 4s 上限附近诚实收敛返回
  const defaultClient = createThinMcpIpcClient({ dataDir: emptyDataDir })
  const d0 = Date.now()
  const healthUnreachable = await defaultClient.checkHealth()
  const dElapsed = Date.now() - d0
  assert.equal(isSidecarUnreachablePayload(healthUnreachable), true)
  assert.ok(dElapsed >= 3800 && dElapsed <= 5000, `默认退避窗口应约 4 秒收敛（实际 ${dElapsed}ms）`)
})
