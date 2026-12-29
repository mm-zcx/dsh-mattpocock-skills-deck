/**
 * tests/s01-log-telemetry-hardening.test.mts — 第二期 S01 日志遥测与预检安全加固回归测试。
 *
 * 覆盖范围：
 * 1. createDeckExec 失败分支的 errorKind 分类（notfound / timeout / validation / missing-dep / throw / unsupported）；
 * 2. host.call.fail 脱敏约束：只记白名单字段、cwd 仅落 8 位散列、异常 opId 不入日志、绝不泄露路径/标题/凭据原文；
 * 3. preflightCacheKey 规范化（Windows 盘符、斜杠、大小写、refId 首尾斜杠与 .git 后缀）；
 * 4. runPreflightCoalesced 单飞合并、60 秒 TTL 复用、force 绕过、失败/抛错不缓存与分层清理；
 * 5. probeChainEnv 用已开出会话的 backendId 对齐 preflightCacheKey，并向 session.preflight 透传 refId 与 opId。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createDeckExec } from '../src/deck/registration/host-delegate.js'
import {
  DEFAULT_PREFLIGHT_COALESCE_TTL_MS,
  clearPreflightCoalesceCache,
  getPreflightCoalesceStats,
  preflightCacheKey,
  runPreflightCoalesced,
} from '../src/tracker/kernel/preflight.js'
import { probeChainEnv } from '../src/refresh/rooms/host/chain-env-map.js'

const ALLOWED_FAIL_KEYS = new Set([
  'method',
  'kind',
  'errorHash',
  'pluginId',
  'errorKind',
  'opId',
  'cwdHash',
])

type LogRow = { level: string; event: string; fields: Record<string, unknown> }

function makeStubTable(runFn: (exec: unknown, args: unknown) => Promise<unknown>) {
  return {
    tools: {
      deck_issue_get: { run: runFn },
      deck_context: { run: runFn },
    },
  }
}

test('createDeckExec 将 not-found/bad-args、超时、校验、缺表与抛错准确映射为白名单 errorKind', async () => {
  const rows: LogRow[] = []
  const logCtx = {
    fire: (level: string, event: string, fields: Record<string, unknown>) => {
      rows.push({ level, event, fields })
    },
  }

  // 1. 历史最高频：receipt-reason 把 not-found 映成 bad-args（04611e46），errorKind 必须识别为 notfound。
  const notFoundPhone = createDeckExec({
    getTable: async () =>
      makeStubTable(async () => ({
        status: 'unsupported',
        reason: 'bad-args',
        text: '票没找到 /secret/title',
        data: { error: { kind: 'not-found', message: '404 ghp_secretTokenValue123456' } },
      })),
    logCtx,
  })
  await notFoundPhone.handleDeckExec({
    tool: 'deck_issue_get',
    args: { key: '999' },
    session: { cwd: 'D:\\Secret\\Workspace' },
    opId: 'op-s01-1',
  })

  // 2. 参数校验错误：保持 errorKind = validation。
  await notFoundPhone.handleDeckExec({
    tool: 'deck_issue_get',
    args: 'not-an-object',
    session: { cwd: 'D:\\Secret\\Workspace' },
    opId: 'op-s01-2',
  })

  // 3. 缺表：errorKind = missing-dep。
  const noTablePhone = createDeckExec({ getTable: async () => null, logCtx })
  await noTablePhone.handleDeckExec({
    tool: 'deck_context',
    args: {},
    session: { cwd: 'D:\\Secret\\Workspace' },
    opId: 'op-s01-3',
  })

  // 4. 抛出超时异常：errorKind = timeout；普通异常：errorKind = throw。
  const timeoutThrowPhone = createDeckExec({
    getTable: async () =>
      makeStubTable(async () => {
        throw new Error('request timed out for D:\\Secret\\Workspace ghp_leakedSecret')
      }),
    logCtx,
  })
  await timeoutThrowPhone.handleDeckExec({
    tool: 'deck_context',
    args: {},
    session: { cwd: 'D:\\Secret\\Workspace' },
    opId: 'op-s01-4',
  })

  const genericThrowPhone = createDeckExec({
    getTable: async () =>
      makeStubTable(async () => {
        throw new Error('boom D:\\Secret\\Workspace')
      }),
    logCtx,
  })
  await genericThrowPhone.handleDeckExec({
    tool: 'deck_context',
    args: {},
    session: { cwd: 'D:\\Secret\\Workspace' },
    opId: 'bad op id with /slash/and/spaces',
  })

  // 5. 工具回包为 timeout / rate-limit 等受控枚举：准确透传且不泄露原文。
  const dataTimeoutPhone = createDeckExec({
    getTable: async () =>
      makeStubTable(async () => ({
        status: 'unsupported',
        reason: 'backend-timeout',
        text: '超时',
        data: { error: { kind: 'timeout' } },
      })),
    logCtx,
  })
  await dataTimeoutPhone.handleDeckExec({
    tool: 'deck_issue_get',
    args: { key: '1' },
    session: { cwd: 'D:\\Secret\\Workspace' },
  })

  const badReplyPhone = createDeckExec({
    getTable: async () => makeStubTable(async () => ({ invalid: true })),
    logCtx,
  })
  await badReplyPhone.handleDeckExec({
    tool: 'deck_context',
    args: {},
    session: { cwd: 'D:\\Secret\\Workspace' },
  })

  const rateLimitPhone = createDeckExec({
    getTable: async () =>
      makeStubTable(async () => ({
        status: 'unsupported',
        reason: 'over-cap',
        text: '触发限流',
        data: { error: { kind: 'rate-limit' } },
      })),
    logCtx,
  })
  await rateLimitPhone.handleDeckExec({
    tool: 'deck_context',
    args: {},
    session: { cwd: 'D:\\Secret\\Workspace' },
  })

  const fails = rows.filter((r) => r.event === 'host.call.fail')
  assert.equal(fails.length, 8)
  assert.deepEqual(
    fails.map((f) => f.fields.errorKind),
    ['notfound', 'validation', 'missing-dep', 'timeout', 'throw', 'timeout', 'throw', 'validation'],
  )
  // 历史散列语义保持不变（bad-args -> 04611e46）。
  assert.equal(fails[0].fields.errorHash, '04611e46')
  // 安全 opId 保留，含路径/空格的异常 opId 被丢弃。
  assert.equal(fails[0].fields.opId, 'op-s01-1')
  assert.equal('opId' in fails[4].fields, false)
  // 全部失败行仅含白名单键，cwd 仅记 8 位散列，且绝不含路径/标题/凭据原文。
  for (const row of fails) {
    assert.equal(row.level, 'warn')
    for (const k of Object.keys(row.fields)) {
      assert.ok(ALLOWED_FAIL_KEYS.has(k), `非白名单字段: ${k}`)
    }
    assert.match(String(row.fields.cwdHash || ''), /^[0-9a-f]{8}$/)
    const serialized = JSON.stringify(row.fields)
    assert.ok(!serialized.includes('Secret'), `泄露敏感路径或标题: ${serialized}`)
    assert.ok(!serialized.includes('ghp_'), `泄露令牌原文: ${serialized}`)
  }
})

test('preflightCacheKey 规范化 refId 形态且分层缓存清理生效', async () => {
  const k1 = preflightCacheKey('Gitea', 'D:\\Code\\Repo\\', '/Org/Demo.git/')
  const k2 = preflightCacheKey('gitea', 'd:/code/repo', 'org/demo')
  const k3 = preflightCacheKey('gitea', 'd:/code/repo', 'Org\\Demo')
  assert.equal(k1, k2)
  assert.equal(k2, k3)

  const kEmpty = preflightCacheKey('gitea', 'd:/code/repo', '')
  assert.notEqual(k1, kEmpty, '无 refId 与有 refId 必须隔离，防止跳过第三关的结果冒充全关通过')

  const scope = {}
  clearPreflightCoalesceCache(undefined, scope)
  let runs = 0
  const work = async () => {
    runs += 1
    return { ok: true as const, n: runs }
  }

  // 并发单飞（同键同时发起 3 次只执行 1 次）。
  const [a, b, c] = await Promise.all([
    runPreflightCoalesced(k1, work, { scope, layer: 'caller' }),
    runPreflightCoalesced(k1, work, { scope, layer: 'caller' }),
    runPreflightCoalesced(k1, work, { scope, layer: 'caller' }),
  ])
  assert.equal(runs, 1)
  assert.equal(a.n, 1)
  assert.equal(b.n, 1)
  assert.equal(c.n, 1)
  assert.equal(getPreflightCoalesceStats(scope).cached, 1)

  // 用无前缀键清理时，caller/room 分层条目也必须被清掉。
  clearPreflightCoalesceCache(k1, scope)
  assert.equal(getPreflightCoalesceStats(scope).cached, 0)

  const rAfterClear = await runPreflightCoalesced(k1, work, { scope, layer: 'caller' })
  assert.equal(runs, 2)
  assert.equal(rAfterClear.n, 2)

  // force 绕过 60 秒 TTL 缓存；失败与抛错不入缓存。
  let nowMs = 5_000_000
  assert.equal(DEFAULT_PREFLIGHT_COALESCE_TTL_MS, 60_000)
  const rForce = await runPreflightCoalesced(k1, work, { scope, layer: 'caller', force: true, now: () => nowMs })
  assert.equal(runs, 3)
  assert.equal(rForce.n, 3)

  nowMs += 59_000
  const rHit = await runPreflightCoalesced(k1, work, { scope, layer: 'caller', now: () => nowMs })
  assert.equal(runs, 3)
  assert.equal(rHit.n, 3)

  const failKey = preflightCacheKey('gitea', 'd:/code/fail', 'org/fail')
  let failAttempts = 0
  await assert.rejects(
    runPreflightCoalesced(
      failKey,
      async () => {
        failAttempts += 1
        throw new Error('network down')
      },
      { scope, layer: 'caller' },
    ),
  )
  const failRes = await runPreflightCoalesced(
    failKey,
    async () => {
      failAttempts += 1
      return { ok: false as const }
    },
    { scope, layer: 'caller' },
  )
  assert.equal(failRes.ok, false)
  const recoverRes = await runPreflightCoalesced(
    failKey,
    async () => {
      failAttempts += 1
      return { ok: true as const }
    },
    { scope, layer: 'caller' },
  )
  assert.equal(recoverRes.ok, true)
  assert.equal(failAttempts, 3)
})

test('probeChainEnv 使用已开出会话的 backendId 对齐缓存键并透传 refId', async () => {
  const scope = {}
  clearPreflightCoalesceCache(undefined, scope)
  const seen: Array<{ handleRef: string; ctxRef: string; opId: string }> = []
  let calls = 0

  const makeProbe = (force = false) =>
    probeChainEnv(
      {
        getRepoKey: async () => ({ owner: 'acme', name: 'demo' }),
        openSession: async () => ({
          ok: true,
          backendId: 'gitea',
          call: async (fn) =>
            fn(
              {
                preflight: async (handle, ctx) => {
                  calls += 1
                  const c = ctx as { refId?: string; opId?: string }
                  seen.push({
                    handleRef: String(handle.refId || ''),
                    ctxRef: String(c.refId || ''),
                    opId: String(c.opId || ''),
                  })
                  return { ok: true }
                },
                getCurrentUser: async () => ({ ok: true, data: { login: 'tester' } }),
                getRepoKey: async () => ({ owner: 'acme', name: 'demo' }),
              },
              { platform: scope, opId: 'chain-s01-1' },
            ),
        }),
      },
      'D:\\Code\\ChainAlign',
      { force },
    )

  // 第一次 probeChainEnv 未传 backendId（默认 github），但会话返回 backendId='gitea'；
  // 应与显式以 gitea 写入的 caller 缓存键命中同一桶。
  const p1 = makeProbe(false)
  const res1 = await p1.preflightOnce()
  assert.equal(res1.stage, 'pass')
  assert.equal(calls, 1)
  assert.equal(seen[0].handleRef, 'acme/demo')
  assert.equal(seen[0].ctxRef, 'acme/demo')
  assert.equal(seen[0].opId, 'chain-s01-1')

  const giteaKey = preflightCacheKey('gitea', 'D:/Code/ChainAlign', 'acme/demo.git')
  const cachedHit = await runPreflightCoalesced(
    giteaKey,
    async () => {
      calls += 1
      return { ok: true }
    },
    { scope, layer: 'caller' },
  )
  assert.equal(cachedHit.ok, true)
  assert.equal(calls, 1, '已按会话 backendId=gitea 写入缓存，同键调用应直接命中')

  // force=true 必须绕过缓存重新探活。
  const pForce = makeProbe(true)
  await pForce.preflightOnce()
  assert.equal(calls, 2)
})
