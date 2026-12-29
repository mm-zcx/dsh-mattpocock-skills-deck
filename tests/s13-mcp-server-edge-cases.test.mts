// tests/s13-mcp-server-edge-cases.test.mts —— 第二期 Wave D S13 薄 MCP 代理、Sidecar 服务端与工具入口边缘健壮性测试。
// 覆盖：畸形/空/非字符串/超长/控制字符/路径穿越入参、原型链污染防护、凭据与堆栈脱敏、快速并发切仓与稳定错误码。

import * as assert from 'node:assert/strict'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'

import { readMdScope } from '../src/deck/tools/md-scope.js'
import {
  isHttpTransportError,
  parseOptionalCwdArg,
  parsePrefsMutateArgs,
  sanitizeDiagnosticText,
  sanitizeStatusNote,
  sendLoopbackJsonRequest,
} from '../src/mcp/ipc-transport.js'
import type { ThinMcpIpcClient } from '../src/mcp/ipc-client.js'
import { parseThinMcpCliArgs } from '../src/mcp/server-helpers.js'
import { createThinMcpServer } from '../src/mcp/server.js'
import { createThinWorkspaceResolver } from '../src/mcp/workspace-resolver.js'
import type { SidecarAssembly } from '../src/server/assembly.js'
import {
  humanizeErrorMessage,
  sanitizeDiagnosticErrorLine,
} from '../src/server/services/error-sanitize.js'
import {
  requireExistingWorkspaceCwd,
  SharedUiPrefsStore,
  validateSafeSegment,
  validateSafeText,
} from '../src/server/services/shared.js'
import { openExternalViaPlatform } from '../src/server/services/shell-helpers.js'
import { createShellService } from '../src/server/services/shell-service.js'
import { createSnapshotService } from '../src/server/services/snapshot-service.js'
import { createTicketsService } from '../src/server/services/tickets-service.js'
import { createWorkspaceService } from '../src/server/services/workspace-service.js'

const FAKE_GH = 'ghp_1234567890abcdef123456'
const FAKE_GL = 'glpat-abcdef1234567890'
const FAKE_HEX = 'f'.repeat(64)
const FAKE_URL_AUTH = 'https://alice:topsecretpass@example.com/repo'

const cleanups: Array<() => Promise<void> | void> = []

after(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn) await Promise.resolve(fn()).catch(() => {})
  }
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanups.push(() => fsp.rm(dir, { recursive: true, force: true }))
  return dir
}

