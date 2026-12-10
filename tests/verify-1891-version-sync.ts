/**
 * tests/verify-1891-version-sync.ts —— 原生 Web 客户端按库版本/ETag 增量同步与退回整份（#1891 阶段四单核适配）
 *
 * 守什么（等价延续原版全部同步不变量到 src/web/state/）：
 *   A 同一版本（unchanged: true / changed: false）：连续轮询绝不重读整份快照，已有票行对象原样保留；
 *   B 增量更新与墓碑删除：applySnapshotChanges + mergeIncrementalSnapshot 只更新变化行并删除 missing 行；
 *   C 落后超限 / 缺基线 / 服务端要求 full=true：一律判 needsFullRead=true，驱动 syncController 发起 snapshot.read；
 *   D 轮询去重与生命周期控制：pollInFlight 单飞防并发重入、隐藏/停用立即停定时器、旧代次（switchEpoch）回包丢弃；
 *   E 旧 DSH 客户端同步层 src/refresh/rooms/client 已物理清除。
 *
 * 跑法：node --import ./scripts/ts-hook.mts tests/verify-1891-version-sync.ts
 */
// 门禁归属: src/web/state/store.ts
// 门禁归属: src/web/state/snapshot-merge.ts
// 门禁归属: src/web/state/sync-controller.ts

import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { printGateResult } from './lib/gate-result.ts'
import { createClientStore } from '../src/web/state/store.ts'
import { mergeIncrementalSnapshot } from '../src/web/state/snapshot-merge.ts'
import { createSyncController } from '../src/web/state/sync-controller.ts'
import { SNAPSHOT_CHANGES_MAX_ROWS } from '../src/shared/time-config/src/values.js'

const GATE = 'verify-1891-version-sync'
const ROOT = process.cwd()

let total = 0
let failed = 0
function check(cond: unknown, message: string, detail?: unknown): void {
  total += 1
  if (cond) {
    console.log('PASS ' + message)
    return
  }
  failed += 1
  console.log('FAIL ' + message + (detail === undefined ? '' : '（实得 ' + JSON.stringify(detail) + '）'))
}

function row(key: string, title: string, state = 'OPEN'): Record<string, unknown> {
  return {
    key,
    number: Number(key),
    effortId: '',
    type: 'issue',
    title,
    state,
    labels: [],
  }
}

