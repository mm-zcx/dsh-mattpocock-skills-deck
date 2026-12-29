/**
 * tests/workroute-plugin-data-and-hooks.test.mts
 *
 * 覆盖工作路线存档迁回 ${PLUGIN_DATA}/cache/work-path、真实 conversationId 会话归属、
 * hooks/sync-workspace.mjs 过滤 Antigravity 内部 brain/ 目录与 UI 观察池小微调。
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'

import { createWorkPathStore } from '../src/deck/shell/work-path-store.js'
import { createLazyWorkRouteBindings } from '../src/refresh/rooms/host/work-route-readout.js'
import { chainRootHash } from '../src/refresh/kernel/refresh-chain.js'
import { createThinWorkspaceResolver } from '../src/mcp/workspace-resolver.js'
import { createThinMcpServer } from '../src/mcp/server.js'
import type { ThinMcpIpcClient } from '../src/mcp/ipc-client.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOOK_SCRIPT = path.join(REPO_ROOT, 'hooks', 'sync-workspace.mjs')
const T0 = 1_700_000_000_000

function makeTempDir(tag: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `msd-wr-${tag}-`))
}

function makeRealIo() {
  return {
    readFile: async (p: string) => {
      try {
        return await fs.promises.readFile(p, 'utf8')
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null
        throw err
      }
    },
    writeFile: async (p: string, text: string) => {
      await fs.promises.mkdir(path.dirname(p), { recursive: true })
      await fs.promises.writeFile(p, text, 'utf8')
    },
    mkdir: async (dir: string) => {
      await fs.promises.mkdir(dir, { recursive: true })
    },
    rename: async (from: string, to: string) => {
      await fs.promises.rename(from, to)
    },
  }
}

function runSyncHook(payload: Record<string, unknown>, env: Record<string, string | undefined>): string {
  return execFileSync(process.execPath, [HOOK_SCRIPT], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: {
      ...process.env,
      ANTIGRAVITY_PROJECT_ID: '',
      ANTIGRAVITY_SIDECAR_APP_DATA_DIR: '',
      ANTIGRAVITY_EXECUTABLE_DATA_DIR: '',
      ...env,
    },
  })
}

test('1. createWorkPathStore 支持 workPathDir 并在新路径 ENOENT 时平滑回落旧 DSH 路径', async (t) => {
  const root = makeTempDir('store')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const homeDir = path.join(root, 'home')
  const newDir = path.join(root, 'plugin-data', 'cache', 'work-path')
  const rootKey = 'ws-weishu-migration'
  const hash = chainRootHash(rootKey)
  const legacyFile = path.join(homeDir, '.dsh', 'mattskillsdeck', 'work-path', `${hash}.json`)
  const newFile = path.join(newDir, `${hash}.json`)
  const io = makeRealIo()

  // 先用缺省（旧路径）写入一条历史记录，确认存量单测默认行为未变
  const legacyStore = createWorkPathStore({ homeDir, now: () => T0, ...io })
  const oldNote = await legacyStore.note({
    rootKey,
    sessionId: 'conv-legacy-1',
    backend: 'markdown',
    ticketKey: '101',
    title: '历史工作记录',
    action: 'report',
    source: 'reported',
  })
  assert.equal(oldNote.ok, true)
  assert.equal(fs.existsSync(legacyFile), true)
  assert.equal(fs.existsSync(newFile), false)

  // 启用 workPathDir（直接传 Windows/原生路径格式，验证斜杠归一）
  const migratedStore = createWorkPathStore({ homeDir, workPathDir: newDir, now: () => T0 + 1000, ...io })
  const snapBefore = await migratedStore.readSnapshot({ rootKey, sessionId: 'conv-legacy-1' })
  assert.ok(snapBefore, '新路径 ENOENT 时应回落读出旧 DSH 路径存档')
  assert.equal(snapBefore.workers.length, 1)
  assert.equal(snapBefore.workers[0].entries[0].ticketKey, '101')

  // 首次写入应合并旧记录并落盘到新路径
  const newNote = await migratedStore.note({
    rootKey,
    sessionId: 'conv-new-2',
    backend: 'markdown',
    ticketKey: '202',
    title: '新目录记录',
    action: 'report',
    source: 'reported',
  })
  assert.equal(newNote.ok, true)
  assert.equal(fs.existsSync(newFile), true, '新写入必须落盘至 workPathDir')

  const afterDisk = JSON.parse(fs.readFileSync(newFile, 'utf8')) as {
    workers: Array<{ sessionId: string; entries: Array<{ ticketKey: string }> }>
  }
  const mergedTickets = afterDisk.workers.flatMap((w) => w.entries.map((e) => e.ticketKey)).sort()
  assert.deepEqual(mergedTickets, ['101', '202'], '首次迁移写入应完整合并旧账与新记录')

  // release 在仅旧路径存在时也应平滑读取旧条目并写入新路径
  const rootKeyRel = 'ws-weishu-release'
  const hashRel = chainRootHash(rootKeyRel)
  const legacyRelFile = path.join(homeDir, '.dsh', 'mattskillsdeck', 'work-path', `${hashRel}.json`)
  const newRelFile = path.join(newDir, `${hashRel}.json`)
  await legacyStore.note({
    rootKey: rootKeyRel,
    sessionId: 'conv-rel',
    backend: 'markdown',
    ticketKey: '303',
    title: '待释放记录',
    action: 'report',
    source: 'reported',
  })
  assert.equal(fs.existsSync(legacyRelFile), true)
  const relRes = await migratedStore.release({
    rootKey: rootKeyRel,
    sessionId: 'conv-rel',
    ticketKey: '303',
  })
  assert.equal(relRes.ok, true)
  assert.equal(relRes.removed, true)
  assert.equal(fs.existsSync(newRelFile), true, '基于旧账释放后应把新账落到新路径')

  // 新路径发生真实读失败（非 ENOENT）时绝不掩盖错误回落旧文件
  const failingStore = createWorkPathStore({
    homeDir,
    workPathDir: newDir,
    now: () => T0 + 2000,
    readFile: async (p) => {
      if (p.replace(/\\/g, '/').includes('/cache/work-path/')) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
      return io.readFile(p)
    },
    writeFile: io.writeFile,
    mkdir: io.mkdir,
    rename: io.rename,
  })
  const failedInfo = await failingStore.readSnapshotInfo({ rootKey, sessionId: 'conv-legacy-1' })
  assert.equal(failedInfo.failed, true, '新路径真实读失败时应如实上报 failed，不得被旧文件掩盖')
  assert.equal(failedInfo.ledger, null)
})

test('2. createLazyWorkRouteBindings 将存档归口至 ${PLUGIN_DATA}/cache/work-path 并兼容旧路径', async (t) => {
  const root = makeTempDir('lazy')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const homeDir = path.join(root, 'home')
  const dataDir = path.join(root, 'plugin_data')
  const rootKey = 'ws-lazy-route'
  const hash = chainRootHash(rootKey)
  const legacyFile = path.join(homeDir, '.dsh', 'mattskillsdeck', 'work-path', `${hash}.json`)
  const targetFile = path.join(dataDir, 'cache', 'work-path', `${hash}.json`)

  // 预置旧 DSH 路径存档
  const seed = createWorkPathStore({ homeDir, now: () => T0, ...makeRealIo() })
  await seed.note({
    rootKey,
    sessionId: 'conv-old',
    backend: 'markdown',
    ticketKey: '55',
    title: '旧路径存量票',
    action: 'report',
    source: 'reported',
  })
  assert.equal(fs.existsSync(legacyFile), true)

  const getBindings = createLazyWorkRouteBindings({
    dataDir,
    getPlatform: async () => ({ getHome: async () => homeDir }),
  })
  const bindings = await getBindings()
  const readBefore = (await bindings.read({ rootKey, sessionId: 'conv-old', at: T0 + 1000 })) as {
    ok: boolean
    readout?: { entries?: Array<{ ticketKey: string }> }
  }
  assert.equal(readBefore.ok, true)
  assert.equal(readBefore.readout?.entries?.[0]?.ticketKey, '55', '惰性装配读出口应兼容旧 DSH 路径')

  const noteRes = (await bindings.note({
    rootKey,
    sessionId: 'conv-live',
    backend: 'markdown',
    ticketKey: '66',
    title: '新路径票',
    action: 'report',
    source: 'reported',
  })) as { ok: boolean }
  assert.equal(noteRes.ok, true)
  assert.equal(fs.existsSync(targetFile), true, '惰性装配必须写至 <dataDir>/cache/work-path/<hash>.json')

  // 不传 dataDir 时经 resolvePluginCacheDir({ homeDir }) 落至 Antigravity plugin_data 缓存目录
  const getDefaultBindings = createLazyWorkRouteBindings({
    getPlatform: async () => ({ getHome: async () => homeDir }),
  })
  const defaultBindings = await getDefaultBindings()
  await defaultBindings.note({
    rootKey: 'ws-default-data',
    sessionId: 'conv-default',
    backend: 'markdown',
    ticketKey: '77',
    title: '默认插件目录票',
    action: 'report',
    source: 'reported',
  })
  const defaultFile = path.join(
    homeDir,
    '.gemini',
    'antigravity',
    'plugin_data',
    'mattpocock-skills-deck',
    'cache',
    'work-path',
    `${chainRootHash('ws-default-data')}.json`,
  )
  assert.equal(fs.existsSync(defaultFile), true)
})

test('3. workspace-resolver 与 MCP server 传递真实 conversationId 并防 brain/ 目录污染', async (t) => {
  const root = makeTempDir('resolver')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const dataDir = path.join(root, 'plugin_data')
  const wsA = path.join(root, 'WeiShu_main')
  const wsB = path.join(root, 'OtherRepo')
  const wsUnlisted = path.join(root, 'UnlistedRepo')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(wsA, { recursive: true })
  fs.mkdirSync(wsB, { recursive: true })
  fs.mkdirSync(wsUnlisted, { recursive: true })

  const hostWsPath = path.join(dataDir, 'host-workspace.json')
  fs.writeFileSync(
    hostWsPath,
    JSON.stringify(
      {
        cwd: 'C:\\Users\\alice\\.gemini\\antigravity\\brain\\deadbeef\\scratch',
        conversationId: 'conv-top-b',
        workspacePaths: ['C:\\Users\\alice\\.gemini\\antigravity\\brain\\deadbeef\\scratch', wsB],
        byConversation: {
          'conv-a-old': { cwd: wsA, workspacePaths: [wsA], updatedAt: 100 },
          'conv-a-latest': { cwd: wsA, workspacePaths: [wsA], updatedAt: 500 },
          'conv-b': { cwd: wsB, workspacePaths: [wsB], updatedAt: 900 },
        },
      },
      null,
      2,
    ),
    'utf8',
  )

  const resolver = createThinWorkspaceResolver({ dataDir, env: {} })
  // readHookWorkspace 应跳过 brain/ 内部目录，回到 wsB
  assert.equal(await resolver.resolveCwd(), wsB)
  // 未设环境变量时，按当前 cwd 选择 updatedAt 最新的匹配对话
  assert.equal(await resolver.resolveSessionId(wsA), 'conv-a-latest')
  assert.equal(await resolver.resolveSessionId(wsB), 'conv-b')
  // 未出现在 byConversation 且与顶层不同的目录，不得串桶返回 conv-top-b
  assert.equal(await resolver.resolveSessionId(wsUnlisted), '')

  // 环境变量 ANTIGRAVITY_CONVERSATION_ID 优先级高于 host-workspace.json
  const envResolver = createThinWorkspaceResolver({
    dataDir,
    env: { ANTIGRAVITY_CONVERSATION_ID: 'conv-from-env' },
  })
  assert.equal(await envResolver.resolveSessionId(wsA), 'conv-from-env')

  // 通过 MCP server 调用 deck_work_route，核验 IPC execDeckTool 收到真实 sessionId
  const seenSessionIds: string[] = []
  const mockIpc = {
    async execDeckTool(req: { sessionId?: string }) {
      seenSessionIds.push(req.sessionId ?? '')
      return { ok: true, data: { content: [{ type: 'text', text: 'ok' }] } }
    },
  } as unknown as ThinMcpIpcClient

  const thin = createThinMcpServer({
    dataDir,
    env: {},
    ipcClient: mockIpc,
    stderrWrite: () => {},
  })
  t.after(() => thin.close())

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handler = (thin.server as any)._requestHandlers.get(CallToolRequestSchema.shape.method.value)
  await handler({
    method: 'tools/call',
    params: { name: 'deck_work_route', arguments: { cwd: wsA } },
  })
  await handler({
    method: 'tools/call',
    params: { name: 'deck_work_route', arguments: { cwd: wsUnlisted } },
  })

  assert.deepEqual(seenSessionIds, ['conv-a-latest', 'antigravity-session'])
})

test('4. hooks/sync-workspace.mjs 过滤 brain/ 内部目录且保留合法项目与 worktree', (t) => {
  const root = makeTempDir('hook')
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const dataDir = path.join(root, 'plugin_data')
  const brainDirWin = path.join(root, '.gemini', 'antigravity', 'brain', 'abc-123', 'scratch')
  const worktreeDir = path.join(root, '.gemini', 'antigravity', 'worktrees', '583192bf', 'swarm-fix')
  const realRepo = path.join(root, 'WeiShu_main')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(brainDirWin, { recursive: true })
  fs.mkdirSync(worktreeDir, { recursive: true })
  fs.mkdirSync(realRepo, { recursive: true })

  // 先传入纯 brain/ 内部目录：不得生成 host-workspace.json，也不注入状态条提醒
  const outBrain = runSyncHook(
    {
      hookEventName: 'PreInvocation',
      invocationNum: 0,
      conversationId: 'conv-brain',
      cwd: brainDirWin,
      workspacePaths: [brainDirWin],
    },
    { PLUGIN_DATA: dataDir },
  )
  assert.equal(outBrain.trim(), '{}')
  const statePath = path.join(dataDir, 'host-workspace.json')
  assert.equal(fs.existsSync(statePath), false, '仅含 brain/ 目录时不得创建或污染 host-workspace.json')

  // 预置一份已被旧版污染的 host-workspace.json，再由合法项目触发写入，应顺带清理脏项
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      cwd: brainDirWin,
      conversationId: 'conv-brain-old',
      byConversation: {
        'conv-brain-old': { cwd: brainDirWin, workspacePaths: [brainDirWin], updatedAt: 10 },
        'conv-wt-keep': { cwd: worktreeDir, workspacePaths: [worktreeDir, brainDirWin], updatedAt: 20 },
      },
      byWorkspace: {
        [brainDirWin.toLowerCase()]: { cwd: brainDirWin, projectId: 'proj-bad', updatedAt: 10 },
        [worktreeDir.toLowerCase()]: { cwd: worktreeDir, projectId: 'proj-wt', updatedAt: 20 },
      },
    }),
    'utf8',
  )

  runSyncHook(
    {
      hookEventName: 'SessionStart',
      conversationId: 'conv-real',
      projectId: 'proj-weishu',
      cwd: realRepo,
      workspacePaths: [brainDirWin, realRepo],
    },
    { PLUGIN_DATA: dataDir },
  )

  const state = JSON.parse(fs.readFileSync(statePath, 'utf8')) as {
    cwd: string
    workspacePaths: string[]
    byConversation: Record<string, { cwd: string; workspacePaths?: string[] }>
    byWorkspace: Record<string, { cwd: string; projectId: string }>
  }
  assert.equal(state.cwd, realRepo)
  assert.deepEqual(state.workspacePaths, [realRepo])
  assert.equal('conv-brain-old' in state.byConversation, false, '应清理历史 brain/ 脏对话记录')
  assert.equal(state.byConversation['conv-wt-keep']?.cwd, worktreeDir, '合法 git worktree 不得被误过滤')
  assert.deepEqual(state.byConversation['conv-wt-keep']?.workspacePaths, [worktreeDir])
  assert.equal(brainDirWin.toLowerCase() in state.byWorkspace, false, '应清理历史 brain/ 脏工作区记录')
  assert.equal(state.byWorkspace[worktreeDir.toLowerCase()]?.projectId, 'proj-wt')
  assert.equal(state.byWorkspace[realRepo.toLowerCase()]?.projectId, 'proj-weishu')
})

test('5. UI 观察池小微调与工作区选择器盘符大小写匹配', () => {
  const baseCss = fs.readFileSync(path.join(REPO_ROOT, 'src', 'web', 'styles', 'base.css'), 'utf8')
  assert.match(baseCss, /:is\([^)]*\bsummary\b[^)]*\):focus-visible/, 'base.css :focus-visible 应包含 summary')

  const statusBar = fs.readFileSync(path.join(REPO_ROOT, 'src', 'web', 'inline', 'status-bar', 'index.tsx'), 'utf8')
  assert.ok(statusBar.includes('aria-label="发起新需求探索"'), '新建需求 + 按钮应补显式 aria-label')
  assert.ok(statusBar.includes('aria-label="快速记录新缺陷单"'), '新建缺陷 + 按钮应补显式 aria-label')
  assert.ok(statusBar.includes('强制刷新实时计数（最近快照：'), '刷新图标按钮应补显式 aria-label')

  const boardList = fs.readFileSync(path.join(REPO_ROOT, 'src', 'web', 'features', 'board', 'BoardList.tsx'), 'utf8')
  assert.ok(boardList.includes('style={{ borderColor }}'), 'BoardList 应保留内联 borderColor 以兼容既有单测断言')

  const appShell = fs.readFileSync(path.join(REPO_ROOT, 'src', 'web', 'shell', 'AppShell.tsx'), 'utf8')
  const shellTopbar = fs.readFileSync(path.join(REPO_ROOT, 'src', 'web', 'shell', 'ShellTopbar.tsx'), 'utf8')
  assert.ok(
    (appShell + '\n' + shellTopbar).includes('value={selectedWorkspaceValue}'),
    '工作区选择器应使用规范化匹配项的值避免 Windows 盘符大小写失配',
  )
})