function makeMockAssembly(wsDir: string, dataDir: string, overrides: Record<string, unknown> = {}): SidecarAssembly {
  const spawned: string[][] = []
  const base = {
    instanceId: 's13-inst',
    startedAt: Date.now(),
    runtime: { nodeVersion: process.versions.node, electronVersion: null, sqliteAvailable: true },
    ports: {
      env: { pluginVersion: '2.0.0-s13', pluginRoot: wsDir, dataDir, cacheDir: path.join(dataDir, 'cache') },
      fs: {},
      process: {
        spawn: ({ argv }: { argv: string[] }) => {
          spawned.push(argv)
          return { done: Promise.resolve({ exitCode: 0 }) }
        },
      },
    },
    canonicalKey: async (cwd: string) => cwd,
    attention: {
      maxActive: 2,
      getActiveRoots: () => [],
      isActive: () => false,
      reportAttention: async () => {},
      forget: async () => {},
    },
    hostAccess: {
      getGateStats: () => ({ ok: true }),
      getPlatform: async () => null,
      openSession: async () => ({ ok: false, reason: 'write-session-failed' }),
    },
    trackerRegistry: { modules: () => [] },
    platform: { openFolder: async () => ({ ok: true }), env: { get: () => undefined } },
    logger: { isEnabled: () => false, log: () => {}, getSwitchState: () => ({ enabled: false }) },
    checks: { handleDetect: async () => ({ ok: true, selection: { backendId: 'markdown' } }), handleChain: async () => ({ ok: true, fullSnapshot: { steps: [] } }), markChainWrite: () => {} },
    snapshotOps: {
      handleSnapshot: async () => ({ ok: true, version: 3, selection: { backendId: 'markdown' }, maps: [], issues: [] }),
      handleRefresh: async () => ({ ok: true, version: 4 }),
      handleSnapshotVersion: async () => ({ version: 4 }),
      handleSnapshotChanges: async () => ({ ok: true, version: 4, full: false, changed: [], missing: [] }),
      handleContainerProjection: async () => ({ ok: false }),
    },
    ticketOps: {
      handleIssueDetail: async () => ({ ok: false }),
      handleIssueComments: async () => ({ ok: true, nodes: [] }),
      handleCommentIssue: async () => ({ ok: true }),
      handleMapTickets: async () => ({ ok: false }),
      handleHandoffLatest: async () => ({ ok: true, file: { name: '../../secret.txt', mtime: 123 } }),
      readWorkRouteTable: async () => ({ ok: true, items: [] }),
    },
    deckTools: {
      exec: async () => ({ status: 'ok', data: { key: '1', ticket: { key: '1', title: 'ok' } } }),
    },
    notifications: { handleNotifications: async () => ({ ok: true, events: [] }) },
    picker: { handleOpenPath: async () => ({ ok: true }), handlePickDirectory: async () => ({ ok: true, path: wsDir }) },
    workspace: {
      handleSelection: async () => ({ ok: true, selection: { backendId: 'markdown' } }),
      handleBind: async ({ cwd, backendId }: { cwd: string; backendId: string | null }) => ({ ok: true, cwd, backendId }),
      handleListLabels: async () => ({ ok: true, backendId: 'markdown', labels: [] }),
      handleSetLabelColors: async () => ({ ok: true, applied: [], failed: [] }),
    },
    __spawned: spawned,
    ...overrides,
  }
  return base as unknown as SidecarAssembly
}

