// tests/r09-server-services-hardening.test.mts —— R09 Sidecar 服务端健壮性与快照库诊断读数回归测试。
// 覆盖：1) 统一中文人话错误映射与零堆栈/路径/凭据泄露；2) 日志导出大文件截断防 OOM 与凭据脱敏；
// 3) 写后刷新与版本号一致性（含 handleRefresh 缺省 version 回查）；4) ChecksData.snapshotStats 只读透出。

import * as assert from 'node:assert/strict'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createSidecarAssembly, type SidecarAssembly } from '../src/server/assembly.js'
import { startInternalIpcServer } from '../src/server/http/ipc-server.js'
import {
  humanizeErrorMessage,
  redactReplayableSecrets,
} from '../src/server/services/error-sanitize.js'
import { createChecksSkillsService } from '../src/server/services/checks-skills-service.js'
import { MAX_LOG_BATCH_ENTRIES } from '../src/server/services/log-export-guard.js'
import { createHealthService } from '../src/server/services/health-service.js'
import { createSettingsLogsService } from '../src/server/services/settings-logs-service.js'
import { mapHostErrorToApiErr, safeUnexpectedError } from '../src/server/services/shared.js'
import { createShellService } from '../src/server/services/shell-service.js'
import { createSnapshotService } from '../src/server/services/snapshot-service.js'
import { createTicketsService } from '../src/server/services/tickets-service.js'
import { createWorkspaceService } from '../src/server/services/workspace-service.js'
import { createSidecarServices } from '../src/server/services/index.js'
import {
  DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE,
  IPC_ROUTES,
} from '../src/shared/api-contract/index.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FAKE_HEX_TOKEN = 'a'.repeat(64)
const FAKE_GH_TOKEN = 'ghp_1234567890abcdef123456'
const FAKE_CSRF = 'csrf-secret-xyz-98765'

const cleanupFns: Array<() => Promise<void> | void> = []

after(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()
    if (!fn) continue
    await Promise.resolve(fn()).catch(() => {})
  }
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanupFns.push(async () => {
    await fsp.rm(dir, { recursive: true, force: true })
  })
  return dir
}

