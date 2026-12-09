#!/usr/bin/env node
/**
 * docs/prototype/sidecar-shell/verify-prototype.mts
 *
 * 探索地图 sidecar-refactor 子票 #07 的自动化实测脚本（一次性验证原型，非生产代码）。
 * 真实验证四项核心技术风险：
 *   1. esbuild 稳定语义文件名多文件分包 + Sidecar 精确路径路由 + mtime 缓存 + Windows 就地覆盖热更新零 404
 *   2. 慢仓/快仓并发切仓竞态（switchEpoch + AbortController 丢弃旧回包）与 0x0 隐藏态停询/唤醒即刷
 *   3. 唯一 Sidecar 127.0.0.1:0 内部 IPC 通道 + Bearer/Host 安全校检 + 崩溃换端口重启 4 秒退避重连 + 写操作断连不重发
 *   4. 浅/深色主题亮度探针（rgb/color(srgb) 兼容）
 */

import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import * as esbuild from 'esbuild'

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
}

async function listFilesRec(rootDir: string, rel = ''): Promise<string[]> {
  const dir = rel ? path.join(rootDir, rel) : rootDir
  const ents = await fs.readdir(dir, { withFileTypes: true })
  const out: string[] = []
  for (const e of ents) {
    const nextRel = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory()) out.push(...(await listFilesRec(rootDir, nextRel)))
    else if (e.isFile()) out.push(nextRel)
  }
  return out
}

// ---------- 实测 1：esbuild 稳定文件名分包 + 精确路由 + 就地热覆盖 ----------
async function testStableSplittingAndHotOverwrite(tmpRoot: string): Promise<void> {
  const srcDir = path.join(tmpRoot, 'src-web')
  const outDir = path.join(tmpRoot, 'out-web')
  await fs.mkdir(srcDir, { recursive: true })

  await fs.writeFile(
    path.join(srcDir, 'tab-map.ts'),
    'export function renderMapTab() { return "map-v2-build-1"; }\n',
    'utf8',
  )
  await fs.writeFile(
    path.join(srcDir, 'app.css'),
    '#root { font-family: var(--font-family, sans-serif); color: var(--foreground); }\n',
    'utf8',
  )
  await fs.writeFile(
    path.join(srcDir, 'app.ts'),
    'import "./app.css";\nexport async function boot() { const m = await import("./tab-map.ts"); return m.renderMapTab(); }\n',
    'utf8',
  )

  const runBuild = async () => {
    await esbuild.build({
      entryPoints: { app: path.join(srcDir, 'app.ts') },
      outdir: path.join(outDir, 'assets'),
      bundle: true,
      format: 'esm',
      splitting: true,
      entryNames: '[name]',
      chunkNames: 'chunks/[name]',
      assetNames: '[name]',
      minify: true,
      target: ['es2020', 'chrome114'],
    })
    await fs.writeFile(
      path.join(outDir, 'index.html'),
      '<!doctype html><html><head><link rel="stylesheet" href="/assets/app.css"></head><body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>',
      'utf8',
    )
  }

  await runBuild()
  const filesV1 = (await listFilesRec(outDir)).sort()
  assert.ok(filesV1.includes('index.html'), '应产出 index.html')
  assert.ok(filesV1.includes('assets/app.js'), '应产出稳定文件名 assets/app.js')
  assert.ok(filesV1.includes('assets/app.css'), '应产出稳定文件名 assets/app.css')
  const chunkFile = filesV1.find((f) => f.startsWith('assets/chunks/') && f.endsWith('.js'))
  assert.ok(chunkFile, '应产出懒加载 chunk 文件')
  assert.ok(!/[A-Z0-9]{8}\.js$/.test(chunkFile), `chunk 文件名不得含内容哈希，实际为：${chunkFile}`)

  // 模拟 SidecarApp：启动时一次性建立精确路径 Map + 按 mtime 缓存读盘（无通配符）
  const exactRoutes = new Map<string, string>()
  for (const rel of filesV1) {
    exactRoutes.set(rel === 'index.html' ? '/' : `/${rel}`, path.join(outDir, rel))
  }
  const cache = new Map<string, { mtimeMs: number; buf: Buffer }>()
  const webServer = http.createServer(async (req, res) => {
    const urlPath = new URL(req.url || '/', 'http://127.0.0.1').pathname
    const abs = exactRoutes.get(urlPath)
    if (!abs) {
      res.writeHead(404).end('Not Found')
      return
    }
    const st = await fs.stat(abs)
    let hit = cache.get(abs)
    if (!hit || hit.mtimeMs !== st.mtimeMs) {
      hit = { mtimeMs: st.mtimeMs, buf: await fs.readFile(abs) }
      cache.set(abs, hit)
    }
    const mime = MIME_BY_EXT[path.extname(abs)] || 'application/octet-stream'
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' })
    res.end(hit.buf)
  })

  await new Promise<void>((r) => webServer.listen(0, '127.0.0.1', r))
  const port = (webServer.address() as { port: number }).port
  try {
    const htmlRes = await fetch(`http://127.0.0.1:${port}/`)
    assert.equal(htmlRes.status, 200)
    const htmlLen = (await htmlRes.text()).length
    assert.ok(htmlLen < 2048, `首屏 index.html 应 < 2 KiB，实际 ${htmlLen}B`)

    const chunkBefore = await (await fetch(`http://127.0.0.1:${port}/${chunkFile}`)).text()
    assert.ok(chunkBefore.includes('map-v2-build-1'))

    // 模拟 Windows 就地覆盖热更新：不重启服务、不改路由表，仅更新源码重构建
    await new Promise((r) => setTimeout(r, 30))
    await fs.writeFile(
      path.join(srcDir, 'tab-map.ts'),
      'export function renderMapTab() { return "map-v2-build-2-hot"; }\n',
      'utf8',
    )
    await runBuild()

    const chunkAfterRes = await fetch(`http://127.0.0.1:${port}/${chunkFile}`)
    assert.equal(chunkAfterRes.status, 200, '稳定文件名热覆盖后不得 404')
    const chunkAfter = await chunkAfterRes.text()
    assert.ok(chunkAfter.includes('map-v2-build-2-hot'), 'mtime 缓存应立即返回热覆盖后的最新 chunk')
  } finally {
    await new Promise<void>((r) => webServer.close(() => r()))
  }
  console.log('PASS [1/4] 稳定语义文件名多文件分包 + 精确路由 + Windows 就地覆盖热更新零 404')
}

