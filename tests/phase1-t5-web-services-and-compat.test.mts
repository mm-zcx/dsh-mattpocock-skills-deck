// tests/phase1-t5-web-services-and-compat.test.mts —— 阶段一票 #05 接缝二 HTTP 端到端集成测试。
// 验证：7 大应用服务域（/api/v1/*）、HTTP 护栏（405/401/400）、SQLite 不可用退化诊断、
// Markdown 路径穿越拦截、多工作区并发隔离 + 单核视野上限 2，以及临时兼容桥与 ui-prefs.json 共享持久化。

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { createSidecarAssembly, type SidecarAssembly } from '../src/server/assembly.js'
import { createLegacyRpcCompatHandler } from '../src/server/http/legacy-rpc-compat.js'
import { createWebRouteHandler } from '../src/server/http/web-routes.js'
import { createSidecarServices } from '../src/server/services/index.js'
import { DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE } from '../src/shared/api-contract/index.js'

const WEB_TOKEN = 'test-web-sidecar-token-phase1-t5'

interface TestHarness {
  readonly baseUrl: string
  readonly rootDir: string
  readonly dataDir: string
  readonly homeDir: string
  readonly pluginRoot: string
  readonly wsA: string
  readonly wsB: string
  readonly wsC: string
  readonly assembly: SidecarAssembly
  readonly openedPaths: string[]
  readonly openedExternals: string[]
  readonly openedLogDirs: string[]
  close(): Promise<void>
}

async function seedBundledSkills(pluginRoot: string): Promise<void> {
  const roots = [
    { en: path.join(pluginRoot, 'skills'), zh: path.join(pluginRoot, 'skills-zh') },
    { en: path.join(pluginRoot, 'bundled-skills'), zh: path.join(pluginRoot, 'bundled-skills-zh') },
  ]
  const requiredSkills = ['wayfinder', 'setup-matt-pocock-skills', 'ask-matt']

  for (const pair of roots) {
    for (const name of requiredSkills) {
      const enDir = path.join(pair.en, name)
      await fsp.mkdir(enDir, { recursive: true })
      await fsp.writeFile(
        path.join(enDir, 'SKILL.md'),
        [
          '---',
          `name: ${name}`,
          `description: Test bundled skill ${name}`,
          '---',
          `# ${name}`,
          '',
          `English documentation body for ${name}.`,
        ].join('\n'),
        'utf8',
      )

      const zhDir = path.join(pair.zh, name)
      await fsp.mkdir(zhDir, { recursive: true })
      await fsp.writeFile(
        path.join(zhDir, 'SKILL.md'),
        [
          '---',
          `name: ${name}`,
          `description: 测试中文技能 ${name}`,
          '---',
          `# ${name}（中文）`,
          '',
          `这里是 ${name} 的中文对照文档。`,
        ].join('\n'),
        'utf8',
      )
    }
  }
}

async function initMarkdownWorkspace(wsDir: string, label: string): Promise<void> {
  await fsp.mkdir(path.join(wsDir, '.scratch'), { recursive: true })
  await fsp.writeFile(
    path.join(wsDir, '.scratch', 'README.md'),
    `# ${label}\n\nIsolated Markdown test workspace.\n`,
    'utf8',
  )
}

