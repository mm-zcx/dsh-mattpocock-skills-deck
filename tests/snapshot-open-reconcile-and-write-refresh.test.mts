/**
 * tests/snapshot-open-reconcile-and-write-refresh.test.mts
 *
 * 验证 Wave 1 / Track A 两项核心改造：
 *   1. 完整开放工作集闭环核销（Reconcile Open Set）：
 *      - 全部工单关闭后（开放列表返回 0 条）刷新：SQLite 原有 open 行全部核销为 closed，
 *        merge_version 递增，readCounts().open === 0，且已关闭地图/规格与父子/标签关系完整保留（无墓碑）；
 *      - 部分工单外部关闭后刷新：仅消失工单核销为 closed，仍在开放池的保持 open，且 subIssuesFailed 不阻断开放池核销；
 *      - 回执优先窗口与版本门保护：刚在回执窗口内重开的票与并发新写票不被 stale 列表误核销回 closed；
 *      - 截断或 REST 降级列表：绝不传入 completeOpenKeys，绝不误核销任何 open 行；
 *      - composeSnapshot force 刷新绕过并失效自身 5s LRU 缓存。
 *   2. 全链路写事件即时刷新（Mutation-Driven Refresh）：
 *      - tickets-service（create / patch 关闭与重开 / comments add）完成后立即触发强制刷新并推进 rev；
 *      - sidecar-main IPC 写工具（deck_issue_create / deck_map_plan_create / deck_map_link / deck_issue_patch）
 *        成功后立即触发强制刷新并同步 statusBarRead 与 snapshot.read 最新视图；
 *      - 次生刷新抛错时绝不掩盖已成功的写操作回包。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { createSnapshotEnvelope } from '../src/host/snapshotEnvelope.js'
import { createSnapshotComposer } from '../src/host/tracker/snapshot.js'
import { createSessionRefresh } from '../src/refresh/rooms/host/session-refresh-schedule.js'
import {
  closeSnapshotLibraries,
  readContainerProjection,
  readSnapshotCounts,
  readSnapshotReplay,
  recordIssueRows,
} from '../src/refresh/rooms/host/snapshot-library.js'
import { firstScreenFromLibrary } from '../src/refresh/rooms/host/snapshot-library-first-screen.js'
import { createSidecarAssembly, type SidecarAssembly } from '../src/server/assembly.js'
import { createSidecarServices } from '../src/server/services/index.js'
import { startSidecarDaemon } from '../src/server/sidecar-main.js'
import { IPC_ROUTES } from '../src/shared/api-contract/index.js'
import { SNAPSHOT_RECEIPT_PRIORITY_MS } from '../src/shared/time-config/src/values.js'
import type { Issue, RepositoryRef } from '../src/tracker/contract/entities.js'
import { openWorkspaceSnapshot } from '../src/workspace-snapshot/contract/index.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TEST_REF: RepositoryRef = {
  backend: 'github',
  refId: 'acme/reconcile-gate',
  name: 'reconcile-gate',
  url: 'https://github.com/acme/reconcile-gate',
}
const QUIET_LOG = { fire: () => {}, isEnabled: () => false }

const cleanupCallbacks: Array<() => Promise<void> | void> = []

after(async () => {
  closeSnapshotLibraries()
  while (cleanupCallbacks.length > 0) {
    const fn = cleanupCallbacks.pop()
    if (!fn) continue
    try {
      await fn()
    } catch {
      // 忽略清理期间的可预期收尾错误
    }
  }
})

async function makeTempWorkspace(prefix: string, withWorkspaceYaml = true): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  if (withWorkspaceYaml) {
    await fsp.mkdir(path.join(dir, 'docs', 'agents'), { recursive: true })
    await fsp.writeFile(path.join(dir, 'docs', 'agents', 'workspace.yaml'), `name: ${prefix}\n`, 'utf8')
  }
  cleanupCallbacks.push(async () => {
    closeSnapshotLibraries()
    await fsp.rm(dir, { recursive: true, force: true })
  })
  return dir
}

function makeIssue(input: Partial<Issue> & { key: string; title: string }): Issue {
  return {
    key: input.key,
    effortId: input.effortId ?? '',
    type: input.type ?? 'issue',
    title: input.title,
    state: input.state ?? 'open',
    body: input.body ?? '',
    url: `https://github.com/acme/reconcile-gate/issues/${input.key}`,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: input.updatedAt ?? '2026-11-01T00:00:00.000Z',
    closedAt: input.closedAt ?? null,
    parentKey: input.parentKey === undefined ? null : input.parentKey,
    labels: input.labels ?? [],
    ...input,
  }
}

function sqliteDbPath(workspaceRoot: string, backend: string): string {
  return path.join(workspaceRoot, '.dsh-mattskillsdeck-cache', 'snapshot', `${backend}.sqlite`)
}

function createRefreshDeps(cwd: string, tracker: Record<string, unknown>) {
  const memCache = new Map<string, unknown>()
  const adopt = (snap: unknown, c: string) => {
    memCache.set(String(c), { ts: Date.now(), snapshot: snap, error: null, cwd: String(c) })
    return snap
  }
  const reg = {
    modules: () => [],
    describe: () => TEST_REF,
    get: () => tracker,
  }
  return {
    canonicalKey: async (c: string) => c,
    selectEarly: async () => ({ backendId: 'github', rev: 1 }),
    isComposerSelection: () => true,
    getTrackerRegistry: async () => reg,
    getPlatform: async () => ({}),
    ctx: { get: () => null },
    getCache: (c: string) => memCache.get(String(c)) || { ts: 0, snapshot: null, error: null, cwd: String(c) },
    setCache: (v: { cwd?: string }) => {
      if (v && v.cwd) memCache.set(String(v.cwd), v)
    },
    upcaseSnapStates: (s: unknown) => s,
    computeLevels: () => ({ byNumber: {}, byKey: {} }),
    groupTickets: (tickets: Array<{ state?: string }>) => ({
      total: tickets.length,
      open: tickets.filter((t) => String(t.state).toUpperCase() !== 'CLOSED').length,
      closed: tickets.filter((t) => String(t.state).toUpperCase() === 'CLOSED').length,
      frontier: 0,
      claimed: 0,
      blocked: 0,
      levels: [],
      levelOf: {},
    }),
    getRepoRoot: async () => cwd,
    getRepoKey: async () => ({ owner: 'acme', name: 'reconcile-gate' }),
    readDiskCache: async () => null,
    writeDiskCache: () => {},
    adoptSnapshot: adopt,
    detectionExec: async () => ({ ok: false }),
    resetGhCache: () => {},
    getGhPath: () => '',
    getGhLastError: () => '',
    errText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
    logCtx: QUIET_LOG,
    envelope: createSnapshotEnvelope({
      getGhPath: () => '',
      getGhLastError: () => '',
      adoptSnapshot: adopt,
      logCtx: QUIET_LOG,
    }),
    getSnapshotLibrary: () => ({
      recordIssueRows,
      readSnapshotReplay,
      readSnapshotCounts,
    }),
  }
}

async function ipcPost<T>(opts: {
  port: number
  token: string
  route: string | { readonly path: string }
  body: unknown
}): Promise<{ ok: boolean; data?: T; error?: { code?: string; message?: string } }> {
  const payload = JSON.stringify(opts.body)
  const routePath = typeof opts.route === 'string' ? opts.route : opts.route.path
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: opts.port,
        method: 'POST',
        path: routePath,
        headers: {
          Host: `127.0.0.1:${opts.port}`,
          Authorization: `Bearer ${opts.token}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } catch (err) {
            reject(err)
          }
        })
      },
    )
    req.on('error', reject)
    req.end(payload)
  })
}

async function replaceMarkdownIssueClosed(filePath: string): Promise<void> {
  const content = await fsp.readFile(filePath, 'utf8')
  let updated = content
  if (/^\*\*Status:\*\*.*$/m.test(updated)) {
    updated = updated.replace(/^\*\*Status:\*\*.*$/m, '**Status:** resolved')
  } else if (/^Status:.*$/m.test(updated)) {
    updated = updated.replace(/^Status:.*$/m, 'Status: resolved')
  } else if (/^<!--\s*DSH-STATUS:.*?-->/m.test(updated)) {
    updated = updated.replace(/^<!--\s*DSH-STATUS:.*?-->/m, '<!-- DSH-STATUS: closed -->')
  } else {
    updated = updated.replace(/^(<!--\s*DSH-FORMAT:.*?-->\s*\r?\n)/, '$1<!-- DSH-STATUS: closed -->\n')
  }
  assert.notEqual(updated, content, `预期文件 ${filePath} 可改写为已关闭状态`)
  await fsp.writeFile(filePath, updated, 'utf8')
}

async function findMarkdownIssueFiles(wsRoot: string): Promise<string[]> {
  const base = path.join(wsRoot, '.scratch')
  const out: string[] = []
  async function walk(dir: string): Promise<void> {
    const entries = await fsp.readdir(dir, { withFileTypes: true })
    for (const ent of entries) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) await walk(full)
      else if (ent.isFile() && ent.name.endsWith('.md') && ent.name.toLowerCase() !== 'readme.md') out.push(full)
    }
  }
  await walk(base)
  return out
}

function countsOfSnap(snapRes: { data?: { snapshot?: Record<string, unknown> } }): { open: number; closed: number } | undefined {
  const deck = snapRes.data?.snapshot?.deck as { counts?: { open: number; closed: number } } | undefined
  return deck?.counts
}

describe('完整开放工作集闭环核销与全链路写事件即时刷新', () => {
  it('1. 全部工单关闭后（开放列表返回 0 条）刷新：SQLite 原有 open 行全部核销为 closed，保留行与父子/标签关系且 merge_version 递增', async () => {
    const dir = await makeTempWorkspace('msd-reconcile-all-closed-')

    // 先写入 3 条 open（含 1 张地图、1 条子票、1 条缺陷）和 1 条已关闭行
    const seed = await recordIssueRows({
      workspaceRoot: dir,
      backend: 'github',
      repoIdentity: TEST_REF.refId,
      atomic: true,
      rows: [
        makeIssue({
          key: '1',
          type: 'map',
          title: '探索地图',
          labels: [{ name: 'wayfinder:map', color: '0052cc' }, { name: 'phase-1', color: 'ededed' }],
        }),
        makeIssue({
          key: '2',
          type: 'issue',
          title: '子票任务',
          parentKey: '1',
          labels: [{ name: 'ready-for-agent', color: '0e8a16' }],
        }),
        makeIssue({
          key: '3',
          type: 'issue',
          title: '独立缺陷',
          labels: [{ name: 'bug', color: 'd73a4a' }],
        }),
        makeIssue({
          key: '4',
          type: 'issue',
          title: '早已关闭',
          state: 'closed',
          closedAt: '2026-10-20T00:00:00.000Z',
        }),
      ],
    })
    assert.equal(seed.ok, true)
    assert.equal(typeof seed.mergeVersion, 'number')
    const seedVersion = Number(seed.mergeVersion)

    const countsBefore = await readSnapshotCounts({
      workspaceRoot: dir,
      backend: 'github',
      repoIdentity: TEST_REF.refId,
    })
    assert.equal(countsBefore?.open, 3)
    assert.equal(countsBefore?.closed, 1)

    // 后端现在全部关闭：list({ state: 'open' }) 返回 0 条（完整且未截断/未降级）
    const tracker = {
      list: async () => ({ ok: true, data: [] as Issue[] }),
      listSubIssues: async () => ({ ok: true, data: [] as Issue[] }),
      counts: async () => ({ ok: false, error: { kind: 'unsupported' } }),
      getCurrentUser: async () => ({ ok: true, data: { login: 'octo' } }),
    }

    const refresh = createSessionRefresh(createRefreshDeps(dir, tracker) as never)
    const reply = (await refresh.handleRefresh({ cwd: dir })) as {
      ok: boolean
      deck?: { counts?: { open: number; closed: number } }
    }
    assert.equal(reply.ok, true)
    assert.equal(reply.deck?.counts?.open, 0)
    assert.equal(reply.deck?.counts?.closed, 4)

    const countsAfter = await readSnapshotCounts({
      workspaceRoot: dir,
      backend: 'github',
      repoIdentity: TEST_REF.refId,
    })
    assert.equal(countsAfter?.open, 0)
    assert.equal(countsAfter?.closed, 4)

    const replayAfter = await readSnapshotReplay({
      workspaceRoot: dir,
      backend: 'github',
      repoIdentity: TEST_REF.refId,
      repo: TEST_REF,
    })
    assert.ok(replayAfter)
    assert.ok(replayAfter.mergeVersion > seedVersion, '全部关闭核销应推进 merge_version')
    assert.equal(replayAfter.rows, 4, '已关闭行应完整保留，不得删行或写墓碑')
    const archivedMap = replayAfter.snapshot.maps.find((m: { key: string }) => m.key === '1')
    assert.ok(archivedMap, '已关闭探索地图应在 maps 中保留归档可查')
    assert.equal(String(archivedMap.state).toLowerCase(), 'closed')
    assert.ok(
      Array.isArray(archivedMap.labels)
      && archivedMap.labels.some(
        (l: unknown) => l === 'wayfinder:map' || (!!l && typeof l === 'object' && (l as { name?: string }).name === 'wayfinder:map'),
      ),
      '已关闭探索地图应完整保留标签',
    )
    const archivedContainer = await readContainerProjection({
      workspaceRoot: dir,
      backend: 'github',
      repoIdentity: TEST_REF.refId,
      key: '1',
    })
    assert.ok(archivedContainer?.container, '按容器查询已关闭地图应能命中容器行')
    const archivedChild = archivedContainer.tickets?.find((t: { key: string }) => t.key === '2')
    assert.ok(archivedChild, '按容器查询已关闭地图应能拉出子票（父子边与原行均完整保留）')
    assert.equal(String(archivedChild.state).toLowerCase(), 'closed')
    assert.ok(
      Array.isArray(archivedChild.labels)
      && archivedChild.labels.some(
        (l: unknown) => l === 'ready-for-agent' || (!!l && typeof l === 'object' && (l as { name?: string }).name === 'ready-for-agent'),
      ),
      '已关闭子票标签应完整保留',
    )

    // 验证没有任何墓碑写入，且 Markdown/SQLite 中 closed_at_ms 与 issue_group.row 已正确落盘
    closeSnapshotLibraries()
    const db = new DatabaseSync(sqliteDbPath(dir, 'github'), { readOnly: true })
    try {
      const tombstones = db.prepare('SELECT COUNT(*) AS n FROM issue_tombstone').get() as { n: number }
      assert.equal(tombstones.n, 0, '开放集核销不能写入 issue_tombstone')
      const openLeft = db
        .prepare("SELECT COUNT(*) AS n FROM issue WHERE LOWER(COALESCE(state, '')) = 'open'")
        .get() as { n: number }
      assert.equal(openLeft.n, 0)
    } finally {
      db.close()
    }
  })

  it('1b. 真实 Markdown 工作区外部改写全部工单为 closed 后刷新，SQLite 滞留 open 行彻底清零', async () => {
    const rootDir = await makeTempWorkspace('msd-md-external-close-', false)
    const dataDir = path.join(rootDir, 'plugin-data')
    const homeDir = path.join(rootDir, 'home')
    const wsDir = path.join(rootDir, 'workspace')
    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    await fsp.mkdir(path.join(wsDir, 'docs', 'agents'), { recursive: true })
    await fsp.writeFile(path.join(wsDir, 'docs', 'agents', 'workspace.yaml'), 'name: md-external-close\n', 'utf8')
    await fsp.mkdir(path.join(wsDir, '.scratch'), { recursive: true })
    await fsp.writeFile(path.join(wsDir, '.scratch', 'README.md'), '# 测试工作区\n', 'utf8')

    const assembly = await createSidecarAssembly({
      pluginRoot: REPO_ROOT,
      dataDir,
      homeDir,
      pluginVersion: '2.0.0-test',
      env: process.env,
      stderrWrite: () => {},
    })
    cleanupCallbacks.push(() => assembly.dispose())
    const services = createSidecarServices(assembly)
    const selMd = await services.workspace.selectBackend({ cwd: wsDir, backendId: 'markdown' })
    assert.equal(selMd.ok, true)

    // 先通过 deck_map_plan_create 写入 1 张地图 + 1 张子票并刷新进 SQLite
    const createRes = await assembly.deckTools.exec(
      'deck_map_plan_create',
      {
        title: 'Markdown 归档验证地图',
        effort: 'reconcile-md',
        children: [{ key: 't1', title: '任务 A', kind: 'map-ticket', label: 'wayfinder:task' }],
        edges: [{ from: 't1', to: '@map', type: 'parent' }],
      },
      { cwd: wsDir },
    )
    assert.equal(createRes.status, 'ok', `deck_map_plan_create 应成功: ${createRes.text}`)
    await assembly.snapshotOps.handleRefresh({ cwd: wsDir, force: true, reason: 'manual' })
    const initialSnap = await services.snapshot.read({ cwd: wsDir })
    assert.equal(initialSnap.ok, true)
    assert.equal(countsOfSnap(initialSnap)?.open, 2)
    const revBefore = initialSnap.data.rev

    // 模拟外部直接修改 .scratch 下 Markdown 文件为 state: closed
    const mdFiles = await findMarkdownIssueFiles(wsDir)
    assert.ok(mdFiles.length >= 2)
    for (const file of mdFiles) {
      await replaceMarkdownIssueClosed(file)
    }

    // 再次刷新（Markdown list({ state: 'open' }) 返回 0 条），应把 SQLite 里全部 open 行核销为 closed
    await assembly.snapshotOps.handleRefresh({ cwd: wsDir, force: true, reason: 'manual' })
    const afterSnap = await services.snapshot.read({ cwd: wsDir })
    assert.equal(afterSnap.ok, true)
    assert.ok(afterSnap.data.rev > revBefore, '外部全关闭后刷新应推进 rev')
    assert.equal(countsOfSnap(afterSnap)?.open, 0)
    assert.equal(countsOfSnap(afterSnap)?.closed, 2)

    closeSnapshotLibraries()
    const dbPath = sqliteDbPath(wsDir, 'markdown')
    assert.equal(fsSync.existsSync(dbPath), true)
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const openLeft = db
        .prepare("SELECT COUNT(*) AS n FROM issue WHERE LOWER(COALESCE(state, '')) = 'open'")
        .get() as { n: number }
      assert.equal(openLeft.n, 0, 'Markdown 全关闭后 SQLite 不应滞留任何 state=open 行')
    } finally {
      db.close()
    }
  })

  it('2. 部分工单外部关闭后刷新、subIssuesFailed 隔离、回执优先窗口与版本门并发重开保护', async () => {
    const dir = await makeTempWorkspace('msd-reconcile-partial-')

    // Part A: composeSnapshot + firstScreenFromLibrary + subIssuesFailed 不阻断开放池核销
    await recordIssueRows({
      workspaceRoot: dir,
      backend: 'github',
      repoIdentity: TEST_REF.refId,
      atomic: true,
      rows: [
        makeIssue({ key: '10', type: 'map', title: '仍开放地图' }),
        makeIssue({ key: '11', type: 'issue', title: '外部关闭任务一', parentKey: '10' }),
        makeIssue({ key: '12', type: 'issue', title: '外部关闭独立票' }),
      ],
    })

    const partialSubTracker = {
      list: async () => ({
        ok: true,
        data: [makeIssue({ key: '10', type: 'map', title: '仍开放地图', updatedAt: '2026-11-02T00:00:00.000Z' })],
      }),
      listSubIssues: async () => ({ ok: false, error: { kind: 'network', message: 'sub-issues timeout' } }),
      counts: async () => ({ ok: false, error: { kind: 'unsupported' } }),
      getCurrentUser: async () => ({ ok: true, data: { login: 'octo' } }),
    }
    const composer = createSnapshotComposer({ get: () => partialSubTracker as never }, { snapshotTtl: 5000 })
    const libFacade = {
      readSnapshotReplay,
      readSnapshotCounts,
      recordIssueRows,
    }
    const screen = await firstScreenFromLibrary({
      getSnapshotLibrary: () => libFacade,
      workspaceRoot: dir,
      backend: 'github',
      repoIdentity: TEST_REF.refId,
      repo: TEST_REF,
      force: true,
    })
    assert.ok(screen)

    const composed = await composer.composeSnapshot('github', TEST_REF, { cwd: dir }, {
      force: true,
      previousSnapshot: screen.replay?.snapshot ?? null,
      onRows: screen.writeRows,
    })
    assert.equal(composed.ok, true)
    assert.equal(composed.snapshot.deck.partial, true, 'subIssuesFailed 仍可置 partial，但不影响开放池完整核销')
    await screen.commitRows()

    const countsAfterPartial = await readSnapshotCounts({
      workspaceRoot: dir,
      backend: 'github',
      repoIdentity: TEST_REF.refId,
    })
    assert.equal(countsAfterPartial?.open, 1, '仅仍在开放池的 10 保持 open')
    assert.equal(countsAfterPartial?.closed, 2, '消失的 11 与 12 核销为 closed')

    // Part B: 直接测 workspace-snapshot 回执优先窗口与版本门并发保护
    const wsDir2 = await makeTempWorkspace('msd-reconcile-receipt-gate-')
    let clockMs = 1_000
    const opened = await openWorkspaceSnapshot({
      workspaceRoot: wsDir2,
      backend: 'github',
      repoIdentity: TEST_REF.refId,
      now: () => clockMs,
    })
    assert.equal(opened.mode, 'writable')
    const handle = opened.handle
    cleanupCallbacks.push(() => handle.close())

    // 在 t = 1_000 写入 4 张票（13 先 closed，14/15/16 open）
    const initIngest = handle.ingest({
      startMergeVersion: handle.getMergeVersion(),
      writes: [
        {
          effortId: '',
          key: '13',
          groups: {
            row: {
              completeness: 'complete',
              source: 'list',
              value: { title: '刚重开票', state: 'closed', updatedAtMs: 900, closedAtMs: 900 },
            },
          },
        },
        {
          effortId: '',
          key: '14',
          groups: {
            row: {
              completeness: 'complete',
              source: 'list',
              value: { title: '已关闭旧票 A', state: 'open', updatedAtMs: 900 },
            },
          },
        },
        {
          effortId: '',
          key: '15',
          groups: {
            row: {
              completeness: 'complete',
              source: 'list',
              value: { title: '已关闭旧票 B', state: 'open', updatedAtMs: 900 },
            },
          },
        },
        {
          effortId: '',
          key: '16',
          groups: {
            row: {
              completeness: 'complete',
              source: 'list',
              value: { title: '并发新重开票', state: 'closed', updatedAtMs: 900, closedAtMs: 900 },
            },
          },
        },
      ],
    })
    assert.equal(initIngest.committed, true)

    // 在 t = 10_000，写回执重开 13（进入回执优先窗口）
    clockMs = 10_000
    const reopenReceipt = handle.ingest({
      startMergeVersion: handle.getMergeVersion(),
      kind: 'receipt',
      writes: [
        {
          effortId: '',
          key: '13',
          groups: {
            row: {
              completeness: 'complete',
              source: 'reopen',
              value: { title: '刚重开票', state: 'open', updatedAtMs: clockMs },
            },
          },
        },
      ],
    })
    assert.equal(reopenReceipt.committed, true)
    const vAfterReceipt = reopenReceipt.mergeVersion

    // 另一个写者在 t = 11_000 并发把 16 重开（written_version = vAfterReceipt + 1）
    clockMs = 11_000
    const concurrentReopen = handle.ingest({
      startMergeVersion: vAfterReceipt,
      writes: [
        {
          effortId: '',
          key: '16',
          groups: {
            row: {
              completeness: 'complete',
              source: 'list',
              value: { title: '并发新重开票', state: 'open', updatedAtMs: clockMs },
            },
          },
        },
      ],
    })
    assert.equal(concurrentReopen.committed, true)

    // 在 t = 12_000（仍在回执优先窗口内），拿着旧版本 vAfterReceipt 的列表返回空开放集：
    //   - 14、15 无窗口/版本障碍，应被核销为 closed；
    //   - 13 受回执优先窗口保护，绝不误核销回 closed；
    //   - 16 受版本门（written_version > vAfterReceipt）保护，绝不误核销回 closed。
    clockMs = 12_000
    const protectedReconcile = handle.ingest({
      startMergeVersion: vAfterReceipt,
      writes: [],
      completeOpenKeys: [],
    })
    assert.equal(protectedReconcile.committed, true)
    if (protectedReconcile.committed) {
      assert.equal(protectedReconcile.reconciledClosed, 2, '只应核销 14 与 15')
      assert.equal(protectedReconcile.skippedGroups, 1, '16 应被版本门保护计入 skippedGroups')
    }
    const midList = handle.readList({ state: 'all' }).issues
    const stateOf = (k: string) => midList.find((x) => x.key === k)?.row.state
    assert.equal(stateOf('13'), 'open', '回执优先窗口内的 13 不得被误核销回 closed')
    assert.equal(stateOf('16'), 'open', '并发已更新版本高的 16 不得被旧读批次误核销')
    assert.equal(stateOf('14'), 'closed')
    assert.equal(stateOf('15'), 'closed')

    // 窗口过期且使用最新起点版本后，若远端仍不在开放集，13 与 16 才正常核销
    clockMs = 10_000 + SNAPSHOT_RECEIPT_PRIORITY_MS + 500
    const expiredReconcile = handle.ingest({
      startMergeVersion: handle.getMergeVersion(),
      writes: [],
      completeOpenKeys: [],
    })
    assert.equal(expiredReconcile.committed, true)
    if (expiredReconcile.committed) {
      assert.equal(expiredReconcile.reconciledClosed, 2)
    }
    assert.equal(handle.readCounts().open, 0)
  })

  it('3. 列表截断或 REST 降级时：绝不误核销任何 open 行；force 刷新会绕过并失效 composeSnapshot 5s LRU 缓存', async () => {
    const dir = await makeTempWorkspace('msd-reconcile-truncated-')
    await recordIssueRows({
      workspaceRoot: dir,
      backend: 'github',
      repoIdentity: TEST_REF.refId,
      atomic: true,
      rows: [
        makeIssue({ key: '20', type: 'issue', title: '开放票 A' }),
        makeIssue({ key: '21', type: 'issue', title: '开放票 B' }),
      ],
    })

    // 3a: list({ state: 'open' }) 返回 truncated: true 且缺了 #21
    const truncatedTracker = {
      list: async () => ({
        ok: true,
        truncated: true,
        data: [makeIssue({ key: '20', type: 'issue', title: '开放票 A' })],
      }),
      counts: async () => ({ ok: false, error: { kind: 'unsupported' } }),
      getCurrentUser: async () => ({ ok: true, data: { login: 'octo' } }),
    }
    const refreshTrunc = createSessionRefresh(createRefreshDeps(dir, truncatedTracker) as never)
    const resTrunc = (await refreshTrunc.handleRefresh({ cwd: dir })) as { ok: boolean }
    assert.equal(resTrunc.ok, true)
    const countsAfterTrunc = await readSnapshotCounts({
      workspaceRoot: dir,
      backend: 'github',
      repoIdentity: TEST_REF.refId,
    })
    assert.equal(countsAfterTrunc?.open, 2, '截断列表绝不能核销不在当页的 #21')

    // 3b: list({ state: 'open' }) 走 REST 降级且返回空数组
    const restFallbackTracker = {
      list: async () => ({
        ok: true,
        fallback: 'rest',
        fallbackReason: 'quota',
        data: [] as Issue[],
      }),
      counts: async () => ({ ok: false, error: { kind: 'unsupported' } }),
      getCurrentUser: async () => ({ ok: true, data: { login: 'octo' } }),
    }
    const refreshRest = createSessionRefresh(createRefreshDeps(dir, restFallbackTracker) as never)
    const resRest = (await refreshRest.handleRefresh({ cwd: dir })) as { ok: boolean }
    assert.equal(resRest.ok, true)
    const countsAfterRest = await readSnapshotCounts({
      workspaceRoot: dir,
      backend: 'github',
      repoIdentity: TEST_REF.refId,
    })
    assert.equal(countsAfterRest?.open, 2, 'REST 降级列表绝不能误核销任何 open 行')

    // 3c: 同一个 SnapshotComposer 实例上连续两次写后 force: true 刷新，绝不命中陈旧 5s LRU 缓存
    let poolRows: Issue[] = [makeIssue({ key: '30', title: '初版开放' })]
    const lruTracker = {
      list: async () => ({ ok: true, data: poolRows }),
      counts: async () => ({ ok: false, error: { kind: 'unsupported' } }),
      getCurrentUser: async () => ({ ok: true, data: { login: 'octo' } }),
    }
    const lruComposer = createSnapshotComposer({ get: () => lruTracker as never }, { snapshotTtl: 60_000 })
    const onRowsMetaLog: Array<{ len: number; completeOpenKeys?: Array<{ effortId: string; key: string }> }> = []

    const firstSnap = await lruComposer.composeSnapshot('github', TEST_REF, { cwd: dir }, {
      onRows: (rows, meta) => onRowsMetaLog.push({ len: rows.length, completeOpenKeys: meta?.completeOpenKeys }),
    })
    assert.equal(firstSnap.ok, true)
    assert.equal(firstSnap.snapshot.issues.length, 1)

    // 写入改变后端列表后，即使仍在 60s TTL 内，force: true 必须绕过并覆盖陈旧缓存
    poolRows = []
    const forcedSnap = await lruComposer.composeSnapshot('github', TEST_REF, { cwd: dir }, {
      force: true,
      onRows: (rows, meta) => onRowsMetaLog.push({ len: rows.length, completeOpenKeys: meta?.completeOpenKeys }),
    })
    assert.equal(forcedSnap.ok, true)
    assert.equal(forcedSnap.snapshot.issues.length, 0)
    assert.deepEqual(onRowsMetaLog[1]?.completeOpenKeys, [])

    // 后续普通读也应读到刚被 force 更新后的新缓存，而不是初版陈旧缓存
    const subsequentSnap = await lruComposer.composeSnapshot('github', TEST_REF, { cwd: dir }, {})
    assert.equal(subsequentSnap.ok, true)
    assert.equal(subsequentSnap.cached, true)
    assert.equal(subsequentSnap.snapshot.issues.length, 0)
  })

  it('4. 全链路写事件即时刷新：tickets-service 与 sidecar-main IPC 写工具完成后立即强制刷新并推进 rev（含异常隔离）', async () => {
    const rootDir = await makeTempWorkspace('msd-write-refresh-e2e-', false)
    const dataDir = path.join(rootDir, 'plugin-data')
    const homeDir = path.join(rootDir, 'home')
    const wsDir = path.join(rootDir, 'workspace')
    const emptyWebDir = path.join(rootDir, 'empty-web')
    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    await fsp.mkdir(path.join(wsDir, 'docs', 'agents'), { recursive: true })
    await fsp.writeFile(path.join(wsDir, 'docs', 'agents', 'workspace.yaml'), 'name: e2e-write-refresh\n', 'utf8')
    await fsp.mkdir(path.join(wsDir, '.scratch'), { recursive: true })
    await fsp.mkdir(emptyWebDir, { recursive: true })
    await fsp.writeFile(path.join(wsDir, '.scratch', 'README.md'), '# E2E 写刷新工作区\n', 'utf8')

    const daemon = await startSidecarDaemon({
      pluginRoot: REPO_ROOT,
      dataDir,
      homeDir,
      webDir: emptyWebDir,
      standalone: true,
      installSignalHandlers: false,
      stdoutWrite: () => {},
      stderrWrite: () => {},
    })
    cleanupCallbacks.push(() => daemon.close())

    const discovery = JSON.parse(
      await fsp.readFile(path.join(dataDir, 'sidecar-ipc.json'), 'utf8'),
    ) as { port: number; token: string }

    const selMd = await daemon.services.workspace.selectBackend({ cwd: wsDir, backendId: 'markdown' })
    assert.equal(selMd.ok, true)
    assert.equal(selMd.data.backendId, 'markdown')

    const snap0 = await daemon.services.snapshot.read({ cwd: wsDir })
    assert.equal(snap0.ok, true)
    let lastRev = snap0.data.rev

    // 4a. IPC deck_map_plan_create 写入后立即刷新 SQLite，statusBarRead 与 snapshot.read 立即可见
    const mapCreateIpc = await ipcPost<{ structuredContent?: { status?: string } }>({
      port: discovery.port,
      token: discovery.token,
      route: IPC_ROUTES.deckExec,
      body: {
        tool: 'deck_map_plan_create',
        cwd: wsDir,
        args: {
          title: '全链路地图',
          effort: 'e2e-write',
          children: [{ key: 't1', title: '子任务一', kind: 'map-ticket', label: 'wayfinder:task' }],
          edges: [{ from: 't1', to: '@map', type: 'parent' }],
        },
      },
    })
    assert.equal(mapCreateIpc.ok, true)
    assert.equal(mapCreateIpc.data?.structuredContent?.status, 'ok')
    const snapAfterMap = await daemon.services.snapshot.read({ cwd: wsDir })
    assert.equal(snapAfterMap.ok, true)
    assert.ok(snapAfterMap.data.rev > lastRev, 'deck_map_plan_create 后应立即推进 rev')
    assert.equal(countsOfSnap(snapAfterMap)?.open, 2)
    lastRev = snapAfterMap.data.rev

    const barAfterMap = await ipcPost<{ counts: { ready: number; bugs: number } }>({
      port: discovery.port,
      token: discovery.token,
      route: IPC_ROUTES.statusBarRead,
      body: { cwd: wsDir },
    })
    assert.equal(barAfterMap.ok, true)
    assert.ok((barAfterMap.data?.counts.ready ?? 0) >= 1)

    // 4b. IPC deck_issue_create 与 deck_map_link 完成后各自立即刷新
    const issueCreateIpc = await ipcPost<{
      structuredContent?: { status?: string; data?: { ticket?: { key?: string }; key?: string } }
    }>({
      port: discovery.port,
      token: discovery.token,
      route: IPC_ROUTES.deckExec,
      body: {
        tool: 'deck_issue_create',
        cwd: wsDir,
        args: {
          title: '待关联独立任务',
          kind: 'issue',
          effort: 'e2e-write',
          labels: ['ready-for-agent'],
        },
      },
    })
    assert.equal(issueCreateIpc.ok, true)
    assert.equal(issueCreateIpc.data?.structuredContent?.status, 'ok')
    const standaloneKey = String(
      issueCreateIpc.data?.structuredContent?.data?.ticket?.key
      ?? issueCreateIpc.data?.structuredContent?.data?.key
      ?? '',
    )
    assert.ok(standaloneKey)
    const snapAfterIpcIssue = await daemon.services.snapshot.read({ cwd: wsDir })
    assert.equal(snapAfterIpcIssue.ok, true)
    assert.ok(snapAfterIpcIssue.data.rev > lastRev, 'deck_issue_create 后应立即推进 rev')
    assert.equal(countsOfSnap(snapAfterIpcIssue)?.open, 3)
    lastRev = snapAfterIpcIssue.data.rev

    const firstChildKey = String(snapAfterMap.data.snapshot.maps[0]?.tickets?.[0]?.key ?? '')
    assert.ok(firstChildKey)
    const linkIpc = await ipcPost<{ structuredContent?: { status?: string } }>({
      port: discovery.port,
      token: discovery.token,
      route: IPC_ROUTES.deckExec,
      body: {
        tool: 'deck_map_link',
        cwd: wsDir,
        args: {
          effort: 'e2e-write',
          key: standaloneKey,
          blockedBy: [firstChildKey],
        },
      },
    })
    assert.equal(linkIpc.ok, true)
    assert.ok(
      linkIpc.data?.structuredContent?.status === 'ok'
      || linkIpc.data?.structuredContent?.status === 'partial',
      `deck_map_link 应成功: ${JSON.stringify(linkIpc)}`,
    )
    const snapAfterLink = await daemon.services.snapshot.read({ cwd: wsDir })
    assert.equal(snapAfterLink.ok, true)
    assert.ok(snapAfterLink.data.rev > lastRev, 'deck_map_link 后应立即推进 rev')
    lastRev = snapAfterLink.data.rev

    // 4c. Web tickets.create -> 立即刷新（含 bug 计数变化）
    const svcCreate = await daemon.services.tickets.create({
      cwd: wsDir,
      title: 'Web 创建的缺陷单',
      kind: 'bug',
    })
    assert.equal(svcCreate.ok, true)
    const bugKey = svcCreate.data.key
    assert.ok(bugKey)

    const snapAfterSvcCreate = await daemon.services.snapshot.read({ cwd: wsDir })
    assert.equal(snapAfterSvcCreate.ok, true)
    assert.ok(snapAfterSvcCreate.data.rev > lastRev, 'tickets.create 后应立即推进 rev')
    assert.equal(countsOfSnap(snapAfterSvcCreate)?.open, 4)
    lastRev = snapAfterSvcCreate.data.rev

    const barAfterBug = await ipcPost<{ counts: { bugs: number } }>({
      port: discovery.port,
      token: discovery.token,
      route: IPC_ROUTES.statusBarRead,
      body: { cwd: wsDir },
    })
    assert.equal(barAfterBug.ok, true)
    assert.equal(barAfterBug.data?.counts.bugs, 1)

    // 4d. Web tickets.comments(add) -> 立即刷新
    const svcComment = await daemon.services.tickets.comments({
      cwd: wsDir,
      key: bugKey,
      action: 'add',
      body: '来自前端面板的实时评论',
    })
    assert.equal(svcComment.ok, true)
    const snapAfterComment = await daemon.services.snapshot.read({ cwd: wsDir })
    assert.equal(snapAfterComment.ok, true)
    assert.ok(snapAfterComment.data.rev > lastRev, 'tickets.comments(add) 后应立即推进 rev')
    lastRev = snapAfterComment.data.rev

    // 4e. Web tickets.patch 关闭 -> 再重开 -> 再由 IPC deck_issue_patch 关闭全盘全部工单至 open === 0
    const svcCloseBug = await daemon.services.tickets.patch({
      cwd: wsDir,
      key: bugKey,
      patch: { status: 'closed' },
    })
    assert.equal(svcCloseBug.ok, true)
    const snapAfterCloseBug = await daemon.services.snapshot.read({ cwd: wsDir })
    assert.equal(snapAfterCloseBug.ok, true)
    assert.ok(snapAfterCloseBug.data.rev > lastRev)
    assert.equal(countsOfSnap(snapAfterCloseBug)?.open, 3)
    assert.equal(countsOfSnap(snapAfterCloseBug)?.closed, 1)
    lastRev = snapAfterCloseBug.data.rev

    const svcCloseChild = await daemon.services.tickets.patch({
      cwd: wsDir,
      effort: 'e2e-write',
      key: firstChildKey,
      patch: { status: 'closed' },
    })
    assert.equal(svcCloseChild.ok, true)
    const snapAfterCloseChild = await daemon.services.snapshot.read({ cwd: wsDir })
    assert.equal(snapAfterCloseChild.ok, true)
    assert.ok(snapAfterCloseChild.data.rev > lastRev)
    assert.equal(countsOfSnap(snapAfterCloseChild)?.open, 2)
    lastRev = snapAfterCloseChild.data.rev

    const svcReopenChild = await daemon.services.tickets.patch({
      cwd: wsDir,
      effort: 'e2e-write',
      key: firstChildKey,
      patch: { status: 'open' },
    })
    assert.equal(svcReopenChild.ok, true, `svcReopenChild 应成功: ${JSON.stringify(svcReopenChild)}`)
    const snapAfterReopen = await daemon.services.snapshot.read({ cwd: wsDir })
    assert.equal(snapAfterReopen.ok, true)
    assert.ok(snapAfterReopen.data.rev > lastRev)
    assert.equal(countsOfSnap(snapAfterReopen)?.open, 3)
    lastRev = snapAfterReopen.data.rev

    // 通过 IPC deck_issue_patch 关闭剩余全部开放工单，验证最后一票关完后 SQLite 开放计数立刻归 0
    type SnapNode = { key: string; effortId?: string; state?: string; tickets?: Array<{ key: string; effortId?: string; state?: string }> }
    const openEntries = [
      ...(snapAfterReopen.data.snapshot.maps as SnapNode[])
        .filter((m) => String(m.state ?? '').toUpperCase() !== 'CLOSED')
        .map((m) => ({ key: m.key, effort: m.effortId || '' })),
      ...(snapAfterReopen.data.snapshot.maps as SnapNode[]).flatMap((m) =>
        (m.tickets ?? [])
          .filter((t) => String(t.state ?? '').toUpperCase() !== 'CLOSED')
          .map((t) => ({ key: t.key, effort: t.effortId || m.effortId || '' })),
      ),
      ...(snapAfterReopen.data.snapshot.issues as SnapNode[])
        .filter((i) => String(i.state ?? '').toUpperCase() !== 'CLOSED')
        .map((i) => ({ key: i.key, effort: i.effortId || '' })),
    ]
    const seenClose = new Set<string>()
    for (const item of openEntries) {
      const id = `${item.effort}\u0000${item.key}`
      if (seenClose.has(id)) continue
      seenClose.add(id)
      const closeIpc = await ipcPost({
        port: discovery.port,
        token: discovery.token,
        route: IPC_ROUTES.deckExec,
        body: {
          tool: 'deck_issue_patch',
          cwd: wsDir,
          args: {
            key: item.key,
            ...(item.effort ? { effort: item.effort } : {}),
            close: true,
          },
        },
      })
      assert.equal(closeIpc.ok, true)
    }

    const snapFinal = await daemon.services.snapshot.read({ cwd: wsDir })
    assert.equal(snapFinal.ok, true)
    assert.ok(snapFinal.data.rev > lastRev)
    assert.equal(countsOfSnap(snapFinal)?.open, 0, '全部工单关闭后 snapshot.read 应立刻看到 0 条 open')
    assert.equal(countsOfSnap(snapFinal)?.closed, 4)

    const barFinal = await ipcPost<{ counts: { ready: number; bugs: number; diagnostics: number } }>({
      port: discovery.port,
      token: discovery.token,
      route: IPC_ROUTES.statusBarRead,
      body: { cwd: wsDir },
    })
    assert.equal(barFinal.ok, true)
    assert.equal(barFinal.data?.counts.ready, 0)
    assert.equal(barFinal.data?.counts.bugs, 0)
    assert.equal(barFinal.data?.counts.diagnostics, 0)

    // 4f. 次生刷新异常隔离：handleRefresh 抛错时，tickets-service 写操作仍应返回 ok: true
    const refreshCalls: Array<Record<string, unknown>> = []
    const stubAssembly = {
      ...daemon.assembly,
      snapshotOps: {
        ...daemon.assembly.snapshotOps,
        handleRefresh: async (args: Record<string, unknown>) => {
          refreshCalls.push(args)
          throw new Error('simulated secondary refresh failure')
        },
      },
    } as SidecarAssembly
    const isolatedTickets = createSidecarServices(stubAssembly).tickets
    const createUnderRefreshErr = await isolatedTickets.create({
      cwd: wsDir,
      effort: 'e2e-write',
      kind: 'issue',
      title: '刷新失败也应落盘成功',
    })
    assert.equal(createUnderRefreshErr.ok, true, `createUnderRefreshErr: ${JSON.stringify(createUnderRefreshErr)}`)
    assert.equal(refreshCalls.length, 1)
    assert.deepEqual(refreshCalls[0], {
      cwd: wsDir,
      force: true,
      reason: 'write',
    })

    // 4g. 读类 IPC 工具（deck_issue_list）不应触发写刷新
    const snapBeforeReadIpc = await daemon.services.snapshot.read({ cwd: wsDir })
    assert.equal(snapBeforeReadIpc.ok, true)
    const revBeforeReadIpc = snapBeforeReadIpc.data.rev
    const listIpc = await ipcPost({
      port: discovery.port,
      token: discovery.token,
      route: IPC_ROUTES.deckExec,
      body: {
        tool: 'deck_issue_list',
        cwd: wsDir,
        args: { state: 'open' },
      },
    })
    assert.equal(listIpc.ok, true)
    const snapAfterReadIpc = await daemon.services.snapshot.read({ cwd: wsDir })
    assert.equal(snapAfterReadIpc.ok, true)
    assert.equal(snapAfterReadIpc.data.rev, revBeforeReadIpc)
  })
})