// ---------- 实测 2：切仓竞态（switchEpoch + AbortController）与 0x0 隐藏态降频 ----------
async function testWorkspaceRaceAndZeroSizeVisibility(): Promise<void> {
  let switchEpoch = 0
  let inflight: AbortController | null = null
  let adoptedCwd = ''
  const dropped: string[] = []

  async function selectWorkspace(cwd: string, delayMs: number): Promise<void> {
    inflight?.abort()
    const ac = new AbortController()
    inflight = ac
    const epoch = ++switchEpoch
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, delayMs)
      ac.signal.addEventListener('abort', () => {
        clearTimeout(t)
        resolve()
      }, { once: true })
    })
    if (ac.signal.aborted || epoch !== switchEpoch) {
      dropped.push(cwd)
      return
    }
    adoptedCwd = cwd
  }

  const slowA = selectWorkspace('D:/Code/slow-repo-a', 200)
  await new Promise((r) => setTimeout(r, 20))
  const fastB = selectWorkspace('D:/Code/fast-repo-b', 20)
  await Promise.all([slowA, fastB])

  assert.equal(adoptedCwd, 'D:/Code/fast-repo-b', '必须采纳最后切换的快仓 B')
  assert.deepEqual(dropped, ['D:/Code/slow-repo-a'], '慢仓 A 过期回包必须被丢弃')

  // 0x0 隐藏态谓词验证（document.hidden === false 但 innerWidth === 0）
  const isPaneVisible = (docHidden: boolean, w: number, h: number) => !docHidden && w > 0 && h > 0
  assert.equal(isPaneVisible(false, 0, 0), false, '0x0 预热/隐藏态必须判定不可见并停询')
  assert.equal(isPaneVisible(false, 360, 720), true, '恢复正常尺寸必须判定可见并立即补刷')
  assert.equal(isPaneVisible(true, 360, 720), false, 'document.hidden 为 true 时停询')
  console.log('PASS [2/4] 切仓竞态 switchEpoch+AbortController 零串台 & 0x0 隐藏态停询谓词')
}

// ---------- 实测 3：单核 IPC 发现文件 + 安全校验 + 换端口退避重连 + 写操作断连不重发 ----------
interface DiscoveryFile {
  schemaVersion: 1
  pid: number
  instanceId: string
  startedAt: number
  host: '127.0.0.1'
  port: number
  token: string
  pluginVersion: string
}

