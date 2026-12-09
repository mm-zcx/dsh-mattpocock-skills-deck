// tests/phase2-t2-static-web-routes.test.mts —— 阶段二票 #02 静态 Web 分包精确路由、mtime+size 热覆盖与 /legacy 回退端到端测试。
//
// 验证要点：
//   1. 真实启动 startSidecarDaemon({ standalone: true, webDir: tempWebDir, ... })，
//      精确 GET /、/assets/app.js、/assets/app.css、/assets/chunks/tab-checks.js 返回 200、精确 MIME 与 Cache-Control: no-cache；
//   2. 未登记路径（/assets/nonexistent.js）与路径穿越（/../secret.txt、/%2e%2e/plugin.json、/assets/../app.js）一律 404；
//   3. 运行中不重启 Sidecar 就地覆写磁盘 index.html 与 assets/app.js（热覆盖），立即再次 GET 返回最新字节，零 404；
//      同时验证未修改命中缓存、被删静态文件返回 404；
//   4. GET /legacy 返回经典旧壳 HTML，GET /api/v1/health 仍正常工作；
//      当 web/index.html 尚不存在时，GET / 安全回退服务经典 sidecars/deck_pane/index.html；
//   5. 校验 SidecarApp 适配器 registerStaticWebRoutes 对 app.page 的精确路径注册行为（含 /、各分包路径与 /legacy）。

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  createStaticWebRegistry,
  registerStaticWebRoutes,
  type SidecarPageResponse,
} from '../src/server/http/static-web.js'
import { parseSidecarMainArgs, startSidecarDaemon } from '../src/server/sidecar-main.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

class MockSdkResponse implements SidecarPageResponse {
  readonly body: string | Uint8Array
  readonly contentType: string
  readonly status: number
  readonly headers?: Record<string, string>

  constructor(
    body: string | Uint8Array,
    init?: { contentType?: string; status?: number; headers?: Record<string, string> },
  ) {
    this.body = body
    this.contentType = init?.contentType ?? 'text/plain'
    this.status = init?.status ?? 200
    this.headers = init?.headers
  }
}