async function startHarness(opts: { probeSqlite?: () => Promise<void> } = {}): Promise<TestHarness> {
  const rootDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-t5-http-'))
  const dataDir = path.join(rootDir, 'plugin-data')
  const homeDir = path.join(rootDir, 'home')
  const pluginRoot = path.join(rootDir, 'plugin-root')
  const wsA = path.join(rootDir, 'ws-alpha')
  const wsB = path.join(rootDir, 'ws-beta')
  const wsC = path.join(rootDir, 'ws-gamma')

  await fsp.mkdir(dataDir, { recursive: true })
  await fsp.mkdir(homeDir, { recursive: true })
  await seedBundledSkills(pluginRoot)
  await initMarkdownWorkspace(wsA, 'Alpha Workspace')
  await initMarkdownWorkspace(wsB, 'Beta Workspace')
  await initMarkdownWorkspace(wsC, 'Gamma Workspace')

  const stderrLines: string[] = []
  const assembly = await createSidecarAssembly({
    pluginRoot,
    dataDir,
    homeDir,
    pluginVersion: '2.0.0-test',
    stderrWrite: (line) => {
      stderrLines.push(line)
    },
    ...(opts.probeSqlite ? { probeSqlite: opts.probeSqlite } : {}),
  })

  const openedPaths: string[] = []
  const openedExternals: string[] = []
  const openedLogDirs: string[] = []

  const services = createSidecarServices(assembly, {
    shell: {
      openPath: async (resolvedPath) => {
        openedPaths.push(resolvedPath)
        return { ok: true }
      },
      pickDirectory: async (req) => ({
        cancelled: false,
        selectedPath: req.initialDir || wsA,
      }),
      openExternal: async (normalizedUrl) => {
        openedExternals.push(normalizedUrl)
        return { opened: true }
      },
    },
    settingsLogs: {
      openLogDir: async (dirPath) => {
        openedLogDirs.push(dirPath)
        return { opened: true }
      },
    },
  })

  const handleWeb = createWebRouteHandler(services, { webToken: WEB_TOKEN })
  const handleCompat = createLegacyRpcCompatHandler(services)

  const server = http.createServer(async (req, res) => {
    try {
      if (await handleWeb(req, res)) return
      if (await handleCompat(req, res)) return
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
  const baseUrl = `http://127.0.0.1:${addr.port}`

  return {
    baseUrl,
    rootDir,
    dataDir,
    homeDir,
    pluginRoot,
    wsA,
    wsB,
    wsC,
    assembly,
    openedPaths,
    openedExternals,
    openedLogDirs,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await assembly.dispose()
      await fsp.rm(rootDir, { recursive: true, force: true }).catch(() => {})
    },
  }
}

async function httpJson<T = Record<string, unknown>>(
  baseUrl: string,
  routePath: string,
  init: {
    method?: string
    body?: unknown
    rawBody?: string
    token?: string | null
  } = {},
): Promise<{ status: number; data: T }> {
  const method = init.method ?? 'POST'
  const headers: Record<string, string> = {}
  if (init.token !== null) {
    headers['X-Sidecar-Token'] = init.token ?? WEB_TOKEN
  }

  let bodyStr: string | undefined
  if (init.rawBody !== undefined) {
    bodyStr = init.rawBody
    headers['Content-Type'] = 'application/json'
  } else if (init.body !== undefined) {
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
  return { status: response.status, data }
}

describe('阶段一 #05 Sidecar 7 大应用服务域、/api/v1/* 与临时兼容桥集成测试', () => {
  const harnesses: TestHarness[] = []

  after(async () => {
    for (const h of harnesses) {
      await h.close()
    }
  })

  it('7 大服务域 /api/v1/* 全流程与 HTTP 405/401/400 护栏均按契约工作', async () => {
    const h = await startHarness()
    harnesses.push(h)

    // 1. 域 1：健康检查与运行时诊断 + HTTP 方法/令牌/JSON 护栏
    const health = await httpJson<{ ok: boolean; data: { runtime: { sqliteAvailable: boolean } } }>(
      h.baseUrl,
      '/api/v1/health',
      { method: 'GET', token: null },
    )
    assert.equal(health.status, 200)
    assert.equal(health.data.ok, true)
    assert.equal(health.data.data.runtime.sqliteAvailable, true)

    const method405 = await httpJson<{ ok: boolean; error: { code: string } }>(
      h.baseUrl,
      '/api/v1/workspace.list',
      { method: 'GET' },
    )
    assert.equal(method405.status, 405)
    assert.equal(method405.data.ok, false)
    assert.equal(method405.data.error.code, 'invalid_input')

    const noToken401 = await httpJson<{ ok: boolean; error: { code: string } }>(
      h.baseUrl,
      '/api/v1/workspace.list',
      { method: 'POST', body: {}, token: null },
    )
    assert.equal(noToken401.status, 401)
    assert.equal(noToken401.data.error.code, 'auth_required')

    const badToken401 = await httpJson<{ ok: boolean; error: { code: string } }>(
      h.baseUrl,
      '/api/v1/workspace.list',
      { method: 'POST', body: {}, token: 'wrong-token' },
    )
    assert.equal(badToken401.status, 401)
    assert.equal(badToken401.data.error.code, 'auth_required')

    const badJson400 = await httpJson<{ ok: boolean; error: { code: string } }>(
      h.baseUrl,
      '/api/v1/workspace.list',
      { method: 'POST', rawBody: '{invalid-json' },
    )
    assert.equal(badJson400.status, 400)
    assert.equal(badJson400.data.error.code, 'invalid_input')

    // 2. 域 2：工作区选择、探测、列表、标签配色与视野上报
    const selectRes = await httpJson<{ ok: boolean; data: { backendId: string | null } }>(
      h.baseUrl,
      '/api/v1/workspace.selectBackend',
      { body: { cwd: h.wsA, backendId: 'markdown' } },
    )
    assert.equal(selectRes.status, 200)
    assert.equal(selectRes.data.ok, true)
    assert.equal(selectRes.data.data.backendId, 'markdown')

    const detectRes = await httpJson<{ ok: boolean; data: { backendId: string | null; candidates: unknown[] } }>(
      h.baseUrl,
      '/api/v1/workspace.detect',
      { body: { cwd: h.wsA, force: true } },
    )
    assert.equal(detectRes.status, 200)
    assert.equal(detectRes.data.ok, true)
    assert.equal(detectRes.data.data.backendId, 'markdown')
    assert.ok(Array.isArray(detectRes.data.data.candidates))

    const listRes = await httpJson<{ ok: boolean; data: { workspaces: Array<{ cwd: string; backendId: string | null }>; resolvedCwd: string | null } }>(
      h.baseUrl,
      '/api/v1/workspace.list',
      { body: { workspaceUris: [pathToFileURL(h.wsA).href] } },
    )
    assert.equal(listRes.status, 200)
    assert.equal(listRes.data.ok, true)
    assert.ok(listRes.data.data.workspaces.length >= 1)

    const colorsList = await httpJson<{ ok: boolean; data?: { rows: unknown[] }; error?: { code: string } }>(
      h.baseUrl,
      '/api/v1/workspace.labelColors.list',
      { body: { cwd: h.wsA } },
    )
    assert.equal(colorsList.status, 200)
    assert.equal(colorsList.data.ok, true)

    const colorsSave = await httpJson<{ ok: boolean; data?: { updated: number }; error?: { code: string } }>(
      h.baseUrl,
      '/api/v1/workspace.labelColors.save',
      { body: { cwd: h.wsA, changes: [{ name: 'bug', color: '#d73a4a' }] } },
    )
    assert.ok(colorsSave.status === 200 || colorsSave.data.error?.code === 'backend_unsupported')

    const attRes = await httpJson<{ ok: boolean; data: { activeRoots: string[]; maxActiveRoots: number } }>(
      h.baseUrl,
      '/api/v1/workspace.attention',
      { body: { windowId: 'win-1', cwd: h.wsA, visible: true } },
    )
    assert.equal(attRes.status, 200)
    assert.equal(attRes.data.data.maxActiveRoots, 2)
    assert.equal(attRes.data.data.activeRoots.length, 1)

    // 3. 域 3：快照读取、刷新、增量变化与通知历史
    const snapRead = await httpJson<{ ok: boolean; data: { backendId: string | null; rev: number; snapshot: Record<string, unknown> } }>(
      h.baseUrl,
      '/api/v1/snapshot.read',
      { body: { cwd: h.wsA, view: 'board' } },
    )
    assert.equal(snapRead.status, 200)
    assert.equal(snapRead.data.ok, true)
    assert.equal(snapRead.data.data.backendId, 'markdown')

    const snapRefresh = await httpJson<{ ok: boolean; data: { accepted: boolean; rev: number } }>(
      h.baseUrl,
      '/api/v1/snapshot.refresh',
      { body: { cwd: h.wsA, reason: 'manual', force: true } },
    )
    assert.equal(snapRefresh.status, 200)
    assert.equal(snapRefresh.data.data.accepted, true)

    const snapChanges = await httpJson<{ ok: boolean; data: { rev: number; changed: boolean } }>(
      h.baseUrl,
      '/api/v1/snapshot.changes',
      { body: { cwd: h.wsA, sinceRev: 0 } },
    )
    assert.equal(snapChanges.status, 200)
    assert.equal(snapChanges.data.ok, true)

    const notifList = await httpJson<{ ok: boolean; data: { items: unknown[]; unreadCount: number } }>(
      h.baseUrl,
      '/api/v1/notifications.list',
      { body: { cwd: h.wsA } },
    )
    assert.equal(notifList.status, 200)
    assert.equal(notifList.data.ok, true)

    const notifAck = await httpJson<{ ok: boolean; data: { acknowledged: number } }>(
      h.baseUrl,
      '/api/v1/notifications.ack',
      { body: { cwd: h.wsA, all: true } },
    )
    assert.equal(notifAck.status, 200)
    assert.equal(notifAck.data.ok, true)

    // 4. 域 4：工单创建、详情、修改/关票/重开、评论、地图投影、交接与工作路线
    const invalidCreate = await httpJson<{ ok: boolean; error: { code: string } }>(
      h.baseUrl,
      '/api/v1/tickets.create',
      { body: { cwd: h.wsA, kind: 'bug', title: '' } },
    )
    assert.equal(invalidCreate.status, 400)
    assert.equal(invalidCreate.data.error.code, 'invalid_input')

    const mapCreate = await httpJson<{ ok: boolean; data: { key: string; ticket: Record<string, unknown> } }>(
      h.baseUrl,
      '/api/v1/tickets.create',
      { body: { cwd: h.wsA, kind: 'map', title: 'Phase1 Verification Map', body: '## 目的\n测试地图\n' } },
    )
    assert.equal(mapCreate.status, 200)
    assert.equal(mapCreate.data.ok, true)
    assert.ok(mapCreate.data.data.key)
    const mapKey = mapCreate.data.data.key

    const childCreate = await httpJson<{ ok: boolean; data: { key: string; ticket: Record<string, unknown> } }>(
      h.baseUrl,
      '/api/v1/tickets.create',
      {
        body: {
          cwd: h.wsA,
          kind: 'map-ticket',
          parentKey: mapKey,
          label: 'wayfinder:task',
          title: 'HTTP Route Ticket',
          body: 'Initial ticket body',
        },
      },
    )
    assert.equal(childCreate.status, 200)
    assert.equal(childCreate.data.ok, true)
    const childKey = childCreate.data.data.key

    const detailRes = await httpJson<{ ok: boolean; data: { ticket: Record<string, unknown> } }>(
      h.baseUrl,
      '/api/v1/tickets.detail',
      { body: { cwd: h.wsA, key: childKey } },
    )
    assert.equal(detailRes.status, 200)
    assert.equal(detailRes.data.ok, true)

    const patchClose = await httpJson<{ ok: boolean; data: { key: string; ticket: Record<string, unknown> } }>(
      h.baseUrl,
      '/api/v1/tickets.patch',
      {
        body: {
          cwd: h.wsA,
          key: childKey,
          patch: { title: 'HTTP Route Ticket Updated', close: true, closeReason: 'Verified via API' },
        },
      },
    )
    assert.equal(patchClose.status, 200)
    assert.equal(patchClose.data.data.ticket.state, 'closed')

    const patchReopen = await httpJson<{ ok: boolean; data: { ticket: Record<string, unknown> } }>(
      h.baseUrl,
      '/api/v1/tickets.patch',
      { body: { cwd: h.wsA, key: childKey, patch: { status: 'open' } } },
    )
    assert.equal(patchReopen.status, 200)
    assert.equal(patchReopen.data.data.ticket.state, 'open')

    const commentAdd = await httpJson<{ ok: boolean; data: { comments: Array<Record<string, unknown>> } }>(
      h.baseUrl,
      '/api/v1/tickets.comments',
      { body: { cwd: h.wsA, key: childKey, action: 'add', body: 'Comment from HTTP API' } },
    )
    assert.equal(commentAdd.status, 200)
    assert.ok(
      commentAdd.data.data.comments.some((c) => String(c.body || '').includes('Comment from HTTP API')),
    )

    const mapDetailRes = await httpJson<{ ok: boolean; data: { map: Record<string, unknown>; children: Array<Record<string, unknown>> } }>(
      h.baseUrl,
      '/api/v1/tickets.mapDetail',
      { body: { cwd: h.wsA, key: mapKey } },
    )
    assert.equal(mapDetailRes.status, 200)
    assert.equal(mapDetailRes.data.ok, true)

    const handoverWrite = await httpJson<{ ok: boolean; data: { handover: { content: string } | null } }>(
      h.baseUrl,
      '/api/v1/tickets.handover',
      { body: { cwd: h.wsA, key: childKey, action: 'write', note: 'Handoff Note Alpha' } },
    )
    assert.equal(handoverWrite.status, 200)
    assert.equal(handoverWrite.data.data.handover?.content, 'Handoff Note Alpha')

    const handoverRead = await httpJson<{ ok: boolean; data: { handover: { content: string } | null } }>(
      h.baseUrl,
      '/api/v1/tickets.handover',
      { body: { cwd: h.wsA, key: childKey, action: 'read' } },
    )
    assert.equal(handoverRead.status, 200)
    assert.equal(handoverRead.data.data.handover?.content, 'Handoff Note Alpha')

    const workRouteRes = await httpJson<{ ok: boolean; data: { routes: unknown[] } }>(
      h.baseUrl,
      '/api/v1/tickets.workRoute',
      { body: { cwd: h.wsA, includeStale: true } },
    )
    assert.equal(workRouteRes.status, 200)
    assert.ok(Array.isArray(workRouteRes.data.data.routes))

    // 5. 域 5：环境检查链与双语技能查询
    const checksList = await httpJson<{ ok: boolean; data: { items: unknown[]; total: number; backendId: string | null } }>(
      h.baseUrl,
      '/api/v1/checks.list',
      { body: { cwd: h.wsA, lang: 'zh' } },
    )
    assert.equal(checksList.status, 200)
    assert.equal(checksList.data.data.backendId, 'markdown')
    assert.ok(checksList.data.data.total > 0)

    const checksRun = await httpJson<{ ok: boolean; data: { items: unknown[]; total: number } }>(
      h.baseUrl,
      '/api/v1/checks.run',
      { body: { cwd: h.wsA, lang: 'zh', force: true } },
    )
    assert.equal(checksRun.status, 200)
    assert.ok(checksRun.data.data.total > 0)

    const skillsList = await httpJson<{ ok: boolean; data: { skills: Array<{ name: string; installed: boolean }> } }>(
      h.baseUrl,
      '/api/v1/skills.list',
      { body: { cwd: h.wsA } },
    )
    assert.equal(skillsList.status, 200)
    assert.ok(skillsList.data.data.skills.some((s) => s.name === 'wayfinder' && s.installed))

    const skillDoc = await httpJson<{ ok: boolean; data: { skillName: string; en?: string; zh?: string } }>(
      h.baseUrl,
      '/api/v1/skills.readDoc',
      { body: { skillName: 'wayfinder', cwd: h.wsA, lang: 'both' } },
    )
    assert.equal(skillDoc.status, 200)
    assert.equal(skillDoc.data.data.skillName, 'wayfinder')
    assert.match(skillDoc.data.data.en || '', /English documentation body/)
    assert.match(skillDoc.data.data.zh || '', /中文对照文档/)

    // 6. 域 6：本机设置、共享偏好 ui-prefs.json 与诊断日志
    const settingsGet1 = await httpJson<{ ok: boolean; data: { settings: Record<string, unknown> } }>(
      h.baseUrl,
      '/api/v1/settings.get',
      { body: {} },
    )
    assert.equal(settingsGet1.status, 200)

    const settingsSet = await httpJson<{ ok: boolean; data: { settings: { debug?: { enabled?: boolean } } } }>(
      h.baseUrl,
      '/api/v1/settings.set',
      { body: { patch: { debug: { enabled: true } } } },
    )
    assert.equal(settingsSet.status, 200)
    assert.equal(settingsSet.data.data.settings.debug?.enabled, true)

    const prefsSet = await httpJson<{ ok: boolean; data: { prefs: Record<string, string> } }>(
      h.baseUrl,
      '/api/v1/prefs.set',
      { body: { key: 'theme', value: 'compact' } },
    )
    assert.equal(prefsSet.status, 200)
    assert.equal(prefsSet.data.data.prefs.theme, 'compact')

    const prefsGet = await httpJson<{ ok: boolean; data: { prefs: Record<string, string> } }>(
      h.baseUrl,
      '/api/v1/prefs.get',
      { body: {} },
    )
    assert.equal(prefsGet.status, 200)
    assert.equal(prefsGet.data.data.prefs.theme, 'compact')

    const prefsRemove = await httpJson<{ ok: boolean; data: { prefs: Record<string, string> } }>(
      h.baseUrl,
      '/api/v1/prefs.remove',
      { body: { key: 'theme' } },
    )
    assert.equal(prefsRemove.status, 200)
    assert.equal(prefsRemove.data.data.prefs.theme, undefined)

    const logsStatus = await httpJson<{ ok: boolean; data: { enabled: boolean; logDir: string } }>(
      h.baseUrl,
      '/api/v1/logs.status',
      { body: {} },
    )
    assert.equal(logsStatus.status, 200)
    assert.ok(logsStatus.data.data.logDir.endsWith('logs'))

    const logsExport = await httpJson<{ ok: boolean; data: { exportPath: string; sizeBytes: number } }>(
      h.baseUrl,
      '/api/v1/logs.export',
      { body: { cwd: h.wsA } },
    )
    assert.equal(logsExport.status, 200)
    assert.ok(logsExport.data.data.sizeBytes > 0)
    assert.equal(fsSync.existsSync(logsExport.data.data.exportPath), true)

    const logsOpenDir = await httpJson<{ ok: boolean; data: { opened: boolean; dirPath: string } }>(
      h.baseUrl,
      '/api/v1/logs.openDir',
      { body: {} },
    )
    assert.equal(logsOpenDir.status, 200)
    assert.equal(logsOpenDir.data.data.opened, true)
    assert.equal(h.openedLogDirs.length, 1)

    // 7. 域 7：Shell 打开路径、目录选择器与外链安全协议拦截
    const openInside = await httpJson<{ ok: boolean; data: { opened: boolean } }>(
      h.baseUrl,
      '/api/v1/shell.openPath',
      { body: { cwd: h.wsA, targetPath: '.scratch/README.md' } },
    )
    assert.equal(openInside.status, 200)
    assert.equal(openInside.data.data.opened, true)
    assert.equal(h.openedPaths.length, 1)

    const openTraversal = await httpJson<{ ok: boolean; error: { code: string } }>(
      h.baseUrl,
      '/api/v1/shell.openPath',
      { body: { cwd: h.wsA, targetPath: '../outside.txt' } },
    )
    assert.equal(openTraversal.status, 400)
    assert.equal(openTraversal.data.error.code, 'invalid_input')

    const pickDir = await httpJson<{ ok: boolean; data: { cancelled: boolean; selectedPath: string | null } }>(
      h.baseUrl,
      '/api/v1/shell.pickDirectory',
      { body: { initialDir: h.wsA } },
    )
    assert.equal(pickDir.status, 200)
    assert.equal(pickDir.data.data.cancelled, false)
    assert.equal(pickDir.data.data.selectedPath, h.wsA)

    const badUrl = await httpJson<{ ok: boolean; error: { code: string } }>(
      h.baseUrl,
      '/api/v1/shell.openExternal',
      { body: { url: 'javascript:alert(1)' } },
    )
    assert.equal(badUrl.status, 400)
    assert.equal(badUrl.data.error.code, 'invalid_input')

    const goodUrl = await httpJson<{ ok: boolean; data: { opened: boolean } }>(
      h.baseUrl,
      '/api/v1/shell.openExternal',
      { body: { url: 'https://example.com/docs' } },
    )
    assert.equal(goodUrl.status, 200)
    assert.equal(goodUrl.data.data.opened, true)
    assert.deepEqual(h.openedExternals, ['https://example.com/docs'])
  })

  it('模拟 node:sqlite 不可用时，/api/v1/health 与快照查询明确返回 runtime-sqlite-unavailable 诊断码', async () => {
    const h = await startHarness({
      probeSqlite: () => {
        throw new Error('Cannot find built-in module node:sqlite')
      },
    })
    harnesses.push(h)

    const health = await httpJson<{
      ok: boolean
      error: { code: string; message: string; detail: { diagnosticCode: string } }
    }>(h.baseUrl, '/api/v1/health', { method: 'GET', token: null })
    assert.equal(health.status, 503)
    assert.equal(health.data.ok, false)
    assert.equal(health.data.error.code, 'runtime_unavailable')
    assert.equal(health.data.error.detail.diagnosticCode, DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE)

    const snapRead = await httpJson<{
      ok: boolean
      error: { code: string; detail: { diagnosticCode: string } }
    }>(h.baseUrl, '/api/v1/snapshot.read', { body: { cwd: h.wsA } })
    assert.equal(snapRead.status, 503)
    assert.equal(snapRead.data.error.code, 'runtime_unavailable')
    assert.equal(snapRead.data.error.detail.diagnosticCode, DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE)

    const snapChanges = await httpJson<{
      ok: boolean
      error: { code: string; detail: { diagnosticCode: string } }
    }>(h.baseUrl, '/api/v1/snapshot.changes', { body: { cwd: h.wsA, sinceRev: 0 } })
    assert.equal(snapChanges.status, 503)
    assert.equal(snapChanges.data.error.detail.diagnosticCode, DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE)
  })

  it('Markdown 路径穿越在所有工单与技能服务入口均被严格拒绝且工作区外零写入', async () => {
    const h = await startHarness()
    harnesses.push(h)

    await httpJson(h.baseUrl, '/api/v1/workspace.selectBackend', {
      body: { cwd: h.wsA, backendId: 'markdown' },
    })

    const escapeSentinel = path.join(h.rootDir, 'escaped.md')
    assert.equal(fsSync.existsSync(escapeSentinel), false)

    const cases: Array<{ route: string; body: Record<string, unknown> }> = [
      { route: '/api/v1/tickets.create', body: { cwd: h.wsA, kind: 'bug', title: 'X', effort: '../escape' } },
      { route: '/api/v1/tickets.detail', body: { cwd: h.wsA, key: '../../secret' } },
      { route: '/api/v1/tickets.patch', body: { cwd: h.wsA, key: '01', feature: 'a/../../b', patch: { title: 'Y' } } },
      { route: '/api/v1/tickets.handover', body: { cwd: h.wsA, key: '..\\outside', action: 'write', note: 'bad' } },
      { route: '/api/v1/skills.readDoc', body: { skillName: '../escape', cwd: h.wsA } },
    ]

    for (const c of cases) {
      const res = await httpJson<{ ok: boolean; error: { code: string } }>(h.baseUrl, c.route, { body: c.body })
      assert.equal(res.status, 400, `${c.route} 应拒绝路径穿越`)
      assert.equal(res.data.ok, false)
      assert.equal(res.data.error.code, 'invalid_input')
    }

    assert.equal(fsSync.existsSync(escapeSentinel), false)
  })

  it('并发多工作区请求（wsA / wsB）响应互不串台且单核视野活跃根上限严格为 2', async () => {
    const h = await startHarness()
    harnesses.push(h)

    await httpJson(h.baseUrl, '/api/v1/workspace.selectBackend', { body: { cwd: h.wsA, backendId: 'markdown' } })
    await httpJson(h.baseUrl, '/api/v1/workspace.selectBackend', { body: { cwd: h.wsB, backendId: 'markdown' } })
    await httpJson(h.baseUrl, '/api/v1/workspace.selectBackend', { body: { cwd: h.wsC, backendId: 'markdown' } })

    const createdA = await httpJson<{ ok: boolean; data: { key: string } }>(h.baseUrl, '/api/v1/tickets.create', {
      body: { cwd: h.wsA, kind: 'issue', title: 'Alpha Exclusive Ticket' },
    })
    const createdB = await httpJson<{ ok: boolean; data: { key: string } }>(h.baseUrl, '/api/v1/tickets.create', {
      body: { cwd: h.wsB, kind: 'issue', title: 'Beta Exclusive Ticket' },
    })
    assert.equal(createdA.data.ok, true)
    assert.equal(createdB.data.ok, true)

    const batch = await Promise.all([
      httpJson<{ ok: boolean; data: { ticket: { title: string } } }>(h.baseUrl, '/api/v1/tickets.detail', {
        body: { cwd: h.wsA, key: createdA.data.data.key },
      }),
      httpJson<{ ok: boolean; data: { ticket: { title: string } } }>(h.baseUrl, '/api/v1/tickets.detail', {
        body: { cwd: h.wsB, key: createdB.data.data.key },
      }),
      httpJson<{ ok: boolean; data: { cwd: string } }>(h.baseUrl, '/api/v1/snapshot.read', { body: { cwd: h.wsA } }),
      httpJson<{ ok: boolean; data: { cwd: string } }>(h.baseUrl, '/api/v1/snapshot.read', { body: { cwd: h.wsB } }),
      httpJson<{ ok: boolean; data: { cwd: string } }>(h.baseUrl, '/api/v1/workspace.detect', { body: { cwd: h.wsA } }),
      httpJson<{ ok: boolean; data: { cwd: string } }>(h.baseUrl, '/api/v1/workspace.detect', { body: { cwd: h.wsB } }),
    ])

    assert.equal(batch[0].data.data.ticket.title, 'Alpha Exclusive Ticket')
    assert.equal(batch[1].data.data.ticket.title, 'Beta Exclusive Ticket')
    assert.equal(batch[2].data.data.cwd.toLowerCase(), h.wsA.toLowerCase())
    assert.equal(batch[3].data.data.cwd.toLowerCase(), h.wsB.toLowerCase())
    assert.equal(batch[4].data.data.cwd.toLowerCase(), h.wsA.toLowerCase())
    assert.equal(batch[5].data.data.cwd.toLowerCase(), h.wsB.toLowerCase())

    // 连续上报 3 个不同窗口关注的工作区：活跃根集合硬上限必为 2
    await httpJson(h.baseUrl, '/api/v1/workspace.attention', { body: { windowId: 'w1', cwd: h.wsA, visible: true } })
    await httpJson(h.baseUrl, '/api/v1/workspace.attention', { body: { windowId: 'w2', cwd: h.wsB, visible: true } })
    const att3 = await httpJson<{ ok: boolean; data: { activeRoots: string[]; maxActiveRoots: number } }>(
      h.baseUrl,
      '/api/v1/workspace.attention',
      { body: { windowId: 'w3', cwd: h.wsC, visible: true } },
    )
    assert.equal(att3.status, 200)
    assert.equal(att3.data.data.maxActiveRoots, 2)
    assert.ok(att3.data.data.activeRoots.length <= 2)
    assert.equal(h.assembly.attention.getActiveRoots().length <= 2, true)
  })

  it('临时兼容桥（/api/rpc、/api/storage、/api/workspaces）与 /api/v1/prefs.* 共享同一份 ui-prefs.json', async () => {
    const h = await startHarness()
    harnesses.push(h)

    await httpJson(h.baseUrl, '/api/v1/workspace.selectBackend', { body: { cwd: h.wsA, backendId: 'markdown' } })

    const legacyHealth = await httpJson<{ ok: boolean; dataDir: string; runtime: { sqliteAvailable: boolean } }>(
      h.baseUrl,
      '/api/health',
      { method: 'GET', token: null },
    )
    assert.equal(legacyHealth.status, 200)
    assert.equal(legacyHealth.data.ok, true)
    assert.equal(legacyHealth.data.dataDir, h.dataDir)
    assert.equal(legacyHealth.data.runtime.sqliteAvailable, true)

    const wsRes = await httpJson<{ ok: boolean; activeCwd: string; workspaces: Array<{ cwd: string }> }>(
      h.baseUrl,
      '/api/workspaces',
      {
        body: {
          op: 'resolve',
          workspaceUris: [pathToFileURL(h.wsA).href, pathToFileURL(h.wsB).href],
        },
      },
    )
    assert.equal(wsRes.status, 200)
    assert.equal(wsRes.data.ok, true)
    assert.ok(wsRes.data.workspaces.length >= 2)

    const rpcSnap = await httpJson<{ ok: boolean; value: { ok: boolean } }>(h.baseUrl, '/api/rpc', {
      body: { method: 'wf.snapshot', args: { cwd: h.wsA } },
    })
    assert.equal(rpcSnap.status, 200)
    assert.equal(rpcSnap.data.ok, true)
    assert.equal(rpcSnap.data.value.ok, true)

    const rpcChecks = await httpJson<{ ok: boolean; value: { ok: boolean; backendId: string } }>(
      h.baseUrl,
      '/api/rpc',
      { body: { method: 'wf.checks', args: { cwd: h.wsA } } },
    )
    assert.equal(rpcChecks.status, 200)
    assert.equal(rpcChecks.data.value.ok, true)
    assert.equal(rpcChecks.data.value.backendId, 'markdown')

    const rpcSettingsSet = await httpJson<{ ok: boolean; value: { ok: boolean } }>(h.baseUrl, '/api/rpc', {
      body: { method: 'wf.settingsSet', args: { patch: { ui: { stateFilter: 'open' } } } },
    })
    assert.equal(rpcSettingsSet.data.value.ok, true)

    const rpcSettings = await httpJson<{ ok: boolean; value: { ok: boolean; settings: { ui?: { stateFilter?: string } } } }>(
      h.baseUrl,
      '/api/rpc',
      { body: { method: 'wf.settings', args: {} } },
    )
    assert.equal(rpcSettings.data.value.ok, true)
    assert.equal(rpcSettings.data.value.settings.ui?.stateFilter, 'open')

    const rpcSkillDoc = await httpJson<{ ok: boolean; value: { ok: boolean; md: string; mdZh: string | null } }>(
      h.baseUrl,
      '/api/rpc',
      { body: { method: 'skill.readDoc', args: { name: 'wayfinder' } } },
    )
    assert.equal(rpcSkillDoc.data.value.ok, true)
    assert.match(rpcSkillDoc.data.value.md, /English documentation body/)
    assert.match(rpcSkillDoc.data.value.mdZh || '', /中文对照文档/)

    const rpcDeckExec = await httpJson<{ ok: boolean; value: { status: string } }>(h.baseUrl, '/api/rpc', {
      body: { method: 'wf.deckExec', args: { tool: 'deck_context', args: {}, cwd: h.wsA } },
    })
    assert.equal(rpcDeckExec.status, 200)
    assert.equal(rpcDeckExec.data.ok, true)
    assert.equal(rpcDeckExec.data.value.status, 'ok')

    const rpcGitStatus = await httpJson<{ ok: boolean; value: Record<string, unknown> }>(h.baseUrl, '/api/rpc', {
      body: { method: 'wf.gitStatus', args: { cwd: h.wsA } },
    })
    assert.equal(rpcGitStatus.status, 200)
    assert.equal(rpcGitStatus.data.ok, true)
    assert.equal(typeof rpcGitStatus.data.value, 'object')

    // 验证 /api/storage 与 /api/v1/prefs.* 共享同一份 ${dataDir}/ui-prefs.json
    const legacyWrite = await httpJson<{ ok: boolean }>(h.baseUrl, '/api/storage', {
      body: { op: 'set', key: 'fromLegacy', value: 'yes' },
    })
    assert.equal(legacyWrite.data.ok, true)

    const v1Read = await httpJson<{ ok: boolean; data: { prefs: Record<string, string> } }>(
      h.baseUrl,
      '/api/v1/prefs.get',
      { body: {} },
    )
    assert.equal(v1Read.data.data.prefs.fromLegacy, 'yes')

    await httpJson(h.baseUrl, '/api/v1/prefs.set', {
      body: { key: 'fromV1', value: 'shared' },
    })

    const legacyLoad = await httpJson<{ ok: boolean; entries: Record<string, string> }>(
      h.baseUrl,
      '/api/storage',
      { body: { op: 'load' } },
    )
    assert.equal(legacyLoad.data.ok, true)
    assert.equal(legacyLoad.data.entries.fromLegacy, 'yes')
    assert.equal(legacyLoad.data.entries.fromV1, 'shared')

    const rawDiskPrefs = JSON.parse(
      await fsp.readFile(path.join(h.dataDir, 'ui-prefs.json'), 'utf8'),
    ) as Record<string, string>
    assert.equal(rawDiskPrefs.fromLegacy, 'yes')
    assert.equal(rawDiskPrefs.fromV1, 'shared')
  })
})