async function atomicWriteJson(filePath: string, data: DiscoveryFile): Promise<void> {
  const tmp = `${filePath}.${process.pid}.${data.instanceId}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
  await fs.rename(tmp, filePath)
}

function timingSafeBearer(authHeader: string | undefined, expectedToken: string): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false
  const got = Buffer.from(authHeader.slice('Bearer '.length), 'utf8')
  const exp = Buffer.from(expectedToken, 'utf8')
  return got.length === exp.length && crypto.timingSafeEqual(got, exp)
}

async function startMockSidecarIpc(
  discoveryPath: string,
  opts: { dropWriteAfterReceive?: boolean } = {},
): Promise<{ server: http.Server; info: DiscoveryFile; writeHits: () => number; close: () => Promise<void> }> {
  const instanceId = crypto.randomUUID()
  const token = crypto.randomBytes(32).toString('hex')
  let writes = 0

  const server = http.createServer((req, res) => {
    const host = String(req.headers.host || '')
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) {
      res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: { code: 'forbidden_host' } }))
      return
    }
    if (!timingSafeBearer(req.headers.authorization, token)) {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: { code: 'unauthorized' } }))
      return
    }
    if (req.url === '/ipc/v1/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, data: { pid: process.pid, instanceId } }))
      return
    }
    if (req.url === '/ipc/v1/deck.exec' && req.method === 'POST') {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}')
        if (parsed.isWrite) {
          writes += 1
          if (opts.dropWriteAfterReceive) {
            // 模拟写请求已到达服务端并落盘后，连接突然被重置
            req.socket.destroy()
            return
          }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({ ok: true, data: { instanceId, tool: parsed.tool, ok: true } }),
        )
      })
      return
    }
    res.writeHead(404).end('not found')
  })

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  const info: DiscoveryFile = {
    schemaVersion: 1,
    pid: process.pid,
    instanceId,
    startedAt: Date.now(),
    host: '127.0.0.1',
    port,
    token,
    pluginVersion: '2.0.0-proto',
  }
  await atomicWriteJson(discoveryPath, info)

  return {
    server,
    info,
    writeHits: () => writes,
    close: async () => {
      await new Promise<void>((r) => server.close(() => r()))
      // 优雅退出防误删新实例：仅当磁盘上 instanceId === 自身才 unlink
      try {
        const cur = JSON.parse(await fs.readFile(discoveryPath, 'utf8')) as DiscoveryFile
        if (cur.instanceId === instanceId) await fs.unlink(discoveryPath)
      } catch {}
    },
  }
}

async function thinMcpCall(
  discoveryPath: string,
  payload: { tool: string; isWrite: boolean },
): Promise<{ ok: boolean; instanceId?: string; reason?: string; attempts: number }> {
  const delays = [0, 150, 300, 600, 1200]
  let attempts = 0

  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) await new Promise((r) => setTimeout(r, delays[i]))
    attempts += 1

    let disc: DiscoveryFile
    try {
      disc = JSON.parse(await fs.readFile(discoveryPath, 'utf8')) as DiscoveryFile
    } catch {
      continue
    }

    // 1. PID 存活快速剪枝
    try {
      process.kill(disc.pid, 0)
    } catch (e: any) {
      if (e?.code === 'ESRCH') continue
    }

    // 2. 建连前健康校验（含防 PID 复用 instanceId 核对）
    try {
      const hRes = await fetch(`http://${disc.host}:${disc.port}/ipc/v1/health`, {
        headers: { Authorization: `Bearer ${disc.token}` },
        signal: AbortSignal.timeout(800),
      })
      if (!hRes.ok) continue
      const hJson = (await hRes.json()) as any
      if (hJson?.data?.instanceId !== disc.instanceId || hJson?.data?.pid !== disc.pid) continue
    } catch {
      continue
    }

    // 3. 正式发出业务调用：写操作发出后若断连严禁重试
    try {
      const res = await fetch(`http://${disc.host}:${disc.port}/ipc/v1/deck.exec`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${disc.token}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      })
      const json = (await res.json()) as any
      return { ok: true, instanceId: json?.data?.instanceId, attempts }
    } catch (err: any) {
      if (payload.isWrite) {
        return { ok: false, reason: 'write-disconnected-after-send', attempts }
      }
      // 读操作允许继续下一轮退避重连
      continue
    }
  }
  return { ok: false, reason: 'sidecar-unreachable', attempts }
}

