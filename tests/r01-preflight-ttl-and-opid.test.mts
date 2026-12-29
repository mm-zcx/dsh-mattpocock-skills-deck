/**
 * tests/r01-preflight-ttl-and-opid.test.mts — R01 预检默认 TTL 60 秒与 opId 串联回归单测。
 *
 * 覆盖四件事：
 * 1. DEFAULT_PREFLIGHT_COALESCE_TTL_MS 为 60_000ms，连续 25s/55s 间隔复用缓存，≥60s 失效，force 绕过且失败不缓存；
 * 2. detectionService.detect 为自动识别（registry.select）与惰性预检（tracker.preflight）补齐或透传同一非空 opId；
 * 3. probeChainEnv 优先沿用会话 opId，缺省或空串时按探针生成/透传单一非空 opId（含 force 路径）；
 * 4. createMapTickets 复用上游 opId 或入口生成，且时钟抛错时兜底为非空 `op-<序号>`。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_PREFLIGHT_COALESCE_TTL_MS,
  clearPreflightCoalesceCache,
  preflightCacheKey,
  runPreflightCoalesced,
} from '../src/tracker/kernel/preflight.js'
import { createDetectionService } from '../src/tracker/detection/detectionService.js'
import { probeChainEnv } from '../src/refresh/rooms/host/chain-env-map.js'
import { createMapTickets } from '../src/host/mapTickets.js'

test('DEFAULT_PREFLIGHT_COALESCE_TTL_MS 为 60 秒且默认缓存覆盖 20–55 秒连续操作', async () => {
  assert.equal(DEFAULT_PREFLIGHT_COALESCE_TTL_MS, 60_000)

  const scope = {}
  clearPreflightCoalesceCache(undefined, scope)
  const key = preflightCacheKey('github', 'D:/Code/Demo', 'org/repo')
  let nowMs = 1_000_000
  let calls = 0
  const work = async () => {
    calls += 1
    return { ok: true as const, n: calls }
  }

  const r1 = await runPreflightCoalesced(key, work, { scope, now: () => nowMs })
  assert.equal(r1.n, 1)
  assert.equal(calls, 1)

  // 模拟连续写票耗时 25 秒：旧 10s TTL 必然失效，新 60s TTL 应直接命中。
  nowMs += 25_000
  const r2 = await runPreflightCoalesced(key, work, { scope, now: () => nowMs })
  assert.equal(r2.n, 1)
  assert.equal(calls, 1)

  // 再过 30 秒（累计 55s < 60s）仍应命中。
  nowMs += 30_000
  const r3 = await runPreflightCoalesced(key, work, { scope, now: () => nowMs })
  assert.equal(r3.n, 1)
  assert.equal(calls, 1)

  // 强制重查必须绕过缓存，并刷新通过时间戳。
  const rForce = await runPreflightCoalesced(key, work, { scope, now: () => nowMs, force: true })
  assert.equal(rForce.n, 2)
  assert.equal(calls, 2)

  // 距离强制刷新过去 59.999 秒仍命中，达到 60 秒整则过期重探。
  nowMs += 59_999
  const rStillFresh = await runPreflightCoalesced(key, work, { scope, now: () => nowMs })
  assert.equal(rStillFresh.n, 2)
  assert.equal(calls, 2)

  nowMs += 1
  const rExpired = await runPreflightCoalesced(key, work, { scope, now: () => nowMs })
  assert.equal(rExpired.n, 3)
  assert.equal(calls, 3)

  // 失败结果永不入缓存。
  const failKey = preflightCacheKey('github', 'D:/Code/DemoFail', 'org/fail')
  let failCalls = 0
  const failWork = async () => {
    failCalls += 1
    return failCalls === 1 ? { ok: false as const } : { ok: true as const }
  }
  const f1 = await runPreflightCoalesced(failKey, failWork, { scope, now: () => nowMs })
  const f2 = await runPreflightCoalesced(failKey, failWork, { scope, now: () => nowMs })
  assert.equal(f1.ok, false)
  assert.equal(f2.ok, true)
  assert.equal(failCalls, 2)
})

test('detectionService.detect 为 select 与 preflight 透传/生成非空 opId', async () => {
  const selectOpIds: string[] = []
  const preflightOpIds: string[] = []
  const platform = { fs: null, path: { join: (a: string, b: string) => a + '/' + b } }
  const ref = { backend: 'github', refId: 'org/repo', name: 'org/repo', url: '' }
  const registry = {
    has: (id: string) => id === 'github',
    describe: () => ref,
    select: async (_h: unknown, ctx: unknown) => {
      selectOpIds.push(String((ctx as { opId?: unknown } | null)?.opId || ''))
      return { backendId: 'github', source: 'auto', ref }
    },
    get: (id: string) => id === 'github'
      ? {
          preflight: async (_h: unknown, ctx: unknown) => {
            preflightOpIds.push(String((ctx as { opId?: unknown } | null)?.opId || ''))
            return { ok: true }
          },
        }
      : null,
  }
  const decideBackend = Object.assign(
    async (_cwd: string, opts: Record<string, unknown>) => {
      const auto = opts.autodetect as ((h: unknown, c: unknown) => Promise<unknown>) | undefined
      if (auto) await auto({ cwd: 'D:/Code/DetOpId' }, { caller: 'detection-service' })
      return { origin: 'auto', backendId: 'github', canWrite: true }
    },
    {
      selectionFromOutlet: () => ({ backendId: 'github', source: 'auto' as const, ref }),
    },
  )

  const svc = createDetectionService({
    registry,
    getPlatform: async () => platform,
    decideBackend,
  })

  // 未传 opId 时应自动生成非空编号，且 select 与 preflight 收到同一编号。
  await svc.detect({ cwd: 'D:/Code/DetOpId' }, { force: true, skipSkillProbes: true })
  assert.equal(selectOpIds.length, 1)
  assert.equal(preflightOpIds.length, 1)
  assert.ok(selectOpIds[0].length > 0, 'select 收到非空 opId')
  assert.equal(selectOpIds[0], preflightOpIds[0], '同一趟 detect 的 select 与 preflight 共用同一 opId')

  // 显式传入 opts.opId 时应原样透传（去首尾空白）。
  await svc.detect({ cwd: 'D:/Code/DetOpId' }, { force: true, skipSkillProbes: true, opId: '  req-det-42  ' })
  assert.equal(selectOpIds[1], 'req-det-42')
  assert.equal(preflightOpIds[1], 'req-det-42')
})

test('probeChainEnv 保留会话 opId，缺失或空串时按探针兜底生成非空 opId', async () => {
  // 分支 A：会话未带 opId（或为空串），probeChainEnv 应按探针惰性生成同一非空 opId。
  const seenMissing: Array<{ fn: string; opId: string; force?: boolean }> = []
  const probeMissing = probeChainEnv(
    {
      getRepoKey: async () => ({ owner: 'acme', name: 'demo' }),
      openSession: async () => ({
        ok: true,
        backendId: 'github',
        call: async (fn) => fn(
          {
            preflight: async (_h, ctx) => {
              const c = ctx as { opId?: string; force?: boolean }
              seenMissing.push({ fn: 'preflight', opId: String(c.opId || ''), force: c.force })
              return { ok: true }
            },
            getCurrentUser: async (_r, ctx) => {
              const c = ctx as { opId?: string }
              seenMissing.push({ fn: 'viewer', opId: String(c.opId || '') })
              return { ok: true, data: { login: 'alice' } }
            },
          },
          { opId: '   ', platform: {} },
        ),
      }),
    },
    'D:/Code/ChainEmptyOp',
    { backendId: 'github', force: true },
  )
  await probeMissing.preflightOnce()
  await probeMissing.viewer()
  assert.equal(seenMissing.length, 2)
  assert.ok(seenMissing[0].opId.length > 0, 'preflight 收到兜底非空 opId')
  assert.equal(seenMissing[0].opId, seenMissing[1].opId, '同一探针内 preflight 与 viewer 共用兜底 opId')
  assert.equal(seenMissing[0].force, true, 'force 标记与 opId 同时保留')

  // 分支 B：会话已经带了非空 opId，应原样沿用，不得覆盖。
  const seenCarried: string[] = []
  const probeCarried = probeChainEnv(
    {
      getRepoKey: async () => ({ owner: 'acme', name: 'demo' }),
      openSession: async () => ({
        ok: true,
        backendId: 'github',
        call: async (fn) => fn(
          {
            preflight: async (_h, ctx) => {
              seenCarried.push(String((ctx as { opId?: string }).opId || ''))
              return { ok: true }
            },
            getCurrentUser: async () => ({ ok: true, data: { login: 'bob' } }),
          },
          { opId: 'sess-op-99', platform: {} },
        ),
      }),
    },
    'D:/Code/ChainCarryOp',
    { backendId: 'github', opId: 'caller-op-ignored' },
  )
  await probeCarried.preflightOnce()
  assert.deepEqual(seenCarried, ['sess-op-99'])

  // 分支 C：会话未带 opId 且调用方显式传了 opts.opId，应使用 opts.opId。
  const seenCaller: string[] = []
  const probeCaller = probeChainEnv(
    {
      getRepoKey: async () => ({ owner: 'acme', name: 'demo' }),
      openSession: async () => ({
        ok: true,
        backendId: 'github',
        call: async (fn) => fn(
          {
            preflight: async (_h, ctx) => {
              seenCaller.push(String((ctx as { opId?: string }).opId || ''))
              return { ok: true }
            },
            getCurrentUser: async () => ({ ok: true, data: { login: 'carol' } }),
          },
          { platform: {} },
        ),
      }),
    },
    'D:/Code/ChainCallerOp',
    { backendId: 'github', opId: '  caller-op-77  ' },
  )
  await probeCaller.preflightOnce()
  assert.deepEqual(seenCaller, ['caller-op-77'])
})

test('createMapTickets 透传上游 opId 并在时钟异常时兜底非空 opId', async () => {
  const roomOpIds: string[] = []
  const hostOpIds: string[] = []
  const origDateNow = Date.now
  const handler = createMapTickets({
    canonicalKey: async (c: string) => c,
    selectEarly: async () => ({ backendId: 'github' }),
    isComposerSelection: () => false,
    getTrackerRegistry: async () => ({
      describe: () => ({ backend: 'github', refId: 'org/repo', name: 'org/repo', url: '' }),
      get: () => ({
        listSubIssues: async (_ref: unknown, _key: string, _opts: unknown, ctx: { opId?: string }) => {
          roomOpIds.push(String(ctx.opId || ''))
          return { ok: true, data: { items: [], total: 0, fetched: 0, capped: false, missing: 0 } }
        },
      }),
    }),
    getPlatform: async () => ({}),
    ctx: { get: () => null },
    DEFAULT_CWD: 'D:/Code/MapOp',
    logCtx: {
      isEnabled: () => true,
      fire: (_lvl: string, event: string, fields: Record<string, unknown>) => {
        if (event === 'host.call') hostOpIds.push(String(fields.opId || ''))
      },
    },
    groupTickets: () => ({ total: 0, open: 0, closed: 0, frontier: 0, claimed: 0, blocked: 0, levels: [], levelOf: {} }),
    getMapBody: async () => null,
    detectionExec: async () => ({}),
  })

  // 上游传入 args.opId 时，宿主行与房间行共用该编号。
  await handler.handleMapTickets({ cwd: 'D:/Code/MapOp', key: '1', opId: '  map-op-55  ' })
  assert.deepEqual(roomOpIds, ['map-op-55'])
  assert.deepEqual(hostOpIds, ['map-op-55'])

  // 模拟 newOpId() 读取 Date.now 抛错（第 1 次调用为外层 t0 计时）：兜底仍为非空 `op-<序号>`，且宿主行与房间行一致。
  let nowCalls = 0
  Date.now = () => {
    nowCalls += 1
    if (nowCalls === 2) throw new Error('clock-broken')
    return origDateNow()
  }
  try {
    await handler.handleMapTickets({ cwd: 'D:/Code/MapOp', key: '2' })
  } finally {
    Date.now = origDateNow
  }
  assert.equal(roomOpIds.length, 2)
  assert.match(roomOpIds[1], /^op-[0-9a-z]+$/)
  assert.equal(roomOpIds[1], hostOpIds[1])
})
