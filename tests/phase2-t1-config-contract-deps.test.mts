/**
 * tests/phase2-t1-config-contract-deps.test.mts
 *
 * 阶段二票 #01 验收测试：
 *   1. 原生 YAML ESM 生成器（locale / prompt）写入与 --check 一致性验证（生成物导出校验、缺失自动生成、漂移判红、.gitignore 与派生文件头，且不写出 src/client/ 旧文件）；
 *   2. 向后兼容补齐 /api/v1/logs.switch.set、/api/v1/logs.clear、/api/v1/logs.batch 与增强版 /api/v1/snapshot.changes
 *      （etag / unchanged / full / X-Sidecar-Background-Poll: 1）真实 HTTP 端到端测试（同时覆盖 node:http 与 SidecarApp 挂载）；
 *   3. 真实 dependency-cruiser 对抗测试：验证 src/web/ 引入 src/server/ 触发 web-no-server-or-domain-import 违规判红。
 */

import * as assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { WEB_LOCALE_DATA_REL } from '../scripts/lib/copy-config.mts'
import { WEB_PROMPT_DATA_REL } from '../scripts/lib/prompt-config.mts'

function looksDerived(absPath: string): boolean {
  try {
    const head = fsSync.readFileSync(absPath, 'utf8').slice(0, 300)
    return head.includes('AUTO-GENERATED') || head.includes('人手不改') || head.includes('DO NOT EDIT')
  } catch {
    return false
  }
}
import { createSidecarAssembly, type SidecarAssembly } from '../src/server/assembly.js'
import { createWebRouteHandler, registerWebRoutes, type SidecarAppLike } from '../src/server/http/web-routes.js'
import { createSidecarServices } from '../src/server/services/index.js'
import { WEB_ROUTES } from '../src/shared/api-contract/index.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEPCRUISE_BIN = path.join(REPO_ROOT, 'node_modules', 'dependency-cruiser', 'bin', 'dependency-cruiser.mjs')
const DEPCRUISE_CONFIG = path.join(REPO_ROOT, '.dependency-cruiser.ts')
const WEB_TOKEN = 'test-web-sidecar-token-phase2-t1'

interface DepCruiseViolation {
  from: string
  to: string
  rule: { name: string; severity: string }
}

async function copyDirRecursive(srcDir: string, dstDir: string): Promise<void> {
  await fsp.mkdir(dstDir, { recursive: true })
  const entries = await fsp.readdir(srcDir, { withFileTypes: true })
  for (const entry of entries) {
    const src = path.join(srcDir, entry.name)
    const dst = path.join(dstDir, entry.name)
    if (entry.isDirectory()) {
      await copyDirRecursive(src, dst)
    } else if (entry.isFile()) {
      await fsp.copyFile(src, dst)
    }
  }
}

async function httpJson<T = Record<string, unknown>>(
  baseUrl: string,
  routePath: string,
  init: {
    method?: string
    body?: unknown
    headers?: Record<string, string>
    token?: string | null
  } = {},
): Promise<{ status: number; headers: Headers; data: T }> {
  const method = init.method ?? 'POST'
  const headers: Record<string, string> = { ...(init.headers || {}) }
  if (init.token !== null) {
    headers['X-Sidecar-Token'] = init.token ?? WEB_TOKEN
  }

  let bodyStr: string | undefined
  if (init.body !== undefined) {
    bodyStr = JSON.stringify(init.body)
    headers['Content-Type'] = 'application/json'
  } else if (method === 'POST') {
    bodyStr = '{}'
    headers['Content-Type'] = 'application/json'
  }

  const response = await fetch(`${baseUrl}${routePath}`, {
    method,
    headers,
    ...(bodyStr !== undefined ? { body: bodyStr } : {}),
  })
  const data = (await response.json()) as T
  return { status: response.status, headers: response.headers, data }
}