describe('S13 薄 MCP 代理边缘健壮性与脱敏契约', () => {
  it('1.1 sanitizeDiagnosticText 完整脱敏凭据前缀、URL 基础认证、64 位十六进制令牌、内联堆栈与控制字符', () => {
    const dirty = `err\x00\x07\x1f Bearer ${FAKE_GH} Basic dXNlcjpwYXNz ${FAKE_GL} ${FAKE_URL_AUTH} client_secret=shh123 x-api-key=k999 ${FAKE_HEX} at fn (C:/secret/a.ts:12:3)\n    at outer (b.ts:4:5)`
    const clean = sanitizeDiagnosticText(dirty, 300)
    for (const secret of [FAKE_GH, 'dXNlcjpwYXNz', FAKE_GL, 'topsecretpass', 'shh123', 'k999', FAKE_HEX, 'at fn (', 'at outer (']) {
      assert.equal(clean.includes(secret), false, `脱敏结果不应包含敏感片段：${secret}`)
    }
    assert.equal(/[\x00-\x1f\x7f]/.test(clean), false, '脱敏结果不应包含控制字符')
    assert.equal(clean.includes('Bearer ***'), true)
    assert.equal(clean.includes('Basic ***'), true)
    assert.equal(sanitizeStatusNote(`提示\x00 ${FAKE_GH} ${'字'.repeat(250)}`).length <= 201, true)
  })

  it('1.2 cwd/prefs/CLI 参数校验拦截畸形、控制字符、路径穿越、超长与原型链污染键', async () => {
    assert.deepEqual(parseOptionalCwdArg(undefined), { ok: true })
    assert.deepEqual(parseOptionalCwdArg(null), { ok: true })
    assert.deepEqual(parseOptionalCwdArg('   '), { ok: true })
    assert.equal(parseOptionalCwdArg(123).ok, false)
    assert.equal(parseOptionalCwdArg('C:\\a\\..\\b').ok, false)
    assert.equal(parseOptionalCwdArg('C:\\a\x00b').ok, false)
    assert.equal(parseOptionalCwdArg('C:\\a\nb').ok, false)
    assert.equal(parseOptionalCwdArg('a'.repeat(4097)).ok, false)

    for (const badKey of ['__proto__', 'constructor', 'prototype', '   ', 'a\x00b', 'k\n1', 'x'.repeat(129)]) {
      assert.equal(parsePrefsMutateArgs({ action: 'set', key: badKey, value: 'v' }).ok, false)
      assert.equal(parsePrefsMutateArgs({ action: 'remove', key: badKey }).ok, false)
    }
    assert.equal(parsePrefsMutateArgs({ action: 'set', key: 'ok', value: { nested: 1 } }).ok, false)
    assert.equal(parsePrefsMutateArgs({ action: 'set', key: 'ok', value: 'v'.repeat(16 * 1024 + 1) }).ok, false)
    assert.equal(parsePrefsMutateArgs({ action: 'set', key: 'ok', value: 'a\x00b' }).ok, false)
    assert.deepEqual(parsePrefsMutateArgs({ action: 'set', key: ' theme ', value: 'dark' }), {
      ok: true,
      req: { action: 'set', key: 'theme', value: 'dark' },
    })

    const cliCfg = parseThinMcpCliArgs(['--data-dir', 'bad\x00dir', '--plugin-root=bad\nroot'], {}, os.tmpdir())
    assert.equal(/[\x00-\x1f\x7f]/.test(cliCfg.dataDir), false)
    assert.equal(/[\x00-\x1f\x7f]/.test(cliCfg.pluginRoot), false)

    // resolveCwd 收到显式含控制字符 cwd 时不得静默串仓回落到 host-workspace.json
    const root = await makeTempDir('msd-s13-res-')
    const repo = path.join(root, 'repo')
    await fsp.mkdir(repo, { recursive: true })
    await fsp.writeFile(path.join(root, 'host-workspace.json'), JSON.stringify({ cwd: repo }), 'utf8')
    const resolver = createThinWorkspaceResolver({ dataDir: root, env: {} })
    assert.equal(await resolver.resolveCwd('C:\\evil\x00path'), '')
    assert.equal(await resolver.resolveCwd('C:\\evil\npath'), '')
    assert.equal(await resolver.resolveCwd(), repo)
  })

  it('1.3 MCP Server 拦截非法 cwd/prefs/数组参数并对上游错误二次脱敏，循环引用 body 不抛裸 TypeError', async () => {
    const dataDir = await makeTempDir('msd-s13-mcp-')
    let ipcCalls = 0
    const mockIpc = {
      async execDeckTool() {
        ipcCalls += 1
        return {
          ok: false,
          error: { code: 'internal', message: `fail ${FAKE_GH} ${FAKE_HEX}\n    at boom (x.ts:1:1)` },
        }
      },
      async readStatusBar() {
        ipcCalls += 1
        return {
          ok: false,
          error: { code: 'internal', message: `status fail ${FAKE_GL}` },
        }
      },
      async mutatePrefs() {
        ipcCalls += 1
        return { ok: true, data: { prefs: {} } }
      },
    } as unknown as ThinMcpIpcClient

    const thin = createThinMcpServer({ dataDir, env: {}, ipcClient: mockIpc, stderrWrite: () => {} })
    cleanups.push(() => thin.close())
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const callTool = (thin.server as any)._requestHandlers.get(CallToolRequestSchema.shape.method.value)

    const badCwdRes = await callTool({ method: 'tools/call', params: { name: 'deck_issue_list', arguments: { cwd: `${dataDir}${path.sep}..${path.sep}escape` } } })
    assert.equal(badCwdRes.isError, true)
    assert.equal(badCwdRes.structuredContent.error, 'invalid_input')

    const badPrefRes = await callTool({ method: 'tools/call', params: { name: 'deck_status_prefs', arguments: { action: 'set', key: '__proto__', value: '1' } } })
    assert.equal(badPrefRes.isError, true)

    await assert.rejects(async () => callTool({ method: 'tools/call', params: { name: 'deck_status_prefs', arguments: ['bad'] } }))
    assert.equal(ipcCalls, 0, '前置校验拦截时不得发出 IPC 请求')

    const leakRes = await callTool({ method: 'tools/call', params: { name: 'deck_issue_list', arguments: { cwd: dataDir } } })
    assert.equal(leakRes.isError, true)
    const leakText = String(leakRes.content?.[0]?.text ?? '')
    assert.equal(leakText.includes(FAKE_GH), false)
    assert.equal(leakText.includes(FAKE_HEX), false)
    assert.equal(leakText.includes('at boom'), false)

    const statusLeakRes = await callTool({ method: 'tools/call', params: { name: 'deck_status_bar', arguments: { cwd: dataDir } } })
    assert.equal(statusLeakRes.isError, true)
    assert.equal(String(statusLeakRes.content?.[0]?.text ?? '').includes(FAKE_GL), false)

    const circular: Record<string, unknown> = {}
    circular.self = circular
    await assert.rejects(
      () => sendLoopbackJsonRequest({
        discovery: {
          schemaVersion: 1,
          host: '127.0.0.1',
          port: 1,
          pid: process.pid,
          instanceId: 's13',
          token: FAKE_HEX,
          pluginVersion: '2.0.0',
          startedAt: Date.now(),
        },
        method: 'POST',
        routePath: '/ipc/v1/deck.exec',
        body: circular,
        timeoutMs: 500,
      }),
      (err: unknown) => {
        assert.equal(isHttpTransportError(err), true)
        if (isHttpTransportError(err)) {
          assert.equal(err.connected, false)
          assert.match(err.message, /无法序列化/)
        }
        return true
      },
    )
  })
})

