// tests/s02-store-and-log-summary.test.mts —— S02 store snapshotStats 持久化、切仓/重连陈旧代次守卫与有界脱敏 logSummary 测试。

import * as assert from 'node:assert/strict'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, describe, it } from 'node:test'

import type { SidecarAssembly } from '../src/server/assembly.js'
import { formatLocalLogDate } from '../src/server/services/log-summary-helper.js'
import { createSettingsLogsService } from '../src/server/services/settings-logs-service.js'
import { apiOk, type ApiResult, type WebHealthData, type WebRouteMap } from '../src/shared/api-contract/index.js'
import type { ConnectionStatus, WebApiClient } from '../src/web/api/client.js'
import type { SidecarHostBridge } from '../src/web/shell/sidecar-host.js'
import { createClientStore } from '../src/web/state/store.js'
import { createSyncController } from '../src/web/state/sync-controller.js'

const FAKE_GH_TOKEN = 'ghp_1234567890abcdef123456'
const FAKE_GL_TOKEN = 'glpat-abcdef1234567890abcd'
const FAKE_HEX_TOKEN = 'b'.repeat(64)

const cleanupFns: Array<() => Promise<void>> = []

after(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()
    if (fn) await fn().catch(() => {})
  }
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanupFns.push(async () => {
    await fsp.rm(dir, { recursive: true, force: true })
  })
  return dir
}

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function makeFakeAssembly(dataDir: string, cacheDir: string): SidecarAssembly {
  return {
    instanceId: 's02-test',
    startedAt: Date.now(),
    runtime: { nodeVersion: process.versions.node, electronVersion: null, sqliteAvailable: true },
    ports: {
      env: { pluginVersion: '2.0.0-test', pluginRoot: dataDir, dataDir, cacheDir },
      fs: {},
      process: { spawn: () => ({ done: Promise.resolve({ exitCode: 0 }) }) },
    },
    attention: { getActiveRoots: () => [] },
    hostAccess: { getGateStats: () => ({}) },
    platform: { openFolder: async () => ({ ok: true }) },
    settings: {
      handleGetSettings: async () => ({ ok: true, value: { version: 1 } }),
      handleSetSettings: async ({ patch }: { patch: Record<string, unknown> }) => ({ ok: true, value: patch }),
    },
    logger: {
      isEnabled: () => false,
      log: () => {},
      getSwitchState: async () => ({ effective: false, enabled: false }),
    },
  } as unknown as SidecarAssembly
}

function makeFakeHost(): SidecarHostBridge {
  return {
    initWorkspaces: async () => [],
    getConversationId: () => 'conv-s02',
    subscribeWorkspaceChanges: () => () => {},
    setTabTitle: () => {},
  } as unknown as SidecarHostBridge
}

function makeFakeApi(
  callImpl: (route: string, payload: unknown) => Promise<ApiResult<unknown>>,
  changesImpl?: (payload: unknown) => Promise<ApiResult<unknown>>,
): { api: WebApiClient; emitRecovered: () => void } {
  let epoch = 1
  const recoveredListeners = new Set<(health: WebHealthData) => void>()
  const api: WebApiClient = {
    call: (route, payload) => callImpl(route, payload) as Promise<ApiResult<WebRouteMap[typeof route]['res']>>,
    snapshotChanges: (payload) => (changesImpl ? changesImpl(payload) : callImpl('/api/v1/snapshot.changes', payload)) as Promise<ApiResult<WebRouteMap['/api/v1/snapshot.changes']['res']>>,
    probeHealth: async () => apiOk({
      pluginVersion: '2.0.0-test',
      instanceId: 's02',
      startedAt: 1,
      runtime: { nodeVersion: process.versions.node, electronVersion: null, sqliteAvailable: true },
    }),
    getSwitchEpoch: () => epoch,
    advanceSwitchEpoch: () => {
      epoch += 1
      return epoch
    },
    abortDomain: () => {},
    abortAll: () => {},
    getConnectionStatus: (): ConnectionStatus => 'connected',
    subscribeConnection: () => () => {},
    subscribeRecovered: (listener) => {
      recoveredListeners.add(listener)
      return () => { recoveredListeners.delete(listener) }
    },
    dispose: () => {},
  }
  return {
    api,
    emitRecovered: () => {
      const health: WebHealthData = {
        pluginVersion: '2.0.0-test',
        instanceId: 's02',
        startedAt: 1,
        runtime: { nodeVersion: process.versions.node, electronVersion: null, sqliteAvailable: true },
      }
      for (const fn of recoveredListeners) fn(health)
    },
  }
}