async function startHttpHarness(): Promise<{
  baseUrl: string
  rootDir: string
  cacheDir: string
  wsA: string
  assembly: SidecarAssembly
  services: ReturnType<typeof createSidecarServices>
  close(): Promise<void>
}> {
  const rootDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p2-t1-http-'))
  const dataDir = path.join(rootDir, 'plugin-data')
  const homeDir = path.join(rootDir, 'home')
  const pluginRoot = path.join(rootDir, 'plugin-root')
  const wsA = path.join(rootDir, 'ws-alpha')

  await fsp.mkdir(dataDir, { recursive: true })
  await fsp.mkdir(homeDir, { recursive: true })
  await fsp.mkdir(path.join(pluginRoot, 'skills', 'wayfinder'), { recursive: true })
  await fsp.writeFile(path.join(pluginRoot, 'skills', 'wayfinder', 'SKILL.md'), '# wayfinder\n', 'utf8')
  await fsp.mkdir(path.join(wsA, '.scratch'), { recursive: true })
  await fsp.writeFile(path.join(wsA, '.scratch', 'README.md'), '# Alpha\n', 'utf8')

  const assembly = await createSidecarAssembly({
    pluginRoot,
    dataDir,
    homeDir,
    pluginVersion: '2.0.0-p2-t1',
    stderrWrite: () => {},
  })

  const services = createSidecarServices(assembly)
  const handleWeb = createWebRouteHandler(services, { webToken: WEB_TOKEN })

  const server = http.createServer(async (req, res) => {
    try {
      if (await handleWeb(req, res)) return
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, error: { code: 'workspace_not_found', message: 'Not Found' } }))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, error: String(err) }))
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })

  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    rootDir,
    cacheDir: assembly.ports.env.cacheDir,
    wsA,
    assembly,
    services,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await assembly.dispose()
      await fsp.rm(rootDir, { recursive: true, force: true }).catch(() => {})
    },
  }
}