async function testSingleCoreIpcAndRestartRecovery(tmpRoot: string): Promise<void> {
  const discoveryPath = path.join(tmpRoot, 'sidecar-ipc.json')

  // 1. 起实例 A，验证鉴权与防 DNS Rebinding
  const instA = await startMockSidecarIpc(discoveryPath)
  const badAuth = await fetch(`http://127.0.0.1:${instA.info.port}/ipc/v1/health`, {
    headers: { Authorization: 'Bearer wrong-token' },
  })
  assert.equal(badAuth.status, 401, '错误令牌必须被 401 拦截')

  const badHost = await new Promise<number>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: instA.info.port,
        path: '/ipc/v1/health',
        method: 'GET',
        headers: { Host: 'evil.example.com', Authorization: `Bearer ${instA.info.token}` },
      },
      (res) => resolve(res.statusCode || 0),
    )
    req.on('error', reject)
    req.end()
  })
  assert.equal(badHost, 403, '非法 Host 头必须被 403 拦截防 DNS Rebinding')

  const okA = await thinMcpCall(discoveryPath, { tool: 'deck_context', isWrite: false })
  assert.equal(okA.ok, true)
  assert.equal(okA.instanceId, instA.info.instanceId)

  // 2. 模拟 Sidecar 崩溃退出并在 350ms 后换新随机端口重启为实例 B
  await instA.close()
  let instB: Awaited<ReturnType<typeof startMockSidecarIpc>> | null = null
  const restartTimer = setTimeout(async () => {
    instB = await startMockSidecarIpc(discoveryPath, { dropWriteAfterReceive: true })
  }, 350)

  const recovered = await thinMcpCall(discoveryPath, { tool: 'deck_issue_list', isWrite: false })
  clearTimeout(restartTimer)
  assert.ok(instB, '实例 B 应已完成重启')
  assert.equal(recovered.ok, true, '薄 MCP 代理应在 4 秒退避窗口内自动重连新端口实例 B')
  assert.notEqual(instB!.info.port, instA.info.port)
  assert.equal(recovered.instanceId, instB!.info.instanceId)
  assert.ok(recovered.attempts >= 2, '应经过重读发现文件并退避重试')

  // 3. 验证写操作发出后服务端断连：绝不重发（服务端只收到 1 次）
  const writeRes = await thinMcpCall(discoveryPath, { tool: 'deck_issue_create', isWrite: true })
  assert.equal(writeRes.ok, false)
  assert.equal(writeRes.reason, 'write-disconnected-after-send')
  assert.equal(instB!.writeHits(), 1, '写操作断连后绝不允许重试导致重复建票')

  await instB!.close()
  console.log('PASS [3/4] 127.0.0.1:0 内部 IPC 安全校验 + 崩溃换端口 4 秒退避重连 + 写操作断连不重发')
}

// ---------- 实测 4：浅/深色主题亮度探针 ----------
function testThemeLuminanceProbe(): void {
  const detect = (cssColor: string): 'light' | 'dark' => {
    const nums = (cssColor.match(/[\d.]+/g) || []).map(Number)
    const scale = cssColor.startsWith('color(') ? 1 : 255
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale)
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 0.5 ? 'dark' : 'light'
  }
  assert.equal(detect('rgb(255, 255, 255)'), 'light')
  assert.equal(detect('rgb(24, 26, 32)'), 'dark')
  assert.equal(detect('color(srgb 0.09 0.1 0.12)'), 'dark')
  assert.equal(detect('color(srgb 0.96 0.97 0.98)'), 'light')
  console.log('PASS [4/4] 浅/深色主题亮度探针（rgb 与 color(srgb) 双格式）')
}

async function main(): Promise<void> {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'matt-sidecar-proto-'))
  try {
    await testStableSplittingAndHotOverwrite(tmpRoot)
    await testWorkspaceRaceAndZeroSizeVisibility()
    await testSingleCoreIpcAndRestartRecovery(tmpRoot)
    testThemeLuminanceProbe()
    console.log('\nALL 4 PROTOTYPE VERIFICATIONS PASSED')
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch((err) => {
  console.error('PROTOTYPE VERIFICATION FAILED:', err)
  process.exit(1)
})