function makeMockAssembly(wsDir: string, dataDir: string, cacheDir: string, overrides: Record<string, unknown> = {}): SidecarAssembly {
  const base = {
    instanceId: 'r09-test-instance',
    startedAt: Date.now(),
    runtime: {
      nodeVersion: process.versions.node,
      electronVersion: null,
      sqliteAvailable: true,
    },
    ports: {
      env: {
        pluginVersion: '2.0.0-test',
        pluginRoot: REPO_ROOT,
        dataDir,
        cacheDir,
      },
      fs: {},
      process: { spawn: () => ({ done: Promise.resolve({ exitCode: 0 }) }) },
    },
    canonicalKey: async (cwd: string) => cwd,
    attention: {
      maxActive: 2,
      getActiveRoots: () => [wsDir],
      isActive: () => true,
      reportAttention: async () => {},
      forget: async () => {},
    },
    hostAccess: {
      getGateStats: () => ({ ok: true }),
      getPlatform: async () => null,
      openSession: async () => ({ ok: false, reason: 'write-session-failed' }),
    },
    trackerRegistry: {
      modules: () => [],
    },
    platform: {
      openFolder: async () => ({ ok: true }),
      env: { get: () => undefined },
    },
    logger: {
      isEnabled: () => false,
      log: () => {},
      getSwitchState: () => ({ enabled: false }),
    },
    settings: {
      handleGetSettings: async () => ({ ok: true, value: { version: 1 } }),
      handleSetSettings: async ({ patch }: { patch: Record<string, unknown> }) => ({ ok: true, value: patch }),
    },
    checks: {
      handleDetect: async () => ({ ok: true, selection: { backendId: 'markdown', source: 'manual' } }),
      handleChain: async () => ({
        ok: true,
        backendId: 'markdown',
        fullSnapshot: {
          steps: [
            { id: 'env:1', title: '工作区检查', status: 'pass', detail: `header Authorization: Bearer ${FAKE_GH_TOKEN}` },
          ],
        },
      }),
      markChainWrite: () => {},
    },
    skills: {
      getMattSkillProbeNames: async () => [],
      locate: async () => null,
      readDoc: async () => ({ ok: false }),
    },
    snapshotOps: {
      handleSnapshot: async () => ({ ok: true, version: null, selection: { backendId: 'markdown' }, maps: [], issues: [] }),
      handleRefresh: async () => ({ ok: true, version: null }),
      handleSnapshotVersion: async () => ({ version: 7 }),
      handleSnapshotChanges: async () => ({ ok: true, version: 7, full: false, changed: [], missing: [] }),
      handleContainerProjection: async () => ({ ok: false, error: { kind: 'not-found', message: 'ENOENT C:\\secret\\db' } }),
      handleSnapshotStoreStats: async () => ({
        version: 7,
        bytes: 4096,
        rows: 12,
        mode: 'writable',
        storageKind: 'local',
        legacyWriterBlocked: false,
      }),
    },
    ticketOps: {
      handleIssueDetail: async () => ({ ok: false }),
      handleIssueComments: async () => ({ ok: false }),
      handleCommentIssue: async () => ({ ok: true }),
      handleMapTickets: async () => ({ ok: false, error: 'Error: fetch failed C:\\Users\\alice\\repo' }),
      handleHandoffLatest: async () => ({ ok: true, file: null }),
      readWorkRouteTable: async () => ({ ok: true, items: [] }),
    },
    deckTools: {
      exec: async () => ({ status: 'ok', data: { key: '1', ticket: { key: '1', title: '测试票' } } }),
    },
    notifications: {
      handleNotifications: async () => ({ ok: true, events: [] }),
    },
    picker: {
      handleOpenPath: async () => ({ ok: true }),
      handlePickDirectory: async () => ({ ok: false, errorKind: 'no-picker', error: 'Error: ENOENT /usr/bin/zenity' }),
    },
    workspace: {
      handleSelection: async () => ({ ok: true, selection: { backendId: 'markdown' } }),
      handleBind: async () => ({ ok: true, cwd: wsDir, backendId: 'markdown' }),
      handleListLabels: async () => ({ ok: true, backendId: 'markdown', labels: [] }),
      handleSetLabelColors: async () => ({ ok: true, applied: [], failed: [] }),
    },
    ...overrides,
  }
  return base as unknown as SidecarAssembly
}