describe('S02 store snapshotStats 持久化、切仓/重连代次守卫与有界脱敏 logSummary', () => {
  it('1. store.ts 跨页签保留 snapshotStats、同 cwd 缺省不覆写旧值、带新值即时更新、多工作区严格隔离', () => {
    const store = createClientStore({ initialTab: 'checks' })
    const wsA = 'D:\\repo\\alpha'
    const wsB = 'D:\\repo\\beta'

    store.applyChecks(wsA, {
      cwd: wsA,
      backendId: 'markdown',
      items: [{ id: 's1', status: 'pass' }],
      passed: 1,
      total: 1,
      snapshotStats: { bytes: 4096, issueRows: 10, mode: 'writable', storageKind: 'local' },
    })

    // 切换页签后 snapshotStats 必须仍在 bucket.checks 中
    store.setActiveTab('board')
    store.setActiveTab('settings')
    store.setActiveTab('checks')
    assert.deepEqual(store.getWorkspaceBucket(wsA)?.checks?.snapshotStats, {
      bytes: 4096,
      issueRows: 10,
      mode: 'writable',
      storageKind: 'local',
    })

    // 同 cwd 新回包缺省或为空对象时，不覆写既有有效 snapshotStats
    store.applyChecks(wsA, {
      cwd: wsA,
      backendId: 'markdown',
      items: [{ id: 's1', status: 'pass' }, { id: 's2', status: 'fail' }],
      passed: 1,
      total: 2,
    })
    assert.equal(store.getWorkspaceBucket(wsA)?.checks?.total, 2)
    assert.deepEqual(store.getWorkspaceBucket(wsA)?.checks?.snapshotStats, {
      bytes: 4096,
      issueRows: 10,
      mode: 'writable',
      storageKind: 'local',
    })

    store.applyChecks(wsA, {
      cwd: wsA,
      backendId: 'markdown',
      items: [],
      passed: 0,
      total: 0,
      snapshotStats: {},
    })
    assert.equal(store.getWorkspaceBucket(wsA)?.checks?.snapshotStats?.issueRows, 10)

    // 切换到新工作区 wsB 时完全隔离，不串用 wsA 的 snapshotStats
    store.setActiveWorkspace(wsB, 'pinned', 2)
    store.applyChecks(wsB, {
      cwd: wsB,
      backendId: 'github',
      items: [{ id: 'g1', status: 'pass' }],
      passed: 1,
      total: 1,
    })
    assert.equal(store.getWorkspaceBucket(wsB)?.checks?.snapshotStats, undefined)

    // checks.run / checks.list 带新值时即时更新（且不影响另一工作区）
    store.applyChecks(wsA, {
      cwd: wsA,
      backendId: 'markdown',
      items: [{ id: 's1', status: 'pass' }],
      passed: 1,
      total: 1,
      snapshotStats: { bytes: 8192, issueRows: 25, mode: 'readonly', storageKind: 'local' },
    })
    assert.deepEqual(store.getWorkspaceBucket(wsA)?.checks?.snapshotStats, {
      bytes: 8192,
      issueRows: 25,
      mode: 'readonly',
      storageKind: 'local',
    })
    assert.equal(store.getWorkspaceBucket(wsB)?.checks?.snapshotStats, undefined)
  })

  it('2. sync-controller.ts 丢弃跨代次过期回包、同代次重连旧读与乱序宿主列表回包', async () => {
    const store = createClientStore({ initialTab: 'board' })
    const wsA = '/repo/alpha'
    const wsB = '/repo/beta'

    const snapCalls: Array<{ cwd: string; def: Deferred<ApiResult<unknown>> }> = []
    const changesCalls: Array<{ cwd: string; def: Deferred<ApiResult<unknown>> }> = []
    const listCalls: Array<Deferred<ApiResult<unknown>>> = []
    let autoResolveFirstList = true

    const { api, emitRecovered } = makeFakeApi(
      (route, payload) => {
        const rec = (payload ?? {}) as { cwd?: string }
        if (route === '/api/v1/snapshot.read') {
          const def = createDeferred<ApiResult<unknown>>()
          snapCalls.push({ cwd: rec.cwd ?? '', def })
          return def.promise
        }
        if (route === '/api/v1/checks.list') {
          return Promise.resolve(apiOk({ cwd: rec.cwd ?? '', backendId: 'markdown', items: [], passed: 0, total: 0 }))
        }
        if (route === '/api/v1/workspace.labelColors.list') {
          return Promise.resolve(apiOk({ cwd: rec.cwd ?? '', backendId: 'markdown', rows: [] }))
        }
        if (route === '/api/v1/workspace.attention') {
          return Promise.resolve(apiOk({ activeRoots: [], maxActiveRoots: 2 }))
        }
        if (route === '/api/v1/prefs.get') {
          return Promise.resolve(apiOk({ prefs: {} }))
        }
        if (route === '/api/v1/workspace.list') {
          if (autoResolveFirstList) {
            autoResolveFirstList = false
            return Promise.resolve(apiOk({ workspaces: [], resolvedCwd: null }))
          }
          const def = createDeferred<ApiResult<unknown>>()
          listCalls.push(def)
          return def.promise
        }
        return Promise.resolve(apiOk({}))
      },
      (payload) => {
        const rec = (payload ?? {}) as { cwd?: string }
        const def = createDeferred<ApiResult<unknown>>()
        changesCalls.push({ cwd: rec.cwd ?? '', def })
        return def.promise
      },
    )

    const sync = createSyncController({
      api,
      store,
      host: makeFakeHost(),
      windowObj: { innerWidth: 800, innerHeight: 600 },
      documentObj: { hidden: false, hasFocus: () => true },
      setIntervalImpl: () => 0 as unknown as ReturnType<typeof setInterval>,
      clearIntervalImpl: () => {},
    })
    await sync.start()

    // 2a. 快速切仓：wsA 的 snapshot.read 滞后返回，不得写入 wsA 或覆写活跃态 wsB
    const pA = sync.switchWorkspace(wsA, 'pinned')
    const pB = sync.switchWorkspace(wsB, 'pinned')
    snapCalls[1].def.resolve(apiOk({ cwd: wsB, backendId: 'markdown', rev: 5, snapshot: { issues: [{ key: 'B-1' }] }, updatedAt: 200 }))
    await pB
    snapCalls[0].def.resolve(apiOk({ cwd: wsA, backendId: 'markdown', rev: 1, snapshot: { issues: [{ key: 'A-stale' }] }, updatedAt: 100 }))
    await pA
    assert.equal(store.getWorkspaceBucket(wsA)?.snapshot, null)
    assert.equal(store.getWorkspaceBucket(wsB)?.rev, 5)

    // 2b. 同代次重连并发读：emitRecovered 启动新读后，旧读即使先发起后返回也必须被丢弃
    const pRefresh = sync.refreshCurrent(false)
    // refreshCurrent 先 await snapshot.refresh（微任务），让出事件循环确保旧读先进入 readFullWorkspace
    await new Promise((r) => setTimeout(r, 0))
    const olderSnap = snapCalls[snapCalls.length - 1]
    emitRecovered()
    const newerSnap = snapCalls[snapCalls.length - 1]
    assert.ok(olderSnap && newerSnap && olderSnap !== newerSnap, '应并发产生旧读与重连新读')
    newerSnap.def.resolve(apiOk({ cwd: wsB, backendId: 'markdown', rev: 9, snapshot: { issues: [{ key: 'B-9' }] }, updatedAt: 900 }))
    olderSnap.def.resolve(apiOk({ cwd: wsB, backendId: 'markdown', rev: 6, snapshot: { issues: [{ key: 'B-6-stale' }] }, updatedAt: 600 }))
    await pRefresh
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(store.getWorkspaceBucket(wsB)?.rev, 9, '同代次重连新读不得被滞后的旧读覆写')

    // 2c. 慢轮询不跨代次阻塞：wsB 轮询未返回时切到 wsA，wsA 轮询应立即发起且 wsB 滞后回包被丢弃
    const pollB = sync.pollOnce()
    assert.equal(changesCalls.length, 1)
    const pA2 = sync.switchWorkspace(wsA, 'pinned')
    const latestA = snapCalls[snapCalls.length - 1]
    latestA.def.resolve(apiOk({ cwd: wsA, backendId: 'markdown', rev: 3, snapshot: { issues: [] }, updatedAt: 300 }))
    await pA2
    const pollA = sync.pollOnce()
    assert.equal(changesCalls.length, 2, '切仓后新代次轮询不得被旧代次 pollInFlight 阻塞')
    changesCalls[1].def.resolve(apiOk({ cwd: wsA, rev: 4, changed: false, unchanged: true }))
    await pollA
    changesCalls[0].def.resolve(apiOk({ cwd: wsB, rev: 99, changed: false, unchanged: true }))
    await pollB
    assert.equal(store.getWorkspaceBucket(wsA)?.rev, 4)
    assert.equal(store.getWorkspaceBucket(wsB)?.rev, 9, '旧代次滞后轮询回包不得推进旧工作区 rev')

    // 2d. 宿主列表在显式切仓后晚到时，不得把 activeCwd 拉回旧宿主工作区
    const syncList = sync.syncToHostWorkspace()
    const pB2 = sync.switchWorkspace(wsB, 'pinned')
    const latestB = snapCalls[snapCalls.length - 1]
    latestB.def.resolve(apiOk({ cwd: wsB, backendId: 'markdown', rev: 10, snapshot: { issues: [] }, updatedAt: 1000 }))
    await pB2
    listCalls[listCalls.length - 1].resolve(apiOk({
      workspaces: [{ cwd: wsA, name: 'alpha', backendId: 'markdown', active: true }],
      resolvedCwd: wsA,
    }))
    await syncList
    assert.equal(store.getState().view.activeCwd, wsB, '过期 workspace.list 回包不得将用户拉回旧工作区')
    sync.stop()
  })

  it('3. logSummary 正常统计、回落 logs 目录、坏行跳过、大文件有界截断、零凭据/路径泄露、缺文件静默省略', async () => {
    const dataDir = await makeTempDir('msd-s02-data-')
    const cacheDir = path.join(dataDir, 'cache')
    const today = formatLocalLogDate()

    // 3a. 无当日日志文件时静默省略 logSummary
    const svc = createSettingsLogsService(makeFakeAssembly(dataDir, cacheDir))
    const emptyRes = await svc.logsStatus()
    assert.equal(emptyRes.ok, true)
    assert.equal(emptyRes.data.logSummary, undefined)

    // 3b. 回落读取 <cacheDir>/logs/YYYY-MM-DD.log + 正常统计 + 坏行跳过 + 零凭据/路径/正文泄露
    const fallbackDir = path.join(cacheDir, 'logs')
    await fsp.mkdir(fallbackDir, { recursive: true })
    const lines = [
      JSON.stringify({ v: 3, ts: 1000, level: 'info', event: 'chain.flow', fields: { detail: `Bearer ${FAKE_GH_TOKEN}`, path: 'C:\\Users\\alice\\secret' } }),
      JSON.stringify({ v: 3, ts: 1100, level: 'info', event: 'chain.flow', fields: { token: FAKE_HEX_TOKEN } }),
      JSON.stringify({ v: 3, ts: 1200, level: 'warn', event: 'read.degraded', fields: { msg: `glpat=${FAKE_GL_TOKEN}` } }),
      JSON.stringify({ v: 3, ts: 1500, level: 'warn', event: 'read.degraded', fields: { msg: '/home/bob/.ssh/id_rsa' } }),
      JSON.stringify({ v: 3, ts: 1600, level: 'error', event: 'host.call.fail', fields: { msg: 'password=super-secret' } }),
      // 危险事件名必须被清洗丢弃，不得进入 topEvents
      JSON.stringify({ v: 3, ts: 1700, level: 'error', event: FAKE_GH_TOKEN }),
      JSON.stringify({ v: 3, ts: 1750, level: 'error', event: FAKE_GL_TOKEN }),
      JSON.stringify({ v: 3, ts: 1800, level: 'error', event: FAKE_HEX_TOKEN }),
      JSON.stringify({ v: 3, ts: 1850, level: 'warn', event: '../etc/passwd' }),
      JSON.stringify({ v: 3, ts: 1900, level: 'warn', event: 'C:\\Users\\alice\\a.log' }),
      // 坏行与非对象行必须跳过
      '{broken json',
      '[1,2,3]',
      'not-json-at-all',
    ]
    await fsp.writeFile(path.join(fallbackDir, `${today}.log`), `${lines.join('\n')}\n`, 'utf8')

    const statusRes = await svc.logsStatus()
    assert.equal(statusRes.ok, true)
    assert.ok(statusRes.data.logSummary)
    assert.equal(statusRes.data.logSummary.date, today)
    assert.equal(statusRes.data.logSummary.totalLines, 10)
    assert.deepEqual(statusRes.data.logSummary.counts, { info: 2, warn: 4, error: 4 })
    assert.equal(statusRes.data.logSummary.latestWarnTs, 1900)
    assert.equal(statusRes.data.logSummary.latestErrorTs, 1800)
    assert.equal(statusRes.data.logSummary.truncated, undefined)
    assert.deepEqual(statusRes.data.logSummary.topEvents, [
      { event: 'chain.flow', count: 2 },
      { event: 'read.degraded', count: 2 },
      { event: 'host.call.fail', count: 1 },
    ])
    const serialized = JSON.stringify(statusRes.data.logSummary)
    for (const secret of [FAKE_GH_TOKEN, FAKE_GL_TOKEN, FAKE_HEX_TOKEN, 'super-secret', 'alice', 'bob', 'passwd']) {
      assert.equal(serialized.includes(secret), false, `logSummary 不得泄露 ${secret}`)
    }

    // 3c. logs-wf 优先于 logs 且大文件触发有界尾部截断（truncated: true）
    const wfDir = path.join(cacheDir, 'logs-wf')
    await fsp.mkdir(wfDir, { recursive: true })
    const oldLines = Array.from({ length: 80 }, (_, idx) => JSON.stringify({
      v: 3,
      ts: 100 + idx,
      level: 'info',
      event: 'old.filler',
      fields: { pad: 'x'.repeat(60) },
    }))
    const tailLine = JSON.stringify({ v: 3, ts: 9999, level: 'error', event: 'tail.boom', fields: { token: FAKE_GH_TOKEN } })
    await fsp.writeFile(path.join(wfDir, `${today}.log`), `${[...oldLines, tailLine].join('\n')}\n`, 'utf8')

    const boundedSvc = createSettingsLogsService(makeFakeAssembly(dataDir, cacheDir), { maxSummaryBytes: 1500 })
    const boundedRes = await boundedSvc.logsStatus()
    assert.equal(boundedRes.ok, true)
    assert.ok(boundedRes.data.logSummary)
    assert.equal(boundedRes.data.logSummary.truncated, true)
    assert.ok(boundedRes.data.logSummary.totalLines < oldLines.length + 1, '超大文件应仅统计有界尾部')
    assert.equal(boundedRes.data.logSummary.latestErrorTs, 9999)
    assert.ok(boundedRes.data.logSummary.topEvents.some((e) => e.event === 'tail.boom'))
    assert.equal(JSON.stringify(boundedRes.data.logSummary).includes(FAKE_GH_TOKEN), false)
  })
})