describe('阶段二 #01 双轨配置生成、契约增补与依赖图加严验收测试', () => {
  it('1. 原生 YAML ESM 生成器写入、--check 一致性（缺失自生 / 漂移判红）且零旧 src/client 生成物', async (t) => {
    // 1a. 真仓 --check 必绿，且仅两份原生生成物存在、带派生头并被 .gitignore 忽略
    for (const scriptRel of ['scripts/generate-locale-config.mts', 'scripts/generate-prompt-config.mts']) {
      const checkRun = spawnSync(process.execPath, [path.join(REPO_ROOT, scriptRel), '--check'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        windowsHide: true,
      })
      assert.equal(checkRun.status, 0, `${scriptRel} --check 失败: ${checkRun.stdout}\n${checkRun.stderr}`)
    }

    const generatedRels = [WEB_LOCALE_DATA_REL, WEB_PROMPT_DATA_REL]
    const gitignoreText = await fsp.readFile(path.join(REPO_ROOT, '.gitignore'), 'utf8')
    for (const rel of generatedRels) {
      const abs = path.join(REPO_ROOT, rel)
      assert.equal(fsSync.existsSync(abs), true, `缺少原生生成物: ${rel}`)
      assert.equal(looksDerived(abs), true, `生成物必须带派生文件头以排除构建输入: ${rel}`)
      assert.equal(gitignoreText.includes(`/${rel}`), true, `.gitignore 必须包含 /${rel}`)
    }
    assert.equal(fsSync.existsSync(path.join(REPO_ROOT, 'src/client/kernel/locale-data.ts')), false, '禁止再生成旧 src/client/kernel/locale-data.ts')
    assert.equal(fsSync.existsSync(path.join(REPO_ROOT, 'src/client/kernel/prompt-data.ts')), false, '禁止再生成旧 src/client/kernel/prompt-data.ts')

    // 1b. 动态加载两份原生 ESM 生成物，校验导出数据完备且无 use 泄漏
    const webLocale = (await import(pathToFileURL(path.join(REPO_ROOT, WEB_LOCALE_DATA_REL)).href)) as {
      LOCALE_LANGS: ReadonlyArray<string>
      LANG_CONFIG: { default: string; languages: Record<string, unknown> }
      LOCALE_COPY: Record<string, Record<string, string>>
    }
    assert.ok(webLocale.LOCALE_LANGS.includes('zh') && webLocale.LOCALE_LANGS.includes('en'))
    assert.ok(Object.keys(webLocale.LOCALE_COPY.zh || {}).length >= 1030)

    const webPrompt = (await import(pathToFileURL(path.join(REPO_ROOT, WEB_PROMPT_DATA_REL)).href)) as {
      PROMPT_TEMPLATE_DATA: Record<string, { version: number; placeholders: ReadonlyArray<string>; zh: string; en: string }>
      PROMPT_FRAGMENT_DATA: Record<string, unknown>
      LANGUAGES_YAML: { default: string; languages: Record<string, unknown> }
    }
    assert.equal(Object.keys(webPrompt.PROMPT_TEMPLATE_DATA).length, 27)
    for (const [id, entry] of Object.entries(webPrompt.PROMPT_TEMPLATE_DATA)) {
      assert.equal(Object.prototype.hasOwnProperty.call(entry, 'use'), false, `web prompt-data 不得含 use 字段: ${id}`)
    }

    // 1c. 在隔离临时仓中演练「全新检出缺失自生」与「漂移必判红」，并确认绝不写出旧 src/client 生成物
    const tmpRepo = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p2-t1-gen-'))
    t.after(async () => {
      await fsp.rm(tmpRepo, { recursive: true, force: true }).catch(() => {})
    })

    await copyDirRecursive(path.join(REPO_ROOT, 'config'), path.join(tmpRepo, 'config'))
    await copyDirRecursive(path.join(REPO_ROOT, 'scripts', 'lib'), path.join(tmpRepo, 'scripts', 'lib'))
    await fsp.mkdir(path.join(tmpRepo, 'scripts'), { recursive: true })
    for (const s of ['generate-time-config.mts', 'generate-locale-config.mts', 'generate-prompt-config.mts']) {
      await fsp.copyFile(path.join(REPO_ROOT, 'scripts', s), path.join(tmpRepo, 'scripts', s))
    }
    await fsp.symlink(path.join(REPO_ROOT, 'node_modules'), path.join(tmpRepo, 'node_modules'), 'junction')

    // 全新检出（磁盘无任何生成物）：--check 现场补齐原生前端生成物并判 PASS
    for (const s of ['generate-locale-config.mts', 'generate-prompt-config.mts']) {
      const freshRun = spawnSync(process.execPath, [path.join(tmpRepo, 'scripts', s), '--check'], {
        cwd: tmpRepo,
        encoding: 'utf8',
        windowsHide: true,
      })
      assert.equal(freshRun.status, 0, `全新检出 ${s} --check 应自动生成并判过: ${freshRun.stdout}\n${freshRun.stderr}`)
    }
    for (const rel of generatedRels) {
      assert.equal(fsSync.existsSync(path.join(tmpRepo, rel)), true, `全新检出 --check 应写出 ${rel}`)
    }
    assert.equal(fsSync.existsSync(path.join(tmpRepo, 'src/client/kernel/locale-data.ts')), false, '临时仓也不得写出旧 src/client/kernel/locale-data.ts')
    assert.equal(fsSync.existsSync(path.join(tmpRepo, 'src/client/kernel/prompt-data.ts')), false, '临时仓也不得写出旧 src/client/kernel/prompt-data.ts')

    // 篡改任一生成物（web 侧或 legacy 侧），--check 必须判红（退出码 1）
    await fsp.appendFile(path.join(tmpRepo, WEB_LOCALE_DATA_REL), '\n// drifted\n', 'utf8')
    const driftWebLocale = spawnSync(process.execPath, [path.join(tmpRepo, 'scripts', 'generate-locale-config.mts'), '--check'], {
      cwd: tmpRepo,
      encoding: 'utf8',
      windowsHide: true,
    })
    assert.equal(driftWebLocale.status, 1, 'web locale-data 漂移时 --check 必须判红')
    assert.match(driftWebLocale.stdout, /FAIL/)

    await fsp.appendFile(path.join(tmpRepo, WEB_PROMPT_DATA_REL), '\n// drifted\n', 'utf8')
    const driftWebPrompt = spawnSync(process.execPath, [path.join(tmpRepo, 'scripts', 'generate-prompt-config.mts'), '--check'], {
      cwd: tmpRepo,
      encoding: 'utf8',
      windowsHide: true,
    })
    assert.equal(driftWebPrompt.status, 1, 'web prompt-data 漂移时 --check 必须判红')
    assert.match(driftWebPrompt.stdout, /FAIL/)

    // 重新运行写盘模式修复漂移，再跑 --check 必须恢复 PASS
    for (const s of ['generate-locale-config.mts', 'generate-prompt-config.mts']) {
      const fixRun = spawnSync(process.execPath, [path.join(tmpRepo, 'scripts', s)], {
        cwd: tmpRepo,
        encoding: 'utf8',
        windowsHide: true,
      })
      assert.equal(fixRun.status, 0)
      const recheckRun = spawnSync(process.execPath, [path.join(tmpRepo, 'scripts', s), '--check'], {
        cwd: tmpRepo,
        encoding: 'utf8',
        windowsHide: true,
      })
      assert.equal(recheckRun.status, 0)
    }
  })

  it('2. 3 条新 /api/v1/logs.* 路由与增强版 /api/v1/snapshot.changes 真实 HTTP 端到端测试', async (t) => {
    const h = await startHttpHarness()
    t.after(async () => {
      await h.close()
    })

    // 2a. 验证 WEB_ROUTES 包含全部 3 条新路由且均为 POST
    assert.equal(WEB_ROUTES.logsSwitchSet.path, '/api/v1/logs.switch.set')
    assert.equal(WEB_ROUTES.logsSwitchSet.method, 'POST')
    assert.equal(WEB_ROUTES.logsClear.path, '/api/v1/logs.clear')
    assert.equal(WEB_ROUTES.logsClear.method, 'POST')
    assert.equal(WEB_ROUTES.logsBatch.path, '/api/v1/logs.batch')
    assert.equal(WEB_ROUTES.logsBatch.method, 'POST')

    // 2b. /api/v1/logs.switch.set 参数校验 + 开关真实切换
    const badSwitch = await httpJson<{ ok: boolean; error: { code: string } }>(
      h.baseUrl,
      '/api/v1/logs.switch.set',
      { body: { enabled: 'yes' } },
    )
    assert.equal(badSwitch.status, 400)
    assert.equal(badSwitch.data.error.code, 'invalid_input')

    const switchOn = await httpJson<{ ok: boolean; data: { ok: boolean; enabled: boolean } }>(
      h.baseUrl,
      '/api/v1/logs.switch.set',
      { body: { enabled: true } },
    )
    assert.equal(switchOn.status, 200)
    assert.equal(switchOn.data.ok, true)
    assert.equal(switchOn.data.data.ok, true)
    assert.equal(switchOn.data.data.enabled, true)

    const statusAfterOn = await httpJson<{ ok: boolean; data: { enabled: boolean } }>(
      h.baseUrl,
      '/api/v1/logs.status',
      { body: {} },
    )
    assert.equal(statusAfterOn.status, 200)
    assert.equal(statusAfterOn.data.data.enabled, true)

    // 2c. /api/v1/logs.batch 校验、脱敏白名单防线与真实落盘
    const badBatch = await httpJson<{ ok: boolean; error: { code: string } }>(
      h.baseUrl,
      '/api/v1/logs.batch',
      { body: { entries: [{ event: '' }] } },
    )
    assert.equal(badBatch.status, 400)
    assert.equal(badBatch.data.error.code, 'invalid_input')

    const secretToken = 'ghp_superSecretTokenValue1234567890'
    const bearerHeader = 'Bearer very-secret-bearer-token'
    const batchRes = await httpJson<{ ok: boolean; data: { ok: boolean; accepted: number } }>(
      h.baseUrl,
      '/api/v1/logs.batch',
      {
        body: {
          entries: [
            { level: 'info', event: 'ui.tab.switch', fields: { tab: 'board', safeCount: 2 } },
            {
              level: 'warn',
              event: 'ui.auth.check',
              fields: { token: secretToken, authorization: bearerHeader, note: 'ok' },
            },
          ],
          droppedCount: 0,
        },
      },
    )
    assert.equal(batchRes.status, 200)
    assert.equal(batchRes.data.ok, true)
    assert.equal(batchRes.data.data.ok, true)
    assert.equal(batchRes.data.data.accepted, 2)

    await h.assembly.logger.flushNow?.()
    const logDir = path.join(h.cacheDir, 'logs')
    const logFiles = fsSync.existsSync(logDir) ? await fsp.readdir(logDir) : []
    assert.ok(logFiles.length > 0, 'logs.batch 刷盘后应产生日志文件')
    const combinedLog = (
      await Promise.all(logFiles.map((f) => fsp.readFile(path.join(logDir, f), 'utf8').catch(() => '')))
    ).join('\n')
    assert.equal(combinedLog.includes(secretToken), false, '敏感 token 原文绝不允许落盘')
    assert.equal(combinedLog.includes(bearerHeader), false, 'Bearer 凭据原文绝不允许落盘')
    assert.equal(combinedLog.includes('[REDACTED]'), true, '脱敏字段应被替换为 [REDACTED]')

    const switchOff = await httpJson<{ ok: boolean; data: { ok: boolean; enabled: boolean } }>(
      h.baseUrl,
      '/api/v1/logs.switch.set',
      { body: { enabled: false } },
    )
    assert.equal(switchOff.status, 200)
    assert.equal(switchOff.data.data.enabled, false)

    // 2d. /api/v1/logs.clear 日期校验、旧日志清理与保护当天日志
    const badClear = await httpJson<{ ok: boolean; error: { code: string } }>(
      h.baseUrl,
      '/api/v1/logs.clear',
      { body: { date: '../2020-01-01' } },
    )
    assert.equal(badClear.status, 400)
    assert.equal(badClear.data.error.code, 'invalid_input')

    await fsp.mkdir(logDir, { recursive: true })
    const oldLogFile = path.join(logDir, '2020-01-01.log')
    await fsp.writeFile(oldLogFile, '{"v":3,"ts":1577836800000,"level":"info","event":"old","fields":{}}\n', 'utf8')

    const clearOld = await httpJson<{ ok: boolean; data: { ok: boolean; removed: number } }>(
      h.baseUrl,
      '/api/v1/logs.clear',
      { body: { date: '2020-01-01' } },
    )
    assert.equal(clearOld.status, 200)
    assert.equal(clearOld.data.ok, true)
    assert.equal(clearOld.data.data.ok, true)
    assert.equal(clearOld.data.data.removed, 1)
    assert.equal(fsSync.existsSync(oldLogFile), false)

    // 2e. /api/v1/snapshot.changes 增强字段（etag / unchanged / full / X-Sidecar-Background-Poll）
    const selectRes = await httpJson<{ ok: boolean }>(h.baseUrl, '/api/v1/workspace.selectBackend', {
      body: { cwd: h.wsA, backendId: 'markdown' },
    })
    assert.equal(selectRes.status, 200)

    const snapRead = await httpJson<{ ok: boolean; data: { cwd: string; rev: number } }>(
      h.baseUrl,
      '/api/v1/snapshot.read',
      { body: { cwd: h.wsA, view: 'board' } },
    )
    assert.equal(snapRead.status, 200)
    const baseRev = snapRead.data.data.rev

    const pollChanges1 = await httpJson<{
      ok: boolean
      data: { cwd: string; rev: number; changed: boolean; etag?: string; unchanged?: boolean; full?: boolean; snapshot?: unknown }
    }>(h.baseUrl, '/api/v1/snapshot.changes', {
      headers: { 'X-Sidecar-Background-Poll': '1' },
      body: { cwd: h.wsA, sinceRev: baseRev },
    })
    assert.equal(pollChanges1.status, 200)
    assert.equal(pollChanges1.headers.get('x-sidecar-background-poll'), '1')
    assert.equal(pollChanges1.data.ok, true)
    assert.equal(pollChanges1.data.data.rev, baseRev)
    assert.equal(pollChanges1.data.data.changed, false)
    assert.equal(pollChanges1.data.data.unchanged, true)
    assert.equal(pollChanges1.data.data.full, false)
    assert.equal(typeof pollChanges1.data.data.etag, 'string')
    assert.ok((pollChanges1.data.data.etag || '').length > 0)
    assert.equal(pollChanges1.data.data.snapshot, undefined)

    const firstEtag = pollChanges1.data.data.etag as string

    // 携带一致 etag 且无变化时返回最小回执 { cwd, rev, changed: false, unchanged: true, etag }
    const pollChanges2 = await httpJson<{
      ok: boolean
      data: { cwd: string; rev: number; changed: boolean; etag?: string; unchanged?: boolean; snapshot?: unknown }
    }>(h.baseUrl, '/api/v1/snapshot.changes', {
      headers: { 'X-Sidecar-Background-Poll': '1' },
      body: { cwd: h.wsA, sinceRev: baseRev, etag: firstEtag },
    })
    assert.equal(pollChanges2.status, 200)
    assert.equal(pollChanges2.data.data.changed, false)
    assert.equal(pollChanges2.data.data.unchanged, true)
    assert.equal(pollChanges2.data.data.etag, firstEtag)
    assert.equal(pollChanges2.data.data.rev, baseRev)
    assert.equal(pollChanges2.data.data.snapshot, undefined)

    // 写入一张新票并触发写后刷新以推进 rev 后，变化必须被检测到且生成新 etag
    const created = await httpJson<{ ok: boolean; data: { key: string } }>(h.baseUrl, '/api/v1/tickets.create', {
      body: { cwd: h.wsA, kind: 'issue', title: 'Phase2 T1 ETag Change Probe' },
    })
    assert.equal(created.status, 200)
    assert.equal(created.data.ok, true)

    const refreshed = await httpJson<{ ok: boolean; data: { accepted: boolean; rev: number } }>(
      h.baseUrl,
      '/api/v1/snapshot.refresh',
      { body: { cwd: h.wsA, reason: 'write', force: true } },
    )
    assert.equal(refreshed.status, 200)
    assert.equal(refreshed.data.ok, true)

    const afterWriteChanges = await httpJson<{
      ok: boolean
      data: { cwd: string; rev: number; changed: boolean; etag?: string; unchanged?: boolean; full?: boolean; snapshot?: unknown }
    }>(h.baseUrl, '/api/v1/snapshot.changes', {
      body: { cwd: h.wsA, sinceRev: baseRev, etag: firstEtag },
    })
    assert.equal(afterWriteChanges.status, 200)
    assert.equal(afterWriteChanges.headers.get('x-sidecar-background-poll'), null)
    assert.equal(afterWriteChanges.data.data.changed, true)
    assert.equal(afterWriteChanges.data.data.unchanged, false)
    assert.ok(afterWriteChanges.data.data.rev > baseRev)
    assert.notEqual(afterWriteChanges.data.data.etag, firstEtag)
    assert.notEqual(afterWriteChanges.data.data.snapshot, undefined)

    // 2f. 验证 SidecarAppLike 模式挂载同样包含全部 37 条精确路由且识别 X-Sidecar-Background-Poll
    const registered = new Map<
      string,
      {
        method?: string
        handler: (
          data: Record<string, unknown>,
          req?: { headers?: Record<string, string | string[] | undefined> | Headers },
        ) => Promise<unknown> | unknown
      }
    >()
    const mockApp: SidecarAppLike = {
      api(routePath, handler, method) {
        registered.set(routePath, { method, handler })
      },
    }
    registerWebRoutes(mockApp, h.services, { webToken: WEB_TOKEN })
    assert.equal(registered.size, Object.keys(WEB_ROUTES).length)
    const appChangesEntry = registered.get('/api/v1/snapshot.changes')
    assert.ok(appChangesEntry)
    const appRes = (await appChangesEntry.handler(
      { cwd: h.wsA, sinceRev: afterWriteChanges.data.data.rev, etag: afterWriteChanges.data.data.etag },
      { headers: { 'x-sidecar-token': WEB_TOKEN, 'x-sidecar-background-poll': '1' } },
    )) as { ok: boolean; data: { changed: boolean; unchanged?: boolean; etag?: string } }
    assert.equal(appRes.ok, true)
    assert.equal(appRes.data.changed, false)
    assert.equal(appRes.data.unchanged, true)
    assert.equal(appRes.data.etag, afterWriteChanges.data.data.etag)
  })

  it('3. 真实 dependency-cruiser 对抗测试：src/web/ 引入 src/server/ 与 src/host/ 触发 web-no-server-or-domain-import 判红', async (t) => {
    assert.equal(fsSync.existsSync(DEPCRUISE_BIN), true, 'dependency-cruiser 必须已安装')

    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p2-t1-depcruise-'))
    t.after(async () => {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
    })

    const files: Record<string, string> = {
      'src/shared/api-contract/index.ts': 'export const CONTRACT_OK = true\n',
      'src/web/generated/locale-data.ts': 'export const LOCALE_COPY = { zh: {}, en: {} } as const\n',
      'src/server/assembly.ts': 'export const SERVER_ASSEMBLY = true\n',
      'src/host/choiceStore.ts': 'export const HOST_CHOICE = true\n',
      'src/web/good-esm.ts':
        "import { CONTRACT_OK } from '../shared/api-contract/index.ts'\n" +
        "import { LOCALE_COPY } from './generated/locale-data.ts'\n" +
        'export const good = [CONTRACT_OK, LOCALE_COPY]\n',
      'src/web/bad-server-import.ts':
        "import { SERVER_ASSEMBLY } from '../server/assembly.ts'\n" +
        "import { HOST_CHOICE } from '../host/choiceStore.ts'\n" +
        'export const bad = [SERVER_ASSEMBLY, HOST_CHOICE]\n',
    }

    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(tmpDir, rel)
      await fsp.mkdir(path.dirname(abs), { recursive: true })
      await fsp.writeFile(abs, content, 'utf8')
    }

    const run = spawnSync(
      process.execPath,
      [DEPCRUISE_BIN, 'src', '--config', DEPCRUISE_CONFIG, '--output-type', 'json', '--no-progress'],
      { cwd: tmpDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true },
    )
    assert.ok(run.stdout.trim().length > 0, `dependency-cruiser 无输出: ${run.stderr}`)
    const parsed = JSON.parse(run.stdout) as { summary?: { violations?: DepCruiseViolation[] } }
    const violations = parsed.summary?.violations ?? []

    assert.equal(
      violations.filter((v) => v.from === 'src/web/good-esm.ts').length,
      0,
      'src/web/ 合法引入 shared 契约与 web/generated ESM 不应触发违规',
    )

    const caughtServer = violations.some(
      (v) =>
        v.rule?.name === 'web-no-server-or-domain-import' &&
        v.rule?.severity === 'error' &&
        v.from === 'src/web/bad-server-import.ts' &&
        v.to.includes('src/server/assembly.ts'),
    )
    const caughtHost = violations.some(
      (v) =>
        v.rule?.name === 'web-no-server-or-domain-import' &&
        v.rule?.severity === 'error' &&
        v.from === 'src/web/bad-server-import.ts' &&
        v.to.includes('src/host/choiceStore.ts'),
    )
    assert.equal(caughtServer, true, 'src/web/ 引入 src/server/ 必须触发 web-no-server-or-domain-import 违规判红')
    assert.equal(caughtHost, true, 'src/web/ 引入 src/host/ 必须触发 web-no-server-or-domain-import 违规判红')
  })
})