describe('R09 Sidecar 服务端健壮性与快照库诊断读数', () => {
  it('1. 统一中文人话错误映射杜绝裸内部码、英文堆栈、路径与凭据泄露，并保留稳定 code', async () => {
    const wsDir = await makeTempDir('msd-r09-err-ws-')
    const dataDir = await makeTempDir('msd-r09-err-data-')
    const cacheDir = path.join(dataDir, 'cache')

    const rawLeak = `Error: ENOENT: no such file or directory, open 'C:\\Users\\alice\\secret.txt'\n    at openSync (node:fs:123:45)`
    assert.equal(humanizeErrorMessage(rawLeak, '读取失败'), '未找到所需的文件或目录')

    const redacted = redactReplayableSecrets(
      `Authorization: Bearer ${FAKE_GH_TOKEN} token=${FAKE_HEX_TOKEN} password=my-secret-pass`,
    )
    assert.equal(redacted.includes(FAKE_GH_TOKEN), false)
    assert.equal(redacted.includes(FAKE_HEX_TOKEN), false)
    assert.equal(redacted.includes('my-secret-pass'), false)

    const mappedNoBackend = mapHostErrorToApiErr({ reason: 'no-backend', error: 'no-backend' })
    assert.equal(mappedNoBackend.error.code, 'backend_unselected')
    assert.match(mappedNoBackend.error.message, /尚未选定工单后端/)

    const mappedStack = safeUnexpectedError(
      new Error(`TypeError: Cannot read properties of undefined at D:\\secret\\x.ts:10:2 bearer ${FAKE_GH_TOKEN}`),
      '执行操作失败',
    )
    assert.equal(mappedStack.error.code, 'internal')
    assert.equal(mappedStack.error.message.includes('D:\\secret'), false)
    assert.equal(mappedStack.error.message.includes('TypeError'), false)
    assert.equal(mappedStack.error.message.includes(FAKE_GH_TOKEN), false)

    const badHealthAssembly = makeMockAssembly(wsDir, dataDir, cacheDir, {
      runtime: {
        nodeVersion: process.versions.node,
        electronVersion: null,
        sqliteAvailable: false,
        sqliteError: 'Cannot find built-in module node:sqlite at /Users/alice/app.js',
      },
    })
    const healthRes = await createHealthService(badHealthAssembly).getHealth()
    assert.equal(healthRes.ok, false)
    assert.equal(healthRes.error.code, 'runtime_unavailable')
    assert.equal(healthRes.error.detail?.diagnosticCode, DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE)
    assert.equal(healthRes.error.message.includes('/Users/alice'), false)
    assert.equal(healthRes.error.message.includes('Cannot find built-in module'), false)

    const wsErrAssembly = makeMockAssembly(wsDir, dataDir, cacheDir, {
      trackerRegistry: {
        modules: () => [{
          id: 'github',
          matches: async () => {
            throw new Error(`EACCES: permission denied C:\\Users\\bob\\.ssh token=${FAKE_GH_TOKEN}`)
          },
        }],
      },
    })
    const detectRes = await createWorkspaceService(wsErrAssembly).detect({ cwd: wsDir })
    assert.equal(detectRes.ok, true)
    const reason = detectRes.data.candidates[0]?.reason || ''
    assert.match(reason, /没有足够的权限/)
    assert.equal(reason.includes('bob'), false)
    assert.equal(reason.includes(FAKE_GH_TOKEN), false)

    const shellSvc = createShellService(makeMockAssembly(wsDir, dataDir, cacheDir), {
      env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999', ANTIGRAVITY_CSRF_TOKEN: FAKE_CSRF },
      openPath: async () => ({ ok: false, error: `Error: ENOENT C:\\secret\\file.md` }),
      fetchImpl: async () => new Response(`<html>secret=${FAKE_CSRF} path=D:\\internal\\ls.go</html>`, { status: 500 }),
    })
    const openErr = await shellSvc.openPath({ cwd: wsDir, targetPath: 'README.md' })
    assert.equal(openErr.ok, false)
    assert.equal(openErr.error.message.includes('C:\\secret'), false)
    assert.match(openErr.error.message, /未找到所需的文件或目录/)

    const pickErr = await shellSvc.pickDirectory({})
    assert.equal(pickErr.ok, false)
    assert.equal(pickErr.error.code, 'backend_unsupported')
    assert.equal(pickErr.error.message.includes('/usr/bin/zenity'), false)

    await fsp.writeFile(
      path.join(dataDir, 'host-workspace.json'),
      JSON.stringify({ byWorkspace: { [wsDir]: { cwd: wsDir, projectId: 'proj-1', updatedAt: Date.now() } } }),
      'utf8',
    )
    const convErr = await shellSvc.startConversation({ cwd: wsDir, message: 'hello' })
    assert.equal(convErr.ok, false)
    assert.equal(convErr.error.code, 'internal')
    assert.equal(convErr.error.message.includes(FAKE_CSRF), false)
    assert.equal(convErr.error.message.includes('ls.go'), false)
    assert.match(convErr.error.message, /HTTP 500/)

    // mapDetail 在投影与实时通道返回含路径的底层异常时，优雅降级且 feedMeta.reason 只返回安全短标识
    const mapRes = await createTicketsService(makeMockAssembly(wsDir, dataDir, cacheDir)).mapDetail({
      cwd: wsDir,
      key: '1',
      mode: 'auto',
    })
    assert.equal(mapRes.ok, true)
    assert.equal(mapRes.data.feedMeta?.source, 'snapshot-fallback')
    assert.equal(mapRes.data.feedMeta?.reason, 'live-fetch-failed')
    assert.equal(String(mapRes.data.feedMeta?.reason ?? '').includes('alice'), false)
    assert.equal(String(mapRes.data.feedMeta?.reason ?? '').includes('fetch failed'), false)

    // 内部 IPC 未捕获异常不泄露令牌、路径与堆栈
    const diagnostics: Array<Record<string, unknown>> = []
    const ipc = await startInternalIpcServer({
      dataDir,
      onDiagnostic: (entry) => diagnostics.push(entry as unknown as Record<string, unknown>),
      handlers: {
        deckExec: async () => {
          throw new Error(`Boom path=C:\\Users\\alice\\db.sqlite token=${FAKE_HEX_TOKEN}\n    at boom (file.ts:1:1)`)
        },
        statusBarRead: async () => ({
          cwd: wsDir,
          workspaceName: 'ws',
          backendId: 'markdown',
          counts: { ready: 0, bugs: 0, diagnostics: 0, checksPassed: 0, checksTotal: 0 },
          prefs: {},
          updatedAt: Date.now(),
        }),
        prefsMutate: async () => ({ prefs: {} }),
      },
    })
    cleanupFns.push(() => ipc.close())
    const ipcResp = await fetch(`http://127.0.0.1:${ipc.port}${IPC_ROUTES.deckExec.path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ipc.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ tool: 'deck_context' }),
    })
    assert.equal(ipcResp.status, 500)
    const ipcJson = (await ipcResp.json()) as { ok: boolean; error: { code: string; message: string } }
    assert.equal(ipcJson.error.code, 'internal')
    assert.equal(ipcJson.error.message.includes('alice'), false)
    assert.equal(ipcJson.error.message.includes(FAKE_HEX_TOKEN), false)
    assert.equal(ipcJson.error.message.includes('Boom'), false)
    assert.equal(JSON.stringify(diagnostics).includes(FAKE_HEX_TOKEN), false)
  })

  it('2. 日志导出大文件触发尾部截断防 OOM，且导出与批量日志均严格脱敏可重放凭据', async () => {
    const wsDir = await makeTempDir('msd-r09-log-ws-')
    const dataDir = await makeTempDir('msd-r09-log-data-')
    const cacheDir = path.join(dataDir, 'cache')
    const logDir = path.join(cacheDir, 'logs')
    await fsp.mkdir(logDir, { recursive: true })

    // 构造超过测试上限（8 KiB）的日志文件，尾部埋入多种敏感凭据原文
    const rawExportPath = path.join(logDir, 'huge-raw.log')
    const headChunk = 'OLD_LOG_LINE_'.repeat(1200) + '\n'
    const tailChunk = `LATEST Authorization: Bearer ${FAKE_GH_TOKEN} token=${FAKE_HEX_TOKEN} password=plain-pwd\n`
    await fsp.writeFile(rawExportPath, headChunk + tailChunk, 'utf8')

    let capturedBatch: { entries: Array<{ event: string; fields: Record<string, unknown> }>; droppedCount?: number } | null = null
    const assembly = makeMockAssembly(wsDir, dataDir, cacheDir, {
      logger: {
        isEnabled: () => true,
        log: () => {},
        handleLogExport: async () => ({ ok: true, path: rawExportPath, bytes: headChunk.length + tailChunk.length }),
        handleLogBatch: async (payload: { entries: Array<{ event: string; fields: Record<string, unknown> }>; droppedCount?: number }) => {
          capturedBatch = payload
          return { ok: true, accepted: payload.entries.length }
        },
      },
    })

    const svc = createSettingsLogsService(assembly, {
      maxExportBytes: 4096,
      maxSingleFileBytes: 4096,
    })

    const expRes = await svc.logsExport({ cwd: wsDir })
    assert.equal(expRes.ok, true)
    assert.ok(expRes.data.sizeBytes < headChunk.length, '超大日志文件必须被截断保护')
    const exportedContent = await fsp.readFile(expRes.data.exportPath, 'utf8')
    assert.match(exportedContent, /超出单次导出上限/)
    assert.match(exportedContent, /LATEST/)
    assert.equal(exportedContent.includes(FAKE_GH_TOKEN), false, 'Bearer/ghp 令牌原文不得出现在导出文件中')
    assert.equal(exportedContent.includes(FAKE_HEX_TOKEN), false, '64 位十六进制令牌原文不得出现在导出文件中')
    assert.equal(exportedContent.includes('plain-pwd'), false, 'password 原文不得出现在导出文件中')

    // 批量日志超量截断与内嵌凭据脱敏
    const hugeEntries = Array.from({ length: MAX_LOG_BATCH_ENTRIES + 15 }, (_, idx) => ({
      level: 'info',
      event: `ui.event.${idx}`,
      fields: {
        note: `call failed with Authorization: Bearer ${FAKE_GH_TOKEN}`,
        csrfToken: FAKE_CSRF,
      },
    }))
    const batchRes = await svc.logsBatch({ entries: hugeEntries })
    assert.equal(batchRes.ok, true)
    assert.ok(capturedBatch !== null)
    const got = capturedBatch as { entries: Array<{ fields: Record<string, unknown> }>; droppedCount?: number }
    assert.equal(got.entries.length, MAX_LOG_BATCH_ENTRIES)
    assert.equal(got.droppedCount, 15)
    assert.equal(JSON.stringify(got.entries[0].fields).includes(FAKE_GH_TOKEN), false)
    assert.equal(got.entries[0].fields.csrfToken, '[REDACTED]')
  })

  it('3. snapshot.refresh/read 回查真版本号避免伪造 0，tickets 写后强制刷新并透出 meta.rev 且次生失败不掩盖写成功', async () => {
    const wsDir = await makeTempDir('msd-r09-rev-ws-')
    const dataDir = await makeTempDir('msd-r09-rev-data-')
    const cacheDir = path.join(dataDir, 'cache')

    let currentRev = 10
    let refreshCalls = 0
    let markWriteCalls = 0
    let failRefresh = false

    const assembly = makeMockAssembly(wsDir, dataDir, cacheDir, {
      checks: {
        handleDetect: async () => ({ ok: true, selection: { backendId: 'markdown' } }),
        handleChain: async () => ({ ok: true, backendId: 'markdown', fullSnapshot: { steps: [] } }),
        markChainWrite: () => { markWriteCalls += 1 },
      },
      snapshotOps: {
        handleSnapshot: async () => ({ ok: true, version: null, selection: { backendId: 'markdown' }, maps: [], issues: [] }),
        handleRefresh: async () => {
          refreshCalls += 1
          if (failRefresh) throw new Error('secondary refresh boom')
          currentRev += 1
          // 故意模拟 session-refresh-schedule.ts 返回 version: null 的真实行为
          return { ok: true, version: null }
        },
        handleSnapshotVersion: async () => ({ version: currentRev }),
        handleSnapshotChanges: async () => ({ ok: true, version: currentRev, full: false, changed: [], missing: [] }),
        handleContainerProjection: async () => ({ ok: false }),
        handleSnapshotStoreStats: async () => ({ version: currentRev, bytes: 2048, rows: 3, mode: 'writable', storageKind: 'local' }),
      },
      hostAccess: {
        getGateStats: () => ({}),
        getPlatform: async () => null,
        openSession: async () => ({
          ok: true,
          repoRef: {},
          call: async (fn: (s: Record<string, unknown>, c: unknown) => Promise<unknown>) =>
            fn({ reopen: async () => ({ ok: true }) }, {}),
        }),
      },
    })

    const snapSvc = createSnapshotService(assembly)
    const readRes = await snapSvc.read({ cwd: wsDir })
    assert.equal(readRes.ok, true)
    assert.equal(readRes.data.rev, 10, 'handleSnapshot 缺省 version 时应补查真版本号 10 而非返回 0')

    const refreshRes = await snapSvc.refresh({ cwd: wsDir, reason: 'manual' })
    assert.equal(refreshRes.ok, true)
    assert.equal(refreshRes.data.rev, 11, 'handleRefresh 返回 version: null 时应回查最新版本号 11')
    assert.equal(refreshRes.meta?.rev, 11)

    const changesUnchanged = await snapSvc.changes({ cwd: wsDir, sinceRev: 11 })
    assert.equal(changesUnchanged.ok, true)
    assert.equal(changesUnchanged.data.changed, false)
    assert.equal(changesUnchanged.data.rev, 11)

    const ticketsSvc = createTicketsService(assembly)
    const created = await ticketsSvc.create({ cwd: wsDir, kind: 'issue', title: '新工单' })
    assert.equal(created.ok, true)
    assert.equal(created.meta?.rev, 12)

    const patched = await ticketsSvc.patch({ cwd: wsDir, key: '1', patch: { status: 'open' } })
    assert.equal(patched.ok, true)
    assert.equal(patched.meta?.rev, 13)

    // 次生刷新异常不得掩盖已成功提交的评论写操作
    failRefresh = true
    const commented = await ticketsSvc.comments({ cwd: wsDir, key: '1', action: 'add', body: '已复核' })
    assert.equal(commented.ok, true)
    assert.equal(commented.meta?.rev, 13, '刷新异常时仍可回查当前可见版本号 13')
    assert.equal(markWriteCalls, 3)
    assert.equal(refreshCalls, 4)
  })

  it('4. checks.list/run 安全透出快照库诊断读数（snapshotStats）并在不可用时优雅省略，真实工作区端到端对齐', async () => {
    const wsDir = await makeTempDir('msd-r09-checks-ws-')
    const dataDir = await makeTempDir('msd-r09-checks-data-')
    const cacheDir = path.join(dataDir, 'cache')

    // 4a. 单元验证字段透出与凭据脱敏
    const okChecks = await createChecksSkillsService(makeMockAssembly(wsDir, dataDir, cacheDir)).listChecks({ cwd: wsDir, lang: 'zh' })
    assert.equal(okChecks.ok, true)
    assert.deepEqual(okChecks.data.snapshotStats, {
      bytes: 4096,
      issueRows: 12,
      mode: 'writable',
      storageKind: 'local',
    })
    assert.equal(String(okChecks.data.items[0]?.detail ?? '').includes(FAKE_GH_TOKEN), false)

    // 4b. 读数异常或非有限值时不得拖垮检查接口
    const failingStatsAssembly = makeMockAssembly(wsDir, dataDir, cacheDir, {
      snapshotOps: {
        handleSnapshotStoreStats: async () => {
          throw new Error('sqlite stats unavailable')
        },
      },
    })
    const degradedChecks = await createChecksSkillsService(failingStatsAssembly).runChecks({ cwd: wsDir, lang: 'zh' })
    assert.equal(degradedChecks.ok, true)
    assert.equal(degradedChecks.data.snapshotStats, undefined)

    // 4c. 真实 SidecarAssembly + Markdown 工作区端到端核验 bytes > 0 与 issueRows >= 1
    const e2eRoot = await makeTempDir('msd-r09-e2e-')
    const e2eData = path.join(e2eRoot, 'data')
    const e2eHome = path.join(e2eRoot, 'home')
    const e2eWs = path.join(e2eRoot, 'workspace')
    await fsp.mkdir(e2eData, { recursive: true })
    await fsp.mkdir(e2eHome, { recursive: true })
    await fsp.mkdir(path.join(e2eWs, 'docs', 'agents'), { recursive: true })
    await fsp.writeFile(path.join(e2eWs, 'docs', 'agents', 'workspace.yaml'), 'name: r09-e2e\n', 'utf8')
    await fsp.mkdir(path.join(e2eWs, '.scratch'), { recursive: true })
    await fsp.writeFile(path.join(e2eWs, '.scratch', 'README.md'), '# R09 测试工作区\n', 'utf8')

    const assembly = await createSidecarAssembly({
      pluginRoot: REPO_ROOT,
      dataDir: e2eData,
      homeDir: e2eHome,
      pluginVersion: '2.0.0-test',
      stderrWrite: () => {},
    })
    cleanupFns.push(() => assembly.dispose())

    const services = createSidecarServices(assembly)
    const sel = await services.workspace.selectBackend({ cwd: e2eWs, backendId: 'markdown' })
    assert.equal(sel.ok, true)
    const created = await services.tickets.create({ cwd: e2eWs, kind: 'issue', title: '诊断读数验证票' })
    assert.equal(created.ok, true)

    const checksRes = await services.checksSkills.listChecks({ cwd: e2eWs, lang: 'zh' })
    assert.equal(checksRes.ok, true)
    assert.ok(checksRes.data.snapshotStats, '真实工作区 checks.list 应透出 snapshotStats')
    assert.ok((checksRes.data.snapshotStats?.bytes ?? 0) > 0, '库文件字节数应大于 0')
    assert.ok((checksRes.data.snapshotStats?.issueRows ?? 0) >= 1, '票行数应至少包含刚创建的工单')
    assert.equal(checksRes.data.snapshotStats?.mode, 'writable')
    assert.equal(checksRes.data.snapshotStats?.storageKind, 'local')
  })
})
