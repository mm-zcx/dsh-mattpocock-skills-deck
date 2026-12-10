/**
 * tests/phase2-t8-web-build-and-seams.test.mts
 *
 * 阶段二票 #08 稳定语义多文件分包构建切换、隔离安装链路、全量三接缝端到端终验门禁：
 *   1. 接缝一（稳定语义分包构建 + 隔离安装 + 运行中就地热覆盖零 404 + /legacy）：
 *      - 校验构建产物 sidecars/deck_pane/web/index.html < 5 KiB 且含 ?v=、assets/app.js、assets/app.css
 *        及 assets/chunks/tab-{board,checks,settings}.js 全部存在且零内容哈希；
 *      - 验证 buildNativeWebBundle 确定性与残留清理能力，并核对分包内部 ESM 引用闭合；
 *      - 隔离目录运行 scripts/install-plugin.mts --target=...（清理预置遗留 ui-deck.html、两处旧缓存与临时 chunk），
 *        拉起安装目录内的 sidecars/deck_pane/main.mjs --standalone，验证全部静态路由 200 + Cache-Control: no-cache + /legacy、
 *        越界/未知路径 404，以及不重启 Sidecar 就地覆写 app.js 与 index.html 后立即返回新内容、全程零 404；
 *   2. 接缝二 & 接缝三（安装态双进程偏好互通 + 日志新端点 + 增量轮询头 + 零缓存污染）：
 *      - 在同一安装目录启动打包版 dist/mcp-server.mjs 连接上述独立 Sidecar；
 *      - 验证 Web /api/v1/prefs.set <-> MCP deck_status_prefs / deck_status_bar 双向共享同一份 ui-prefs.json；
 *      - 验证 /api/v1/logs.switch.set、/api/v1/logs.batch（脱敏）、/api/v1/logs.export、/api/v1/logs.clear
 *        与 /api/v1/snapshot.changes（含 X-Sidecar-Background-Poll: 1）均按契约返回；
 *      - 验证退出后安装目录、MCP 启动目录与仓库目录零 .dsh-mattskillsdeck-cache 污染。
 */

import * as assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

import { buildNativeWebBundle, hasContentHashOrTempChunkName } from '../scripts/lib/web-bundle.mts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAX_INDEX_HTML_BYTES = 5 * 1024
const MAX_MCP_SERVER_BYTES = 350 * 1024

interface StandaloneSidecarProc {
  readonly ipcPort: number
  readonly webPort: number
  readonly instanceId: string
  stop(): Promise<void>
}

async function listRelFiles(dirAbs: string): Promise<string[]> {
  if (!fsSync.existsSync(dirAbs)) return []
  const out: string[] = []
  const walk = async (cur: string): Promise<void> => {
    const entries = await fsp.readdir(cur, { withFileTypes: true })
    for (const ent of entries) {
      const abs = path.join(cur, ent.name)
      if (ent.isDirectory()) {
        await walk(abs)
      } else if (ent.isFile()) {
        out.push(path.relative(dirAbs, abs).replace(/\\/g, '/'))
      }
    }
  }
  await walk(dirAbs)
  return out.sort()
}