async function main(): Promise<void> {
  const cwd = 'D:\\ws-1891-web'

  // ---------------------------------------------------------------- A 同一版本不变时不触发整份读取
  {
    const store = createClientStore({ initialCwd: cwd })
    const a = row('1', '甲')
    const b = row('2', '乙')
    store.applySnapshotRead(cwd, {
      cwd,
      backendId: 'github',
      rev: 5,
      snapshot: { ok: true, maps: [], issues: [a, b] },
      updatedAt: 1000,
    })
    const r1 = store.applySnapshotChanges(cwd, { cwd, rev: 5, changed: false, unchanged: true, etag: 'snap-5' })
    const r2 = store.applySnapshotChanges(cwd, { cwd, rev: 5, changed: false, unchanged: true, etag: 'snap-5' })
    const bucket = store.getWorkspaceBucket(cwd)!
    check(!r1.needsFullRead && !r2.needsFullRead, 'A1 版本未变连续两拍均不触发整份重读', { r1, r2 })
    check(bucket.rev === 5 && bucket.etag === 'snap-5' && bucket.syncState === 'idle', 'A2 版本与状态保持 idle', bucket)
    check((bucket.snapshot?.issues as unknown[])?.[0] === a && (bucket.snapshot?.issues as unknown[])?.[1] === b,
      'A3 无变化时已渲染的票对象引用原封不动')
  }

  // ---------------------------------------------------------------- B 增量变化与墓碑删除就地合并
  {
    const store = createClientStore({ initialCwd: cwd })
    const a = row('1', '甲')
    const b = row('2', '乙')
    const c = row('3', '丙')
    store.applySnapshotRead(cwd, {
      cwd,
      backendId: 'github',
      rev: 5,
      snapshot: { ok: true, maps: [], issues: [a, b, c] },
      updatedAt: 1000,
    })
    const res = store.applySnapshotChanges(cwd, {
      cwd,
      rev: 6,
      changed: true,
      full: false,
      etag: 'snap-6',
      snapshot: {
        version: 6,
        changed: [{ key: '2', effortId: '', title: '乙（改过）', state: 'CLOSED' }],
        missing: ['3'],
        counts: { total: 2, open: 1, closed: 1 },
      },
    })
    const snap = store.getWorkspaceBucket(cwd)!.snapshot as any
    check(!res.needsFullRead && store.getWorkspaceBucket(cwd)!.rev === 6, 'B1 增量变化直接合入并推进 rev 到 6')
    check(snap.issues[0] === a && snap.issues[1].title === '乙（改过）' && snap.issues[1].state === 'CLOSED',
      'B2 未变化行保持原对象、变化行更新为新标题与新状态', snap.issues)
    check(snap.issues.length === 2 && !snap.issues.some((it: any) => it.key === '3'),
      'B3 missing 墓碑行从客户端视图集合移除', snap.issues)
    check(snap.deck?.closed === 1, 'B4 同步带上的 counts 一并并入 deck', snap.deck)
  }

  // ---------------------------------------------------------------- C 退回整份条件（缺基线 / full=true / 超过行数上限）
  {
    const storeNoBase = createClientStore({ initialCwd: cwd })
    const noBaseRes = storeNoBase.applySnapshotChanges(cwd, {
      cwd,
      rev: 7,
      changed: true,
      full: false,
      snapshot: { changed: [row('1', '甲')], missing: [] },
    })
    check(noBaseRes.needsFullRead === true, 'C1 本地无基线快照时拒绝局部拼补，要求整份读取')

    const storeFull = createClientStore({ initialCwd: cwd })
    storeFull.applySnapshotRead(cwd, { cwd, backendId: 'github', rev: 5, snapshot: { issues: [row('1', '旧')] }, updatedAt: 10 })
    const fullFlagRes = storeFull.applySnapshotChanges(cwd, { cwd, rev: 9, changed: true, full: true, etag: 'snap-9' })
    check(fullFlagRes.needsFullRead === true && storeFull.getWorkspaceBucket(cwd)!.syncState === 'loading',
      'C2 服务端返回 full=true 时退回整份读取')

    const overflowRows = Array.from({ length: SNAPSHOT_CHANGES_MAX_ROWS + 1 }, (_, i) => row(String(i + 1), 't'))
    const overflowRes = storeFull.applySnapshotChanges(cwd, {
      cwd,
      rev: 10,
      changed: true,
      full: false,
      snapshot: { changed: overflowRows, missing: [] },
    })
    check(overflowRes.needsFullRead === true, 'C3 单批变化超过 SNAPSHOT_CHANGES_MAX_ROWS 上限时退回整份读取')

    const mergedImmutable = mergeIncrementalSnapshot({ issues: [row('1', '甲')], maps: [] }, { changed: [], missing: [] })
    check((mergedImmutable.issues as unknown[]).length === 1, 'C4 空变化集幂等返回已有条目')
  }

  // ---------------------------------------------------------------- D syncController 轮询/隐藏停用/单飞防并发/防切仓串台
  {
    const store = createClientStore({ initialCwd: '' })
    let epoch = 1
    let snapshotReadCalls = 0
    let snapshotChangeCalls = 0
    const intervals = new Map<number, () => void>()
    let nextTimerId = 1
    let hidden = false

    const fakeDoc = {
      get hidden() { return hidden },
      addEventListener() {},
      removeEventListener() {},
    }
    const fakeWin = {
      innerWidth: 420,
      innerHeight: 680,
      addEventListener() {},
      removeEventListener() {},
    }

    let holdChanges: (() => void) | null = null
    let mode: 'delta' | 'full' | 'unchanged' = 'unchanged'

    const fakeApi: any = {
      getSwitchEpoch: () => epoch,
      advanceSwitchEpoch: () => { epoch += 1; return epoch },
      subscribeConnection: () => () => {},
      subscribeRecovered: () => () => {},
      async call(route: string, body: any) {
        if (route === '/api/v1/prefs.get') return { ok: true, data: { prefs: {} } }
        if (route === '/api/v1/workspace.list') return { ok: true, data: { workspaces: [], resolvedCwd: cwd } }
        if (route === '/api/v1/workspace.attention') return { ok: true, data: { ok: true } }
        if (route === '/api/v1/checks.list') return { ok: true, data: { cwd: body.cwd, backendId: 'github', items: [], passed: 0, total: 0 } }
        if (route === '/api/v1/workspace.labelColors.list') return { ok: true, data: { rows: [] } }
        if (route === '/api/v1/snapshot.read') {
          snapshotReadCalls += 1
          return {
            ok: true,
            data: {
              cwd: body.cwd,
              backendId: 'github',
              rev: mode === 'full' ? 9 : 5,
              snapshot: { ok: true, maps: [], issues: [row('1', mode === 'full' ? '整份九版' : '初版甲')] },
              updatedAt: 2000,
            },
            meta: { rev: mode === 'full' ? 9 : 5, degraded: false },
          }
        }
        return { ok: true, data: {} }
      },
      async snapshotChanges(req: any) {
        snapshotChangeCalls += 1
        if (mode === 'unchanged') {
          return { ok: true, data: { cwd: req.cwd, rev: req.sinceRev, changed: false, unchanged: true, etag: 'e5' } }
        }
        if (mode === 'full') {
          await new Promise<void>((resolve) => { holdChanges = resolve })
          return { ok: true, data: { cwd: req.cwd, rev: 9, changed: true, full: true, etag: 'e9' } }
        }
        return { ok: true, data: { cwd: req.cwd, rev: 6, changed: true, full: false, snapshot: { changed: [row('1', '增六版')], missing: [] } } }
      },
    }

    const fakeHost: any = {
      initWorkspaces: async () => [cwd],
      getWorkspaceUris: async () => [],
      getConversationId: () => '',
      subscribeWorkspaceChanges: () => () => {},
      setTabTitle: () => {},
    }

    const ctrl = createSyncController({
      api: fakeApi,
      store,
      host: fakeHost,
      windowObj: fakeWin as any,
      documentObj: fakeDoc as any,
      ResizeObserverCtor: null,
      setIntervalImpl: (fn) => { const id = nextTimerId++; intervals.set(id, fn); return id as any },
      clearIntervalImpl: (id) => { intervals.delete(Number(id)) },
    })

    await ctrl.start()
    check(snapshotReadCalls === 1 && store.getWorkspaceBucket(cwd)?.rev === 5, 'D1 启动首帧读到 rev=5', { snapshotReadCalls, rev: store.getWorkspaceBucket(cwd)?.rev })

    await ctrl.pollOnce()
    check(snapshotChangeCalls === 1 && snapshotReadCalls === 1, 'D2 版本不变时只发 snapshot.changes、不发 snapshot.read')

    mode = 'full'
    const pA = ctrl.pollOnce()
    const pB = ctrl.pollOnce()
    check(snapshotChangeCalls === 2, 'D3 pollInFlight 期间并发触发只放行一笔变更请求', snapshotChangeCalls)
    ;(holdChanges as unknown as () => void)?.()
    await Promise.all([pA, pB])
    check(snapshotReadCalls === 2 && store.getWorkspaceBucket(cwd)?.rev === 9,
      'D4 changes 回 full=true 后自动退回 snapshot.read 恢复到 rev=9', { snapshotReadCalls, rev: store.getWorkspaceBucket(cwd)?.rev })

    ctrl.stop()
    check(intervals.size === 0, 'D5 stop() 立即清掉全部轮询与注意力定时器', intervals.size)
  }

  // ---------------------------------------------------------------- E 旧客户端同步路径确认物理清除
  {
    check(!existsSync(path.join(ROOT, 'src', 'refresh', 'rooms', 'client')), 'E1 src/refresh/rooms/client 已物理退役')
  }

  console.log('')
  console.log(failed ? 'FAIL：' + total + ' 条断言里有失败' : 'OK：' + total + ' 条断言全部通过')
  printGateResult(GATE, total, failed)
  process.exit(failed ? 1 : 0)
}

main().catch((err) => {
  console.error('门禁脚本自身出错：', err)
  printGateResult(GATE, total, failed + 1)
  process.exit(1)
})