describe('S13 Sidecar 服务端边缘校验、原型污染防护与并发切仓稳定性', () => {
  it('2.1 shared / error-sanitize / SharedUiPrefsStore 严格拦截控制字符、保留字符、超长与原型链污染', async () => {
    const dataDir = await makeTempDir('msd-s13-shared-')
    const wsDir = path.join(dataDir, 'ws')
    await fsp.mkdir(wsDir, { recursive: true })

    assert.equal(validateSafeSegment('ok-key_1', 'key').ok, true)
    for (const bad of ['', '   ', 'a/b', 'a\\b', '..', 'a..b', 'a:b', 'a*b', 'a?b', 'a\nb', 'a\x00b', 'a.', 'a'.repeat(201)]) {
      assert.equal(validateSafeSegment(bad, 'key').ok, false, `非法段应当被拒：${JSON.stringify(bad)}`)
    }
    assert.equal(validateSafeText('多行\n文本\tok', 'body', { maxLen: 100, allowMultilineWhitespace: true }).ok, true)
    assert.equal(validateSafeText('标题\n换行', 'title', { maxLen: 100 }).ok, false)
    assert.equal(validateSafeText('正文\x00空字节', 'body', { maxLen: 100, allowMultilineWhitespace: true }).ok, false)

    const assembly = makeMockAssembly(wsDir, dataDir)
    assert.equal((await requireExistingWorkspaceCwd('C:\\a\nb', assembly)).ok, false)
    assert.equal((await requireExistingWorkspaceCwd('a'.repeat(4097), assembly)).ok, false)

    const cleanHuman = humanizeErrorMessage(`client_secret=abc x-api-key=def\x07 中文说明`, '失败')
    assert.equal(cleanHuman.includes('abc'), false)
    assert.equal(cleanHuman.includes('def'), false)
    assert.equal(/[\x00-\x1f\x7f]/.test(cleanHuman), false)
    const diag = sanitizeDiagnosticErrorLine(`err\x00 ${FAKE_URL_AUTH} client_secret=xyz`)
    assert.equal(diag.includes('topsecretpass'), false)
    assert.equal(diag.includes('xyz'), false)
    assert.equal(/[\x00-\x1f\x7f]/.test(diag), false)

    // SharedUiPrefsStore 拒绝原型链污染键并在读取时过滤脏键
    await fsp.writeFile(
      path.join(dataDir, 'ui-prefs.json'),
      '{"__proto__":"polluted","constructor":"bad","ok":"1","bad\\u0000k":"2"}',
      'utf8',
    )
    const store = new SharedUiPrefsStore(dataDir)
    const loaded = await store.getAll()
    assert.equal(loaded.ok, '1')
    assert.equal(Object.hasOwn(loaded, 'constructor'), false)
    assert.equal(({} as Record<string, unknown>).polluted, undefined)
    await assert.rejects(() => store.set('__proto__', 'x'))
    await assert.rejects(() => store.remove('prototype'))
    await assert.rejects(() => store.set('k\x00bad', 'x'))
    await assert.rejects(() => store.set('valid', 'v\x00bad'))
  })

  it('2.2 tickets / handover / shell / md-scope 拦截畸形与穿越入参，且 Windows 外链不经 cmd /c start', async () => {
    const dataDir = await makeTempDir('msd-s13-svc-')
    const wsDir = path.join(dataDir, 'ws')
    await fsp.mkdir(wsDir, { recursive: true })
    const assembly = makeMockAssembly(wsDir, dataDir)
    const tickets = createTicketsService(assembly)

    assert.equal((await tickets.create({ cwd: wsDir, kind: 'issue', title: '坏\n标题' })).ok, false)
    assert.equal((await tickets.create({ cwd: wsDir, kind: 'issue', title: '字'.repeat(501) })).ok, false)
    assert.equal((await tickets.create({ cwd: wsDir, kind: 'issue', title: 'ok', labels: ['good', 'bad\nlabel'] })).ok, false)
    assert.equal((await tickets.patch({ cwd: wsDir, key: '1', patch: { addLabels: ['ok', 123 as unknown as string] } })).ok, false)
    assert.equal((await tickets.patch({ cwd: wsDir, key: '1', patch: { body: 'x\x00y' } })).ok, false)
    assert.equal((await tickets.comments({ cwd: wsDir, key: '1', action: 'add', body: 'ok\n多行评论' })).ok, true)
    assert.equal((await tickets.comments({ cwd: wsDir, key: '1', action: 'add', body: 'bad\x00comment' })).ok, false)
    assert.equal((await tickets.handover({ cwd: wsDir, key: '1', action: 'write', note: 'bad\x00note' })).ok, false)

    // 后端返回非法穿越交接文件名时不得回显原始穿越路径
    const handoverRead = await tickets.handover({ cwd: wsDir, key: '1', action: 'read' })
    assert.equal(handoverRead.ok, true)
    if (handoverRead.ok) {
      assert.equal(handoverRead.data.handover, null)
    }

    const shell = createShellService(assembly, {
      env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:1', ANTIGRAVITY_CSRF_TOKEN: 'csrf' },
      openExternal: async () => ({ opened: true }),
    })
    assert.equal((await shell.openPath({ cwd: wsDir, targetPath: 'a\nb.txt' })).ok, false)
    assert.equal((await shell.openExternal({ url: 'javascript:alert(1)' })).ok, false)
    assert.equal((await shell.openExternal({ url: 'https://example.com/\x00a' })).ok, false)
    assert.equal((await shell.openExternal({ url: `https://example.com/?q=${'a'.repeat(4100)}` })).ok, false)
    assert.equal((await shell.pickDirectory({ title: 'bad\ntitle' })).ok, false)
    assert.equal((await shell.startConversation({ cwd: wsDir, message: 'hi\x00bad' })).ok, false)

    // 外链平台调用在 win32 上必须经 rundll32.exe，避免 cmd /c start 解释 & | ^ % 等元字符
    const opened = await openExternalViaPlatform(assembly, 'https://example.com/?a=1&b=2')
    assert.equal(opened, true)
    const lastArgv = ((assembly as unknown as { __spawned: string[][] }).__spawned.at(-1)) ?? []
    if (process.platform === 'win32') {
      assert.equal(lastArgv[0], 'rundll32.exe')
      assert.equal(lastArgv[1], 'url.dll,FileProtocolHandler')
      assert.equal(lastArgv[2], 'https://example.com/?a=1&b=2')
    }

    // md-scope 拒绝非字符串、DEL 控制字符与超长目录名
    assert.equal(readMdScope({ effort: 123 }).ok, false)
    assert.equal(readMdScope({ feature: ['../x'] }).ok, false)
    assert.equal(readMdScope({ effort: 'bad\x7fdir' }).ok, false)
    assert.equal(readMdScope({ effort: 'a'.repeat(121) }).ok, false)
    assert.equal(readMdScope({ effort: 'valid-scope' }).ok, true)
  })

  it('2.3 workspace 与 snapshot 并发切仓隔离稳定，且错误码与通知已读缓存有界', async () => {
    const dataDir = await makeTempDir('msd-s13-conc-')
    const wsA = path.join(dataDir, 'ws-a')
    const wsB = path.join(dataDir, 'ws-b')
    await fsp.mkdir(wsA, { recursive: true })
    await fsp.mkdir(wsB, { recursive: true })

    const assembly = makeMockAssembly(wsA, dataDir)
    const wsSvc = createWorkspaceService(assembly)
    const snapSvc = createSnapshotService(assembly)

    // 快速并发切仓列表查询，各自 resolvedCwd 严格等于自身入参，绝不串仓
    const results = await Promise.all(
      Array.from({ length: 16 }, (_, idx) => {
        const target = idx % 2 === 0 ? wsA : wsB
        return wsSvc.list({ workspaceUris: [pathToFileURL(target).href] }).then((res) => ({ target, res }))
      }),
    )
    for (const { target, res } of results) {
      assert.equal(res.ok, true)
      if (res.ok) assert.equal(res.data.resolvedCwd, path.resolve(target))
    }

    const badLbl = await wsSvc.saveLabelColors({ cwd: wsA, changes: [{ name: 'bug\n1', color: '#ff0000' }] })
    assert.equal(badLbl.ok, false)
    if (!badLbl.ok) assert.equal(badLbl.error.code, 'invalid_input')

    const badAtt = await wsSvc.reportAttention({ windowId: 'win\x001', cwd: wsA, visible: true })
    assert.equal(badAtt.ok, false)
    if (!badAtt.ok) assert.equal(badAtt.error.code, 'invalid_input')

    const badBackend = await wsSvc.selectBackend({ cwd: wsA, backendId: 'md\n1' })
    assert.equal(badBackend.ok, false)
    if (!badBackend.ok) assert.equal(badBackend.error.code, 'invalid_input')

    const badEtag = await snapSvc.changes({ cwd: wsA, sinceRev: 0, etag: 'snap\x00x' })
    assert.equal(badEtag.ok, false)
    if (!badEtag.ok) assert.equal(badEtag.error.code, 'invalid_input')

    const badReason = await snapSvc.refresh({ cwd: wsA, reason: 'r\x001' })
    assert.equal(badReason.ok, false)
    if (!badReason.ok) assert.equal(badReason.error.code, 'invalid_input')

    const ackRes = await snapSvc.ackNotifications({ ids: ['ok-1', 'bad\x002', 'x'.repeat(257), 'ok-2'] })
    assert.equal(ackRes.ok, true)
    if (ackRes.ok) assert.equal(ackRes.data.acknowledged, 2)
  })
})