async function spawnInstalledSidecar(params: {
  installTarget: string
  dataDir: string
  homeDir: string
}): Promise<StandaloneSidecarProc> {
  const sidecarEntry = path.join(params.installTarget, 'sidecars', 'deck_pane', 'main.mjs')
  const sidecarCwd = path.join(params.installTarget, 'sidecars', 'deck_pane')
  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )

  const child = spawn(
    process.execPath,
    [sidecarEntry, '--standalone', `--data-dir=${params.dataDir}`, `--home-dir=${params.homeDir}`],
    {
      cwd: sidecarCwd,
      env: {
        ...cleanEnv,
        PLUGIN_DATA: params.dataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    },
  )

  let stderrBuf = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrBuf += chunk.toString('utf8')
  })

  let exited = false
  const exitPromise = new Promise<void>((resolveExit) => {
    child.once('exit', () => {
      exited = true
      resolveExit()
    })
  })

  const ready = await new Promise<{ ipcPort: number; webPort: number; instanceId: string }>(
    (resolveReady, rejectReady) => {
      let stdoutBuf = ''
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        rejectReady(new Error(`安装态 Sidecar 启动超时；stderr=${stderrBuf}`))
      }, 15_000)

      const onEarlyExit = (code: number | null) => {
        clearTimeout(timer)
        rejectReady(new Error(`安装态 Sidecar 提前退出 (code=${code})；stderr=${stderrBuf}`))
      }
      child.once('exit', onEarlyExit)

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8')
        let nl = stdoutBuf.indexOf('\n')
        while (nl >= 0) {
          const line = stdoutBuf.slice(0, nl).trim()
          stdoutBuf = stdoutBuf.slice(nl + 1)
          if (line.startsWith('SIDECAR_READY:')) {
            clearTimeout(timer)
            child.off('exit', onEarlyExit)
            resolveReady(
              JSON.parse(line.slice('SIDECAR_READY:'.length)) as {
                ipcPort: number
                webPort: number
                instanceId: string
              },
            )
            return
          }
          nl = stdoutBuf.indexOf('\n')
        }
      })
    },
  )

  return {
    ipcPort: ready.ipcPort,
    webPort: ready.webPort,
    instanceId: ready.instanceId,
    async stop() {
      if (!exited && child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') {
          try { child.send('shutdown') } catch { child.kill('SIGTERM') }
        } else {
          child.kill('SIGTERM')
        }
      }
      await Promise.race([
        exitPromise,
        new Promise<void>((resolve) =>
          setTimeout(() => {
            if (!exited && child.exitCode === null) {
              try { child.kill('SIGKILL') } catch {}
            }
            resolve()
          }, 5000),
        ),
      ])
    },
  }
}