describe('阶段二 #02 Sidecar 静态 Web 分包路由与运行期热覆盖', async () => {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p2-t2-static-'))
  const webDir = path.join(tempRoot, 'web')
  const dataDir = path.join(tempRoot, 'plugin-data')
  const homeDir = path.join(tempRoot, 'home')

  await fsp.mkdir(path.join(webDir, 'assets', 'chunks'), { recursive: true })
  await fsp.mkdir(dataDir, { recursive: true })
  await fsp.mkdir(homeDir, { recursive: true })

  const initialIndexHtml = '<!doctype html><html><body><h1>Native V1</h1><script type="module" src="/assets/app.js?v=1"></script></body></html>'
  const initialAppJs = 'export const VERSION = "v1-initial"; console.log(VERSION);\n'
  const initialAppCss = ':root { color-scheme: dark; }\nbody { margin: 0; }\n'
  const initialTabChecksJs = 'export function mountChecksTab() { return "checks-v1"; }\n'
  const initialManifestJson = JSON.stringify({ version: 1, chunks: ['tab-checks'] })
  const initialLogoSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>'

  await fsp.writeFile(path.join(webDir, 'index.html'), initialIndexHtml, 'utf8')
  await fsp.writeFile(path.join(webDir, 'assets', 'app.js'), initialAppJs, 'utf8')
  await fsp.writeFile(path.join(webDir, 'assets', 'app.css'), initialAppCss, 'utf8')
  await fsp.writeFile(path.join(webDir, 'assets', 'chunks', 'tab-checks.js'), initialTabChecksJs, 'utf8')
  await fsp.writeFile(path.join(webDir, 'assets', 'manifest.json'), initialManifestJson, 'utf8')
  await fsp.writeFile(path.join(webDir, 'assets', 'logo.svg'), initialLogoSvg, 'utf8')
  await fsp.writeFile(path.join(tempRoot, 'secret.txt'), 'TOP_SECRET_OUTSIDE_WEB_ROOT', 'utf8')

  const daemon = await startSidecarDaemon({
    standalone: true,
    pluginRoot: ROOT,
    dataDir,
    homeDir,
    webDir,
    installSignalHandlers: false,
    stdoutWrite: () => {},
    stderrWrite: () => {},
  })

  after(async () => {
    await daemon.close().catch(() => {})
    await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
  })

  const baseUrl = `http://127.0.0.1:${daemon.webPort}`

  it('1. 精确路由返回 200、正确 MIME 与 Cache-Control: no-cache（含带 ?v= 查询串）', async () => {
    assert.ok(daemon.webPort && daemon.webPort > 0, 'standalone 模式应绑定有效 webPort')

    const cases = [
      { url: '/', expectedType: 'text/html; charset=utf-8', expectedBody: initialIndexHtml },
      { url: '/index.html', expectedType: 'text/html; charset=utf-8', expectedBody: initialIndexHtml },
      { url: '/assets/app.js', expectedType: 'application/javascript; charset=utf-8', expectedBody: initialAppJs },
      { url: '/assets/app.js?v=20261209', expectedType: 'application/javascript; charset=utf-8', expectedBody: initialAppJs },
      { url: '/assets/app.css', expectedType: 'text/css; charset=utf-8', expectedBody: initialAppCss },
      { url: '/assets/chunks/tab-checks.js', expectedType: 'application/javascript; charset=utf-8', expectedBody: initialTabChecksJs },
      { url: '/assets/manifest.json', expectedType: 'application/json; charset=utf-8', expectedBody: initialManifestJson },
      { url: '/assets/logo.svg', expectedType: 'image/svg+xml', expectedBody: initialLogoSvg },
    ]

    for (const item of cases) {
      const resp = await fetch(`${baseUrl}${item.url}`)
      assert.equal(resp.status, 200, `${item.url} 应返回 200，实际 ${resp.status}`)
      assert.equal(resp.headers.get('content-type'), item.expectedType, `${item.url} MIME 不匹配`)
      assert.equal(resp.headers.get('cache-control'), 'no-cache', `${item.url} 必须带 Cache-Control: no-cache`)
      assert.equal(resp.headers.get('access-control-allow-origin'), '*', `${item.url} 必须放行 SafeContentFrame CORS`)
      assert.equal(resp.headers.get('cross-origin-resource-policy'), 'cross-origin', `${item.url} 必须允许跨源资源加载`)
      const text = await resp.text()
      assert.equal(text, item.expectedBody, `${item.url} 响应正文不匹配`)
    }
  })

  it('2. 未登记路径与路径穿越（/../secret.txt、/%2e%2e/plugin.json 等）一律返回 404', async () => {
    const blockedFetchPaths = [
      '/assets/nonexistent.js',
      '/../secret.txt',
      '/%2e%2e/plugin.json',
      '/%2e%2e/secret.txt',
      '/%2e%2e%2fplugin.json',
    ]

    for (const reqPath of blockedFetchPaths) {
      const resp = await fetch(`${baseUrl}${reqPath}`)
      assert.equal(resp.status, 404, `越界或未登记路径 ${reqPath} 必须返回 404，实际 ${resp.status}`)
    }

    // 绕过 WHATWG URL 客户端路径折叠，直接发送原始未规范化穿越路径（类似 curl --path-as-is）
    const rawHttpGetStatus = (rawReqPath: string): Promise<number> =>
      new Promise((resolveStatus, rejectStatus) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: daemon.webPort ?? 0,
            path: rawReqPath,
            method: 'GET',
          },
          (res) => {
            res.resume()
            resolveStatus(res.statusCode ?? 0)
          },
        )
        req.on('error', rejectStatus)
        req.end()
      })

    const blockedRawPaths = [
      '/../secret.txt',
      '/../index.html',
      '/assets/../app.js',
      '/assets/..\\app.js',
      '/assets/%2e%2e/index.html',
      '/%2e%2e/index.html',
      '/%2e%2e/plugin.json',
    ]
    for (const rawPath of blockedRawPaths) {
      const status = await rawHttpGetStatus(rawPath)
      assert.equal(status, 404, `原始 HTTP 穿越路径 ${rawPath} 必须返回 404，实际 ${status}`)
    }
  })

  it('3. 运行中不重启 Sidecar 就地覆写 index.html 与 assets/app.js 立即返回新内容，零 404；删除文件则返回 404', async () => {
    const updatedIndexHtml = '<!doctype html><html><body><h1>Native V2 Hot-Updated!</h1><script type="module" src="/assets/app.js?v=2"></script></body></html>'
    const updatedAppJs = 'export const VERSION = "v2-hot-updated-payload"; console.log(VERSION);\n'

    // 模拟 Windows cpSync 就地覆写磁盘文件（不重启运行中的 Sidecar）
    await fsp.writeFile(path.join(webDir, 'index.html'), updatedIndexHtml, 'utf8')
    await fsp.writeFile(path.join(webDir, 'assets', 'app.js'), updatedAppJs, 'utf8')
    const futureTime = new Date(Date.now() + 2000)
    await fsp.utimes(path.join(webDir, 'index.html'), futureTime, futureTime)
    await fsp.utimes(path.join(webDir, 'assets', 'app.js'), futureTime, futureTime)

    const indexResp = await fetch(`${baseUrl}/`)
    assert.equal(indexResp.status, 200)
    assert.equal(indexResp.headers.get('cache-control'), 'no-cache')
    assert.equal(await indexResp.text(), updatedIndexHtml)

    const appResp = await fetch(`${baseUrl}/assets/app.js`)
    assert.equal(appResp.status, 200)
    assert.equal(appResp.headers.get('cache-control'), 'no-cache')
    assert.equal(await appResp.text(), updatedAppJs)

    // 删除某个已注册的静态资源后，立即返回 404
    const logoPath = path.join(webDir, 'assets', 'logo.svg')
    await fsp.rm(logoPath, { force: true })
    const deletedResp = await fetch(`${baseUrl}/assets/logo.svg`)
    assert.equal(deletedResp.status, 404, '已被删除的静态资源必须返回 404')
  })

  it('4. GET /legacy 返回经典旧壳 HTML 且 GET /api/v1/health 正常工作；缺少 web/index.html 时 / 安全回退经典壳', async () => {
    const expectedLegacyHtml = await fsp.readFile(path.join(ROOT, 'sidecars', 'deck_pane', 'index.html'), 'utf8')

    const legacyResp = await fetch(`${baseUrl}/legacy`)
    assert.equal(legacyResp.status, 200)
    assert.equal(legacyResp.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.equal(legacyResp.headers.get('cache-control'), 'no-cache')
    const legacyBody = await legacyResp.text()
    assert.equal(legacyBody, expectedLegacyHtml, '/legacy 应返回经典 sidecars/deck_pane/index.html')

    const healthResp = await fetch(`${baseUrl}/api/v1/health`)
    assert.equal(healthResp.status, 200)
    const healthJson = (await healthResp.json()) as { ok: boolean; data?: { runtime?: { sqliteAvailable?: boolean } } }
    assert.equal(healthJson.ok, true)
    assert.equal(typeof healthJson.data?.runtime?.sqliteAvailable, 'boolean')

    // 校验当 webDir 尚无 index.html（过渡期 #08 之前）时，/ 回退服务经典 HTML
    const emptyWebDir = path.join(tempRoot, 'empty-web')
    const fallbackDataDir = path.join(tempRoot, 'fallback-data')
    await fsp.mkdir(emptyWebDir, { recursive: true })
    await fsp.mkdir(fallbackDataDir, { recursive: true })

    const fallbackDaemon = await startSidecarDaemon({
      standalone: true,
      pluginRoot: ROOT,
      dataDir: fallbackDataDir,
      homeDir,
      webDir: emptyWebDir,
      installSignalHandlers: false,
      stdoutWrite: () => {},
      stderrWrite: () => {},
    })

    try {
      const fbBaseUrl = `http://127.0.0.1:${fallbackDaemon.webPort}`
      const fbRootResp = await fetch(`${fbBaseUrl}/`)
      assert.equal(fbRootResp.status, 200)
      assert.equal(fbRootResp.headers.get('content-type'), 'text/html; charset=utf-8')
      assert.equal(fbRootResp.headers.get('cache-control'), 'no-cache')
      assert.equal(await fbRootResp.text(), expectedLegacyHtml, 'web/index.html 缺席时 / 应回退经典旧壳')
    } finally {
      await fallbackDaemon.close()
    }
  })

  it('5. SidecarApp 适配器精确注册 app.page 路由（含 /、分包路径与 /legacy）及缓存命中/热刷新', async () => {
    const adapterWebDir = path.join(tempRoot, 'adapter-web')
    await fsp.mkdir(path.join(adapterWebDir, 'assets', 'chunks'), { recursive: true })
    await fsp.writeFile(path.join(adapterWebDir, 'index.html'), '<html>adapter-v1</html>', 'utf8')
    await fsp.writeFile(path.join(adapterWebDir, 'assets', 'app.js'), 'export const a = 1;', 'utf8')
    await fsp.writeFile(path.join(adapterWebDir, 'assets', 'app.css'), 'body{color:#fff}', 'utf8')
    await fsp.writeFile(path.join(adapterWebDir, 'assets', 'chunks', 'tab-checks.js'), 'export const c = 1;', 'utf8')

    const registry = createStaticWebRegistry({
      pluginRoot: ROOT,
      webDir: adapterWebDir,
    })

    // 校验命令行参数解析 --web-dir
    const parsedCli = parseSidecarMainArgs(['--standalone', `--web-dir=${adapterWebDir}`])
    assert.equal(parsedCli.standalone, true)
    assert.equal(parsedCli.webDir, adapterWebDir)

    const registeredHandlers = new Map<string, () => Promise<MockSdkResponse | string> | MockSdkResponse | string>()
    const mockApp = {
      page(
        routePath: string,
        handler: () => Promise<MockSdkResponse | string> | MockSdkResponse | string,
      ) {
        registeredHandlers.set(routePath, handler)
      },
    }

    const registeredPaths = registerStaticWebRoutes(mockApp, registry, {
      ResponseClass: MockSdkResponse,
    })

    const expectedRoutes = [
      '/',
      '/index.html',
      '/assets/app.js',
      '/assets/app.css',
      '/assets/chunks/tab-checks.js',
      '/legacy',
    ]
    for (const p of expectedRoutes) {
      assert.equal(registeredHandlers.has(p), true, `SidecarApp.page 缺少精确路由注册：${p}`)
      assert.equal(registeredPaths.includes(p), true, `返回值缺少已注册路由：${p}`)
    }
    assert.equal(registeredHandlers.has('/preload.js'), false, '不应抢注 sidecar_sdk 内置 /preload.js')
    assert.equal(registeredHandlers.size, expectedRoutes.length, '路由集合不应含多余通配符或未知路径')

    // 验证 mtimeMs + size 未变化命中缓存、修改后热刷新
    const firstRead = registry.readAsset('/assets/app.js')
    assert.equal(firstRead.ok, true)
    if (firstRead.ok) assert.equal(firstRead.cacheHit, false)

    const secondRead = registry.readAsset('/assets/app.js')
    assert.equal(secondRead.ok, true)
    if (secondRead.ok) assert.equal(secondRead.cacheHit, true)

    // 通过注册给 SidecarApp.page 的 handler 读取响应（含 MockSdkResponse 与 Cache-Control）
    const chunkHandler = registeredHandlers.get('/assets/chunks/tab-checks.js')
    assert.ok(chunkHandler)
    const chunkRes = await chunkHandler()
    assert.ok(chunkRes instanceof MockSdkResponse)
    assert.equal(chunkRes.status, 200)
    assert.equal(chunkRes.contentType, 'application/javascript; charset=utf-8')
    assert.equal(chunkRes.headers?.['Cache-Control'], 'no-cache')
    assert.equal(Buffer.from(chunkRes.body).toString('utf8'), 'export const c = 1;')

    // 热覆写后再次调用 handler 应返回新字节
    await fsp.writeFile(path.join(adapterWebDir, 'assets', 'chunks', 'tab-checks.js'), 'export const c = 2026;', 'utf8')
    const future = new Date(Date.now() + 2000)
    await fsp.utimes(path.join(adapterWebDir, 'assets', 'chunks', 'tab-checks.js'), future, future)

    const chunkRes2 = await chunkHandler()
    assert.ok(chunkRes2 instanceof MockSdkResponse)
    assert.equal(chunkRes2.status, 200)
    assert.equal(Buffer.from(chunkRes2.body).toString('utf8'), 'export const c = 2026;')

    // 验证 /legacy handler 返回经典 HTML
    const legacyHandler = registeredHandlers.get('/legacy')
    assert.ok(legacyHandler)
    const legacyRes = await legacyHandler()
    assert.ok(legacyRes instanceof MockSdkResponse)
    assert.equal(legacyRes.status, 200)
    assert.equal(legacyRes.contentType, 'text/html; charset=utf-8')
    assert.equal(legacyRes.headers?.['Cache-Control'], 'no-cache')
    assert.equal(
      Buffer.from(legacyRes.body).toString('utf8'),
      fsSync.readFileSync(path.join(ROOT, 'sidecars', 'deck_pane', 'index.html'), 'utf8'),
    )
  })
})