function rawHttpGetStatus(port: number, rawReqPath: string): Promise<number> {
  return new Promise((resolveStatus, rejectStatus) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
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
}

function collectRelativeJsImports(code: string): string[] {
  const out: string[] = []
  const re = /(?:from\s*|import\s*\(\s*)(['"])(\.\.?\/[^'"]+\.js)\1/g
  let m: RegExpExecArray | null
  while ((m = re.exec(code)) !== null) {
    out.push(m[2])
  }
  return out
}

describe('阶段二 #08 稳定语义分包构建、隔离安装与全量三接缝门禁', () => {
  it('接缝一：构建产出零内容哈希校验、确定性分包、隔离安装、运行中热覆盖零 404 与 /legacy 归零 404', async (t) => {
    // 1. 校验仓库现行构建产物
    const mcpPath = path.join(REPO_ROOT, 'dist', 'mcp-server.mjs')
    const uiDeckPath = path.join(REPO_ROOT, 'dist', 'ui-deck.html')
    const uiSuggestPath = path.join(REPO_ROOT, 'dist', 'ui-suggest.html')
    const uiStatusPath = path.join(REPO_ROOT, 'dist', 'ui-status.html')
    const sidecarMainPath = path.join(REPO_ROOT, 'sidecars', 'deck_pane', 'main.mjs')
    const legacyHtmlPath = path.join(REPO_ROOT, 'sidecars', 'deck_pane', 'index.html')
    const webDir = path.join(REPO_ROOT, 'sidecars', 'deck_pane', 'web')

    assert.equal(fsSync.existsSync(mcpPath), true, '缺少 dist/mcp-server.mjs')
    assert.ok((await fsp.stat(mcpPath)).size < MAX_MCP_SERVER_BYTES, 'dist/mcp-server.mjs 必须严格小于 350 KiB')
    assert.equal(fsSync.existsSync(uiDeckPath), false, 'dist/ui-deck.html 必须彻底清除')
    assert.equal(fsSync.existsSync(uiSuggestPath), true, '缺少 dist/ui-suggest.html')
    assert.equal(fsSync.existsSync(uiStatusPath), true, '缺少 dist/ui-status.html')
    assert.equal(fsSync.existsSync(sidecarMainPath), true, '缺少 sidecars/deck_pane/main.mjs')
    assert.equal(fsSync.existsSync(legacyHtmlPath), false, '旧壳 sidecars/deck_pane/index.html 必须物理清除')
    assert.equal(fsSync.existsSync(path.join(REPO_ROOT, 'sidecars', 'deck_pane', '.dsh-mattskillsdeck-cache')), false)

    const gitignoreText = await fsp.readFile(path.join(REPO_ROOT, '.gitignore'), 'utf8')
    assert.equal(gitignoreText.includes('/sidecars/deck_pane/web/'), true, '.gitignore 必须包含 /sidecars/deck_pane/web/')

    const webFiles = await listRelFiles(webDir)
    for (const reqFile of [
      'index.html',
      'assets/app.js',
      'assets/app.css',
      'assets/chunks/tab-board.js',
      'assets/chunks/tab-checks.js',
      'assets/chunks/tab-settings.js',
    ]) {
      assert.equal(webFiles.includes(reqFile), true, `sidecars/deck_pane/web 缺少产物：${reqFile}`)
    }
    for (const rel of webFiles) {
      assert.equal(hasContentHashOrTempChunkName(rel), false, `文件名严禁包含内容哈希或临时名：${rel}`)
    }

    const builtIndexStat = await fsp.stat(path.join(webDir, 'index.html'))
    assert.ok(builtIndexStat.size > 0 && builtIndexStat.size < MAX_INDEX_HTML_BYTES, `web/index.html 体积 ${builtIndexStat.size} B 必须 < 5 KiB`)
    const builtIndexHtml = await fsp.readFile(path.join(webDir, 'index.html'), 'utf8')
    assert.ok(builtIndexHtml.includes('<script src="/preload.js"></script>'))
    assert.ok(builtIndexHtml.includes('/assets/app.css?v='))
    assert.ok(builtIndexHtml.includes('<div id="root"></div>'))
    assert.ok(builtIndexHtml.includes('/assets/app.js?v='))
    assert.equal(
      builtIndexHtml.includes('type="module"'),
      false,
      'index.html 必须使用经典 <script src> 以兼容 Antigravity plugin:// 自定义协议（禁止 type="module"）',
    )

    // 校验所有分包无任何 __esbuild_ 残留、无顶层 ESM import 泄漏且页签分包均注册至 window.__MSD_TABS__
    for (const rel of webFiles.filter((f) => f.endsWith('.js'))) {
      const code = await fsp.readFile(path.join(webDir, ...rel.split('/')), 'utf8')
      assert.equal(code.includes('__esbuild_'), false, `${rel} 中残留了 __esbuild_ 临时引用`)
      assert.equal(
        collectRelativeJsImports(code).length,
        0,
        `${rel} 必须为 classic IIFE 产物，不得残留 ESM 相对导入`,
      )
      if (rel.startsWith('assets/chunks/tab-')) {
        assert.ok(code.includes('__MSD_TABS__'), `${rel} 必须将页签组件注册至 window.__MSD_TABS__`)
      }
    }

    // 2. 验证 buildNativeWebBundle 确定性与残留清理能力
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p2-t8-s1-'))
    const detDirA = path.join(tempRoot, 'det-a')
    const detDirB = path.join(tempRoot, 'det-b')
    const installTarget = path.join(tempRoot, 'installed-plugin')
    const dataDir = path.join(tempRoot, 'plugin-data')
    const homeDir = path.join(tempRoot, 'fake-home')
    let sidecar: StandaloneSidecarProc | null = null

    t.after(async () => {
      if (sidecar) await sidecar.stop().catch(() => {})
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
    })

    await fsp.mkdir(path.join(detDirA, 'assets', 'chunks'), { recursive: true })
    await fsp.writeFile(path.join(detDirA, 'assets', 'chunks', '__esbuild_STALE123.js'), 'stale', 'utf8')
    await fsp.writeFile(path.join(detDirA, 'assets', 'chunks', 'old-shared.js'), 'stale', 'utf8')

    const resA = await buildNativeWebBundle({ rootDir: REPO_ROOT, outDir: detDirA, buildId: 't8-det-v1', minify: true })
    const resB = await buildNativeWebBundle({ rootDir: REPO_ROOT, outDir: detDirB, buildId: 't8-det-v1', minify: true })
    assert.deepEqual(resA.files.map((f) => f.path), resB.files.map((f) => f.path), '相同输入必须产出完全一致的文件名列表')
    assert.deepEqual(resA.chunks.map((c) => c.path), resB.chunks.map((c) => c.path), '相同输入必须产出完全一致的分包顺序与命名')
    assert.equal(fsSync.existsSync(path.join(detDirA, 'assets', 'chunks', '__esbuild_STALE123.js')), false)
    assert.equal(fsSync.existsSync(path.join(detDirA, 'assets', 'chunks', 'old-shared.js')), false)

    // 3. 隔离目录执行 install-plugin.mts（预置残留文件验证全部清零）
    await fsp.mkdir(path.join(installTarget, 'dist'), { recursive: true })
    await fsp.writeFile(path.join(installTarget, 'dist', 'ui-deck.html'), '<html>stale</html>', 'utf8')
    await fsp.mkdir(path.join(installTarget, '.dsh-mattskillsdeck-cache', 'logs'), { recursive: true })
    await fsp.mkdir(path.join(installTarget, 'sidecars', 'deck_pane', '.dsh-mattskillsdeck-cache'), { recursive: true })
    await fsp.writeFile(path.join(installTarget, 'sidecars', 'deck_pane', 'index.html'), '<html>stale-legacy</html>', 'utf8')
    await fsp.mkdir(path.join(installTarget, 'sidecars', 'deck_pane', 'web', 'assets', 'chunks'), { recursive: true })
    await fsp.writeFile(path.join(installTarget, 'sidecars', 'deck_pane', 'web', 'assets', 'chunks', '__esbuild_OLD12345.js'), 'stale', 'utf8')

    const installRun = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'install-plugin.mts'), `--target=${installTarget}`],
      { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true },
    )
    assert.equal(installRun.status, 0, `install-plugin.mts 失败：${installRun.stdout}\n${installRun.stderr}`)
    assert.ok(installRun.stdout.includes('sidecars/deck_pane/web/index.html'))
    assert.ok(installRun.stdout.includes('sidecars/deck_pane/web/assets/app.js'))

    assert.equal(fsSync.existsSync(path.join(installTarget, 'dist', 'ui-deck.html')), false)
    assert.equal(fsSync.existsSync(path.join(installTarget, 'sidecars', 'deck_pane', 'index.html')), false)
    assert.equal(fsSync.existsSync(path.join(installTarget, '.dsh-mattskillsdeck-cache')), false)
    assert.equal(fsSync.existsSync(path.join(installTarget, 'sidecars', 'deck_pane', '.dsh-mattskillsdeck-cache')), false)
    assert.equal(fsSync.existsSync(path.join(installTarget, 'sidecars', 'deck_pane', 'web', 'assets', 'chunks', '__esbuild_OLD12345.js')), false)

    const installedWebDir = path.join(installTarget, 'sidecars', 'deck_pane', 'web')
    const installedWebFiles = await listRelFiles(installedWebDir)
    assert.deepEqual(installedWebFiles, webFiles, '安装目录 sidecars/deck_pane/web 应完整复制全部静态分包')

    // 4. 启动安装目录内的真实 sidecars/deck_pane/main.mjs --standalone
    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    sidecar = await spawnInstalledSidecar({ installTarget, dataDir, homeDir })
    const webBase = `http://127.0.0.1:${sidecar.webPort}`

    // 4a. 精确路由 200 + Cache-Control: no-cache + MIME（不含 /legacy）
    const chunkRoutes = installedWebFiles.filter((f) => f.startsWith('assets/chunks/')).map((f) => `/${f}`)
    const exactGetChecks = [
      { url: '/', diskAbs: path.join(installedWebDir, 'index.html'), mime: 'text/html; charset=utf-8' },
      { url: '/assets/app.js', diskAbs: path.join(installedWebDir, 'assets', 'app.js'), mime: 'application/javascript; charset=utf-8' },
      { url: '/assets/app.js?v=query-probe', diskAbs: path.join(installedWebDir, 'assets', 'app.js'), mime: 'application/javascript; charset=utf-8' },
      { url: '/assets/app.css', diskAbs: path.join(installedWebDir, 'assets', 'app.css'), mime: 'text/css; charset=utf-8' },
      ...chunkRoutes.map((route) => ({
        url: route,
        diskAbs: path.join(installedWebDir, ...route.slice(1).split('/')),
        mime: 'application/javascript; charset=utf-8',
      })),
    ]

    for (const item of exactGetChecks) {
      const resp = await fetch(`${webBase}${item.url}`)
      assert.equal(resp.status, 200, `${item.url} 应返回 200，实际 ${resp.status}`)
      assert.equal(resp.headers.get('cache-control'), 'no-cache', `${item.url} 必须带 Cache-Control: no-cache`)
      assert.equal(resp.headers.get('content-type'), item.mime, `${item.url} MIME 不匹配`)
      const gotBody = await resp.text()
      const diskBody = await fsp.readFile(item.diskAbs, 'utf8')
      assert.equal(gotBody, diskBody, `${item.url} 响应字节与安装盘面不一致`)
    }

    // 4b. 已下线旧路由（/legacy、/api/health）、越界与未知路径均返回 404
    for (const badPath of ['/legacy', '/api/health', '/assets/nonexistent.js', '/assets/chunks/tab-unknown.js', '/%2e%2e/plugin.json']) {
      const resp = await fetch(`${webBase}${badPath}`)
      assert.equal(resp.status, 404, `未知、已下线或越界路径 ${badPath} 必须返回 404`)
    }
    for (const badPost of ['/api/rpc', '/api/storage', '/api/workspaces']) {
      const resp = await fetch(`${webBase}${badPost}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      assert.equal(resp.status, 404, `已物理删除的兼容桥路径 ${badPost} 必须返回 404`)
    }
    for (const rawBad of ['/../plugin.json', '/assets/../app.js', '/%2e%2e/plugin.json']) {
      const status = await rawHttpGetStatus(sidecar.webPort, rawBad)
      assert.equal(status, 404, `原始穿越路径 ${rawBad} 必须返回 404`)
    }

    // 4c. 不重启 Sidecar 就地覆写安装目录 app.js 与 index.html，立即返回新内容且零 404
    const hotIndex = '<!doctype html><html><body><div id="root">hot-reloaded</div><script type="module" src="/assets/app.js?v=hot2"></script></body></html>'
    const hotAppJs = 'export const HOT_RELOADED = "t8-live-hot-update";\n'
    const installedIndexPath = path.join(installedWebDir, 'index.html')
    const installedAppJsPath = path.join(installedWebDir, 'assets', 'app.js')
    await fsp.writeFile(installedIndexPath, hotIndex, 'utf8')
    await fsp.writeFile(installedAppJsPath, hotAppJs, 'utf8')
    const future = new Date(Date.now() + 2000)
    await fsp.utimes(installedIndexPath, future, future)
    await fsp.utimes(installedAppJsPath, future, future)

    const hotIndexResp = await fetch(`${webBase}/`)
    assert.equal(hotIndexResp.status, 200)
    assert.equal(hotIndexResp.headers.get('cache-control'), 'no-cache')
    assert.equal(await hotIndexResp.text(), hotIndex)

    const hotAppResp = await fetch(`${webBase}/assets/app.js`)
    assert.equal(hotAppResp.status, 200)
    assert.equal(hotAppResp.headers.get('cache-control'), 'no-cache')
    assert.equal(await hotAppResp.text(), hotAppJs)
  })

  it('接缝二 & 接缝三：安装态双进程偏好互通、日志新端点、增量轮询头与零缓存污染', async (t) => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p2-t8-s23-'))
    const installTarget = path.join(tempRoot, 'installed-plugin')
    const dataDir = path.join(tempRoot, 'plugin-data')
    const homeDir = path.join(tempRoot, 'fake-home')
    const mcpCwd = path.join(tempRoot, 'mcp-cwd')
    const mdWorkspace = path.join(tempRoot, 'md-workspace')

    let sidecar: StandaloneSidecarProc | null = null
    let client: Client | null = null

    t.after(async () => {
      if (client) await client.close().catch(() => {})
      if (sidecar) await sidecar.stop().catch(() => {})
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
    })

    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    await fsp.mkdir(mcpCwd, { recursive: true })
    await fsp.mkdir(path.join(mdWorkspace, '.scratch'), { recursive: true })
    await fsp.mkdir(path.join(mdWorkspace, 'docs', 'agents'), { recursive: true })
    await fsp.writeFile(
      path.join(mdWorkspace, 'docs', 'agents', 'workspace.yaml'),
      `version: 2\nbackendId: markdown\npickedAt: ${Date.now()}\nsource: user\n`,
      'utf8',
    )

    const installRun = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'install-plugin.mts'), `--target=${installTarget}`],
      { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true },
    )
    assert.equal(installRun.status, 0, `install-plugin.mts 失败：${installRun.stdout}\n${installRun.stderr}`)

    sidecar = await spawnInstalledSidecar({ installTarget, dataDir, homeDir })
    const webBase = `http://127.0.0.1:${sidecar.webPort}`

    const discoveryPath = path.join(dataDir, 'sidecar-ipc.json')
    assert.equal(fsSync.existsSync(discoveryPath), true, 'Sidecar 必须写出 sidecar-ipc.json')

    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    )
    const installedMcpEntry = path.join(installTarget, 'dist', 'mcp-server.mjs')
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [installedMcpEntry, `--plugin-root=${installTarget}`, `--data-dir=${dataDir}`],
      cwd: mcpCwd,
      env: {
        ...cleanEnv,
        PLUGIN_DATA: dataDir,
        HOME: homeDir,
        USERPROFILE: homeDir,
      },
    })
    client = new Client({ name: 'p2-t8-installed-client', version: '2.0.0' }, { capabilities: {} })
    await client.connect(transport)

    const postWeb = async <T = any>(route: string, body: unknown, headers: Record<string, string> = {}) => {
      const resp = await fetch(`${webBase}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })
      return { status: resp.status, headers: resp.headers, json: (await resp.json()) as T }
    }

    // 1. 安装态双进程偏好双向互通（同一份 ${dataDir}/ui-prefs.json）
    const p1 = await postWeb('/api/v1/prefs.set', { key: 'matt-deck:antigravity-send-mode', value: 'context' })
    assert.equal(p1.status, 200)
    assert.equal(p1.json.ok, true)

    const p2 = await postWeb('/api/v1/prefs.set', { key: 'matt-deck:auto-inline-bar', value: 'off' })
    assert.equal(p2.status, 200)
    assert.equal(p2.json.ok, true)

    const mcpPrefsRead = (await client.callTool({
      name: 'deck_status_prefs',
      arguments: { action: 'get' },
    })) as { isError?: boolean; structuredContent?: { prefs?: Record<string, string> } }
    assert.ok(!mcpPrefsRead.isError)
    assert.equal(mcpPrefsRead.structuredContent?.prefs?.['matt-deck:antigravity-send-mode'], 'context')
    assert.equal(mcpPrefsRead.structuredContent?.prefs?.['matt-deck:auto-inline-bar'], 'off')

    const mcpBar = (await client.callTool({
      name: 'deck_status_bar',
      arguments: { cwd: mdWorkspace, force: true },
    })) as { isError?: boolean; structuredContent?: { ok?: boolean; prefs?: Record<string, string> } }
    assert.ok(!mcpBar.isError)
    assert.equal(mcpBar.structuredContent?.ok, true)
    assert.equal(mcpBar.structuredContent?.prefs?.['matt-deck:antigravity-send-mode'], 'context')
    assert.equal(mcpBar.structuredContent?.prefs?.['matt-deck:auto-inline-bar'], 'off')

    const mcpPrefsWrite = (await client.callTool({
      name: 'deck_status_prefs',
      arguments: { action: 'set', key: 'matt-deck:auto-inline-bar', value: 'on' },
    })) as { isError?: boolean; structuredContent?: { prefs?: Record<string, string> } }
    assert.ok(!mcpPrefsWrite.isError)
    assert.equal(mcpPrefsWrite.structuredContent?.prefs?.['matt-deck:auto-inline-bar'], 'on')

    const webPrefsRead = await postWeb('/api/v1/prefs.get', {})
    assert.equal(webPrefsRead.status, 200)
    assert.equal(webPrefsRead.json.data?.prefs?.['matt-deck:auto-inline-bar'], 'on')

    const diskPrefs = JSON.parse(await fsp.readFile(path.join(dataDir, 'ui-prefs.json'), 'utf8')) as Record<string, string>
    assert.equal(diskPrefs['matt-deck:antigravity-send-mode'], 'context')
    assert.equal(diskPrefs['matt-deck:auto-inline-bar'], 'on')

    // 2. 日志新端点闭环：logs.switch.set + logs.batch（脱敏）+ logs.export + logs.clear
    const swOn = await postWeb('/api/v1/logs.switch.set', { enabled: true })
    assert.equal(swOn.status, 200)
    assert.equal(swOn.json.ok, true)
    assert.equal(swOn.json.data?.enabled, true)

    const secretVal = 'ghp_t8InstalledSecretValue987654321'
    const batchRes = await postWeb('/api/v1/logs.batch', {
      entries: [
        { level: 'info', event: 'ui.t8.probe', fields: { tab: 'settings' } },
        { level: 'warn', event: 'ui.t8.secret', fields: { token: secretVal } },
      ],
      droppedCount: 0,
    })
    assert.equal(batchRes.status, 200)
    assert.equal(batchRes.json.ok, true)
    assert.equal(batchRes.json.data?.accepted, 2)

    const exportRes = await postWeb('/api/v1/logs.export', { cwd: mdWorkspace })
    assert.equal(exportRes.status, 200)
    assert.equal(exportRes.json.ok, true)
    const exportPath = String(exportRes.json.data?.exportPath || '')
    assert.ok(exportPath.startsWith(path.join(dataDir, 'cache')), `导出路径必须落盘在 \${dataDir}/cache：${exportPath}`)

    const logsDir = path.join(dataDir, 'cache', 'logs')
    await fsp.mkdir(logsDir, { recursive: true })
    const oldLog = path.join(logsDir, '2020-01-01.log')
    await fsp.writeFile(oldLog, '{"v":3,"ts":1577836800000,"level":"info","event":"old","fields":{}}\n', 'utf8')
    const clearRes = await postWeb('/api/v1/logs.clear', { date: '2020-01-01' })
    assert.equal(clearRes.status, 200)
    assert.equal(clearRes.json.ok, true)
    assert.equal(clearRes.json.data?.removed, 1)
    assert.equal(fsSync.existsSync(oldLog), false)

    const logFiles = await fsp.readdir(logsDir)
    const joinedLogs = (await Promise.all(logFiles.map((f) => fsp.readFile(path.join(logsDir, f), 'utf8')))).join('\n')
    assert.equal(joinedLogs.includes(secretVal), false, '敏感令牌原文绝不允许落入诊断日志')

    const swOff = await postWeb('/api/v1/logs.switch.set', { enabled: false })
    assert.equal(swOff.status, 200)
    assert.equal(swOff.json.data?.enabled, false)

    // 3. 增量轮询协议与 X-Sidecar-Background-Poll: 1 响应头
    const snap0 = await postWeb('/api/v1/snapshot.read', { cwd: mdWorkspace, view: 'board' })
    assert.equal(snap0.status, 200)
    assert.equal(snap0.json.ok, true)
    const baseRev = Number(snap0.json.data?.rev ?? 0)

    const poll1 = await postWeb(
      '/api/v1/snapshot.changes',
      { cwd: mdWorkspace, sinceRev: baseRev },
      { 'X-Sidecar-Background-Poll': '1' },
    )
    assert.equal(poll1.status, 200)
    assert.equal(poll1.headers.get('x-sidecar-background-poll'), '1')
    assert.equal(poll1.json.ok, true)
    assert.equal(poll1.json.data?.unchanged, true)
    assert.equal(poll1.json.data?.changed, false)
    assert.equal(poll1.json.data?.rev, baseRev)
    const etag1 = String(poll1.json.data?.etag || '')
    assert.ok(etag1.length > 0)

    const created = (await client.callTool({
      name: 'deck_issue_create',
      arguments: { cwd: mdWorkspace, kind: 'issue', title: 'T8 安装态增量同步工单' },
    })) as { isError?: boolean; structuredContent?: { status?: string } }
    assert.ok(!created.isError)
    assert.equal(created.structuredContent?.status, 'ok')

    const refreshed = await postWeb('/api/v1/snapshot.refresh', { cwd: mdWorkspace, reason: 'write', force: true })
    assert.equal(refreshed.status, 200)
    assert.equal(refreshed.json.ok, true)

    const poll2 = await postWeb(
      '/api/v1/snapshot.changes',
      { cwd: mdWorkspace, sinceRev: baseRev, etag: etag1 },
      { 'X-Sidecar-Background-Poll': '1' },
    )
    assert.equal(poll2.status, 200)
    assert.equal(poll2.headers.get('x-sidecar-background-poll'), '1')
    assert.equal(poll2.json.ok, true)
    assert.equal(poll2.json.data?.changed, true)
    assert.equal(poll2.json.data?.unchanged, false)
    assert.ok(Number(poll2.json.data?.rev) > baseRev)
    assert.notEqual(poll2.json.data?.etag, etag1)

    // 4. 优雅关停并验证零缓存污染
    await client.close()
    client = null
    await sidecar.stop()
    sidecar = null

    assert.equal(fsSync.existsSync(discoveryPath), false, '优雅关停后必须清理 sidecar-ipc.json')
    assert.equal(fsSync.existsSync(path.join(installTarget, '.dsh-mattskillsdeck-cache')), false)
    assert.equal(fsSync.existsSync(path.join(installTarget, 'sidecars', 'deck_pane', '.dsh-mattskillsdeck-cache')), false)
    assert.equal(fsSync.existsSync(path.join(mcpCwd, '.dsh-mattskillsdeck-cache')), false)
    assert.equal(fsSync.existsSync(path.join(REPO_ROOT, 'sidecars', 'deck_pane', '.dsh-mattskillsdeck-cache')), false)

    const wsCacheDir = path.join(mdWorkspace, '.dsh-mattskillsdeck-cache')
    if (fsSync.existsSync(wsCacheDir)) {
      assert.deepEqual(await fsp.readdir(wsCacheDir), ['snapshot'])
    }
  })
})
