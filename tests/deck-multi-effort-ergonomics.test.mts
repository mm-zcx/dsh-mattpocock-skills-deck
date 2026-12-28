// tests/deck-multi-effort-ergonomics.test.mts —— 多工作单元 Markdown 入参归一、纠偏指引、预检并发合并与计划游标清理回归测试
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { formatMdLocateHint, normalizeDeckTicketKey } from '../src/deck/tools/md-scope.js'
import { createDeckIssueGet } from '../src/deck/tools/issue-get.js'
import { createDeckMapSnapshot } from '../src/deck/tools/map-snapshot.js'
import { createDeckIssueCreate } from '../src/deck/tools/issue-create.js'
import { createFilePlanStore, pruneExpiredPlanCursors } from '../src/deck/shell/plan-cursor.js'
import {
  clearPreflightCoalesceCache,
  getPreflightCoalesceStats,
  preflightCacheKey,
  runPreflightCoalesced,
} from '../src/tracker/kernel/preflight.js'
import { ghPreflight } from '../src/tracker/rooms/github/read/preflight.js'
import { createRegistry } from '../src/tracker/registry/core.js'
import { markdownModule } from '../src/tracker/rooms/markdown/index.js'
import { createLedger } from '../src/refresh/rooms/host/quota-ledger.js'
import { createGate } from '../src/refresh/rooms/host/refresh-gate.js'
import * as budget from '../src/refresh/kernel/host-budget.js'
import * as toolCost from '../src/refresh/kernel/tool-call-budget.js'
import { createOutboundControl } from '../src/refresh/rooms/host/outbound-control.js'
import { resetGhLaneForTest } from '../src/refresh/rooms/host/outbound-admission.js'

/** 构造本地 Markdown 测试工作区（含探索地图目录、规格目录与重复编号票）。 */
function makeMultiEffortWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-ergo-'))
  const alphaDir = path.join(root, '.scratch', 'alpha-effort')
  const betaDir = path.join(root, '.scratch', 'beta-feature')
  fs.mkdirSync(path.join(alphaDir, 'issues'), { recursive: true })
  fs.mkdirSync(path.join(betaDir, 'issues'), { recursive: true })
  fs.mkdirSync(path.join(root, 'docs', 'agents'), { recursive: true })
  fs.writeFileSync(path.join(root, 'docs', 'agents', 'workspace.yaml'), 'version: 1\nbackend: markdown\n', 'utf8')
  fs.writeFileSync(
    path.join(alphaDir, 'map.md'),
    '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-TITLE: Alpha 地图 -->\n<!-- DSH-LABELS: wayfinder:map -->\n\n# Alpha 地图\n\nStatus: ready-for-agent\n\n## Destination\n\n验证多目录。\n\n## Notes\n\n## Decisions so far\n\n## Not yet specified\n\n## Out of scope\n',
    'utf8',
  )
  fs.writeFileSync(
    path.join(alphaDir, 'issues', '01-first-task.md'),
    '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-PARENT: 00 -->\n<!-- DSH-LABELS: wayfinder:task -->\n\n# Alpha 一号票\n\nType: task\nStatus: ready-for-agent\n\n正文内容。\n',
    'utf8',
  )
  fs.writeFileSync(
    path.join(betaDir, 'spec.md'),
    '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-TITLE: Beta 规格 -->\n\n# Beta 规格\n\n## 问题陈述\n\n问题。\n',
    'utf8',
  )
  fs.writeFileSync(
    path.join(betaDir, 'issues', '01-impl.md'),
    '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-PARENT: 00 -->\n<!-- DSH-LABELS: ready-for-agent -->\n\n# Beta 一号票\n\nStatus: ready-for-agent\n\n正文。\n',
    'utf8',
  )
  fs.writeFileSync(
    path.join(betaDir, 'issues', '02-dup-a.md'),
    '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-LABELS: ready-for-agent -->\n\n# 重复甲\n',
    'utf8',
  )
  fs.writeFileSync(
    path.join(betaDir, 'issues', '02-dup-b.md'),
    '<!-- DSH-FORMAT: md-v1 -->\n<!-- DSH-LABELS: ready-for-agent -->\n\n# 重复乙\n',
    'utf8',
  )

  const targetOf = (v: unknown) => {
    if (v && typeof v === 'object' && typeof (v as { targetKey?: unknown }).targetKey === 'string') {
      return (v as { targetKey: string }).targetKey
    }
    return String(v || '')
  }
  const fsSvc = {
    async resolve(p: string, opts?: { cwd?: string }) {
      const base = String((opts && opts.cwd) || '').replace(/\\/g, '/').replace(/\/+$/, '')
      const raw = String(p).replace(/\\/g, '/')
      const abs = (!base || raw.startsWith('/') || /^[A-Za-z]:\//.test(raw)) ? raw : base + '/' + raw.replace(/^\.\//, '')
      return { targetKey: abs, displayPath: abs }
    },
    async readText(t: unknown) { return fs.readFileSync(targetOf(t), 'utf8') },
    async writeText(t: unknown, c: string) {
      const f = targetOf(t)
      fs.mkdirSync(path.dirname(f), { recursive: true })
      fs.writeFileSync(f, String(c), 'utf8')
    },
    async listDir(t: unknown) { return fs.readdirSync(targetOf(t)) },
    async stat(t: unknown) { return fs.statSync(targetOf(t)) },
    async lstat(p: unknown) { try { return fs.statSync(targetOf(p)) } catch { return null } },
  }
  const platform = { path: path.posix, fs: fsSvc }
  const rootPosix = root.replace(/\\/g, '/')
  const registry = createRegistry({ platform, fs: fsSvc, cwd: rootPosix, logEvent: () => {}, isEnabled: () => false } as never, { matchesTimeout: 200 })
  const reg = registry.register(markdownModule)
  const clock = Date.now()
  const ledger = createLedger({ now: () => clock })
  ledger.ensureBackend('markdown', { kind: 'off-network' })
  const deps = {
    gate: createGate({ ledger, now: () => clock }),
    registry,
    budget,
    estimate: toolCost.estimateToolCost,
    costInputFrom: toolCost.toolCostInputFrom,
    backendCtx: () => ({ platform, fs: fsSvc }),
    handleFor: (s: { cwd?: string }) => ({ cwd: (s && s.cwd) || '' }),
    workspaceKeyOf: (cwd: string) => String(cwd || '').replace(/\\/g, '/'),
    decideBackend: async () => ({ backendId: 'markdown', source: 'workspace-file', origin: 'workspace-file', canWrite: true }),
    log: { fire: () => {} },
    now: () => clock,
    invalidate: () => {},
  }
  deps.decideBackend.selectionFromOutlet = () => ({ backendId: 'markdown', source: 'explicit', ref: { backend: 'markdown', refId: rootPosix, name: 'deck-ergo', url: '' } })
  const exec = { agent: { session: { id: 's-ergo', cwd: rootPosix } } }
  return {
    root,
    rootPosix,
    deps,
    exec,
    cleanup() {
      reg.dispose()
      fs.rmSync(root, { recursive: true, force: true })
    },
  }
}

test('normalizeDeckTicketKey：本地 Markdown 归一 #1/1/0 且保留退化身份，远端不补零', () => {
  assert.equal(normalizeDeckTicketKey('#1', true), '01')
  assert.equal(normalizeDeckTicketKey('1', true), '01')
  assert.equal(normalizeDeckTicketKey('  #0  ', true), '00')
  assert.equal(normalizeDeckTicketKey('0', true), '00')
  assert.equal(normalizeDeckTicketKey('#01', true), '01')
  assert.equal(normalizeDeckTicketKey('12', true), '12')
  assert.equal(normalizeDeckTicketKey('123', true), '123')
  assert.equal(normalizeDeckTicketKey('beta-feature/02-dup-a', true), 'beta-feature/02-dup-a')
  assert.equal(normalizeDeckTicketKey('#beta-feature/02-dup-a', true), 'beta-feature/02-dup-a')
  assert.equal(normalizeDeckTicketKey('alpha/无编号票', true), 'alpha/无编号票')
  assert.equal(normalizeDeckTicketKey('#713', false), '713')
  assert.equal(normalizeDeckTicketKey('1', false), '1')
  assert.equal(normalizeDeckTicketKey('   ', true), '')
})

test('formatMdLocateHint：解析 conflict 数组与 not-found 目录清单，远端返回空串', () => {
  const conflictHint = formatMdLocateHint({
    key: '01',
    error: { error: { kind: 'conflict', raw: JSON.stringify([{ effortId: 'alpha-effort' }, { effortId: 'beta-feature' }]) } },
    effortId: '',
    scene: '',
    isLocalMarkdown: true,
  })
  assert.match(conflictHint, /alpha-effort/)
  assert.match(conflictHint, /beta-feature/)
  assert.match(conflictHint, /effort 或 feature/)

  const remoteHint = formatMdLocateHint({
    key: '999',
    error: { error: { kind: 'not-found', raw: JSON.stringify({ efforts: ['alpha-effort'] }) } },
    effortId: '',
    scene: '',
    isLocalMarkdown: false,
  })
  assert.equal(remoteHint, '')
})

test('deck_issue_get / deck_map_snapshot / deck_issue_create：兼容 #1/#0 并输出候选目录纠偏指引', async () => {
  const ws = makeMultiEffortWorkspace()
  try {
    const getTool = createDeckIssueGet(ws.deps)
    const snapTool = createDeckMapSnapshot(ws.deps)
    const createTool = createDeckIssueCreate(ws.deps)

    const g1 = await getTool.run(ws.exec, { key: '#1', effort: 'alpha-effort' }) as { status: string; data: { ticket: { key: string; title: string } } }
    assert.equal(g1.status, 'ok')
    assert.equal(g1.data.ticket.key, '01')
    assert.equal(g1.data.ticket.title, 'Alpha 一号票')

    const g2 = await getTool.run(ws.exec, { key: '1', effort: 'alpha-effort', blocking: false }) as { status: string; data: { ticket: { key: string } } }
    assert.equal(g2.status, 'ok')
    assert.equal(g2.data.ticket.key, '01')

    const gDeg = await getTool.run(ws.exec, { key: 'beta-feature/02-dup-a', blocking: false }) as { status: string; data: { ticket: { title: string } } }
    assert.equal(gDeg.status, 'ok')
    assert.equal(gDeg.data.ticket.title, '重复甲')

    const gTypo = await getTool.run(ws.exec, { key: '99', effort: 'alpha-effot' }) as { status: string; reason: string; text: string; cost: { actual: { requests: number; points: number } } }
    assert.equal(gTypo.status, 'unsupported')
    assert.equal(gTypo.reason, 'bad-args')
    assert.match(gTypo.text, /alpha-effort/)
    assert.match(gTypo.text, /effort/)
    assert.equal(gTypo.cost.actual.requests, 2)
    assert.equal(gTypo.cost.actual.points, 6)

    const gNoScope = await getTool.run(ws.exec, { key: '99' }) as { text: string }
    assert.match(gNoScope.text, /alpha-effort/)
    assert.match(gNoScope.text, /beta-feature/)
    assert.match(gNoScope.text, /deck_issue_list/)

    const sOk = await snapTool.run(ws.exec, { key: '#0', effort: 'alpha-effort' }) as { status: string; data: { children: Array<{ key: string }> } }
    assert.equal(sOk.status, 'ok')
    assert.equal(sOk.data.children.length, 1)
    assert.equal(sOk.data.children[0].key, '01')

    const sTypo = await snapTool.run(ws.exec, { key: '00', effort: 'alpha-effot' }) as { status: string; reason: string; text: string }
    assert.equal(sTypo.status, 'unsupported')
    assert.equal(sTypo.reason, 'bad-args')
    assert.match(sTypo.text, /alpha-effort/)

    const cBad = await createTool.run(ws.exec, {
      title: '错目录子票',
      kind: 'map-ticket',
      label: 'wayfinder:task',
      parentKey: '00',
      effort: 'alpha-effot',
    }) as { status: string; reason: string; text: string }
    assert.equal(cBad.status, 'unsupported')
    assert.equal(cBad.reason, 'bad-args')
    assert.match(cBad.text, /alpha-effort/)

    const cOk = await createTool.run(ws.exec, {
      title: '归一化父票号子票',
      kind: 'map-ticket',
      label: 'wayfinder:task',
      parentKey: '#0',
      effort: 'alpha-effort',
    }) as { status: string; data: { ticket: { key: string } } }
    assert.equal(cOk.status, 'ok')
    assert.equal(cOk.data.ticket.key, '02')
  } finally {
    ws.cleanup()
  }
})

test('runPreflightCoalesced：合并并发与 TTL 内重复通过，force/失败/不同键不串缓存', async () => {
  assert.equal(
    preflightCacheKey('github', 'D:\\Code\\WeiShu_main\\', 'Acme/Repo'),
    preflightCacheKey('github', 'd:/code/weishu_main', 'acme/repo'),
  )
  assert.notEqual(
    preflightCacheKey('github', '\\\\Server\\Share\\Repo'),
    preflightCacheKey('github', '\\\\server\\share\\repo'),
  )
  assert.notEqual(
    preflightCacheKey('github', 'D:/Code/Repo', 'org/a'),
    preflightCacheKey('github', 'D:/Code/Repo', 'org/b'),
  )

  const scope = {}
  clearPreflightCoalesceCache(undefined, scope)
  let nowMs = 1_000
  let calls = 0
  const key = preflightCacheKey('github', 'D:/Code/WeiShu_main', 'org/a')
  const work = async () => {
    calls += 1
    await new Promise((r) => setTimeout(r, 20))
    return { ok: true as const, n: calls }
  }

  const [r1, r2, r3] = await Promise.all([
    runPreflightCoalesced(key, work, { now: () => nowMs, ttlMs: 5_000, scope }),
    runPreflightCoalesced(key, work, { now: () => nowMs, ttlMs: 5_000, scope }),
    runPreflightCoalesced(key, work, { now: () => nowMs, ttlMs: 5_000, scope }),
  ])
  assert.equal(calls, 1)
  assert.deepEqual([r1.n, r2.n, r3.n], [1, 1, 1])

  const r4 = await runPreflightCoalesced(key, work, { now: () => nowMs + 1_000, ttlMs: 5_000, scope })
  assert.equal(calls, 1)
  assert.equal(r4.n, 1)

  const rForce = await runPreflightCoalesced(key, work, { now: () => nowMs + 1_000, ttlMs: 5_000, force: true, scope })
  assert.equal(calls, 2)
  assert.equal(rForce.n, 2)

  nowMs += 6_000
  const rExpired = await runPreflightCoalesced(key, work, { now: () => nowMs + 1_000, ttlMs: 5_000, scope })
  assert.equal(calls, 3)
  assert.equal(rExpired.n, 3)

  const failKey = preflightCacheKey('github', 'D:/Code/FailRepo', 'org/f')
  let failCalls = 0
  const failWork = async () => {
    failCalls += 1
    return failCalls === 1 ? { ok: false as const } : { ok: true as const }
  }
  const f1 = await runPreflightCoalesced(failKey, failWork, { now: () => nowMs, ttlMs: 5_000, scope })
  const f2 = await runPreflightCoalesced(failKey, failWork, { now: () => nowMs, ttlMs: 5_000, scope })
  assert.equal(failCalls, 2)
  assert.equal(f1.ok, false)
  assert.equal(f2.ok, true)
  assert.equal(getPreflightCoalesceStats(scope).inFlight, 0)
})

test('ghPreflight：同一 platform 并发/短时重复调用只发射一轮 preflight.gate，不同 refId 隔离', async () => {
  resetGhLaneForTest()
  const platform = { resolveExecutable: async () => 'gh' }
  const outbound = createOutboundControl()
  let execCalls = 0
  const gateEvents: number[] = []
  const ctx = {
    outbound,
    platform,
    exec: async (_cmd: string, args: string[]) => {
      execCalls += 1
      await new Promise((r) => setTimeout(r, 15))
      if (args[0] === 'auth') return { stdout: '', stderr: '', code: 0 }
      return { stdout: '{"id":1}', stderr: '', code: 0 }
    },
    logEvent: (_level: string, event: string, fields: Record<string, unknown>) => {
      if (event === 'preflight.gate') gateEvents.push(Number(fields.gate))
    },
    isEnabled: () => true,
  }

  const [a, b, c] = await Promise.all([
    ghPreflight({ cwd: 'D:/Code/Demo', refId: 'org/repo-a' } as never, ctx as never),
    ghPreflight({ cwd: 'd:\\code\\demo', refId: 'org/repo-a' } as never, ctx as never),
    ghPreflight({ cwd: 'D:/Code/Demo', refId: 'org/repo-a' } as never, ctx as never),
  ])
  assert.equal(a.ok && b.ok && c.ok, true)
  assert.equal(execCalls, 2)
  assert.deepEqual(gateEvents, [1, 2, 3])

  const d = await ghPreflight({ cwd: 'D:/Code/Demo', refId: 'org/repo-a' } as never, ctx as never)
  assert.equal(d.ok, true)
  assert.equal(execCalls, 2)

  const otherRepo = await ghPreflight({ cwd: 'D:/Code/Demo', refId: 'org/repo-b' } as never, ctx as never)
  assert.equal(otherRepo.ok, true)
  assert.equal(execCalls, 4)

  const forced = await ghPreflight({ cwd: 'D:/Code/Demo', refId: 'org/repo-a', force: true } as never, ctx as never)
  assert.equal(forced.ok, true)
  assert.equal(execCalls, 6)

  // 回归：外层 caller 与内层 room 共用同一个 platform 对象时不发生自我等待死锁，且并发仍只跑一轮。
  const reKey = preflightCacheKey('github', 'D:/Code/Reentrant', 'org/r')
  let reCalls = 0
  const reCtx = {
    outbound,
    platform,
    exec: async (_cmd: string, args: string[]) => {
      reCalls += 1
      await new Promise((r) => setTimeout(r, 15))
      return args[0] === 'auth' ? { stdout: '', stderr: '', code: 0 } : { stdout: '{"id":2}', stderr: '', code: 0 }
    },
    logEvent: () => {},
    isEnabled: () => false,
  }
  const [re1, re2] = await Promise.all([
    runPreflightCoalesced(reKey, () => ghPreflight({ cwd: 'D:/Code/Reentrant', refId: 'org/r' } as never, reCtx as never), { scope: platform, layer: 'caller' }),
    ghPreflight({ cwd: 'D:/Code/Reentrant', refId: 'org/r' } as never, reCtx as never),
  ])
  assert.equal(re1.ok && re2.ok, true)
  assert.equal(reCalls, 2)
})

test('plan-cursor：remove 保留 0 字节契约，pruneExpiredPlanCursors 仅安全清理超龄文件', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-prune-'))
  try {
    let nowMs = 1_000_000
    const io = {
      readText: (p: string) => fs.readFileSync(p, 'utf8'),
      writeText: (p: string, t: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t, 'utf8') },
      mkdir: (p: string) => { fs.mkdirSync(p, { recursive: true }) },
      listDir: (p: string) => fs.readdirSync(p),
      stat: (p: string) => fs.statSync(p),
      rm: (p: string) => fs.rmSync(p, { force: true }),
    }
    const store = createFilePlanStore({ io, dir, workspaceKey: 'ws1', now: () => nowMs, ttlMs: 1_000 })
    await store.save('done-old', { mapKey: '00' })
    await store.remove('done-old')
    const donePath = path.join(dir, 'deck-plan-ws1-done-old.json')
    assert.equal(fs.readFileSync(donePath, 'utf8'), '')

    fs.writeFileSync(path.join(dir, 'deck-plan-ws1-expired.json'), JSON.stringify({ updatedAt: 500_000, mapKey: '00' }), 'utf8')
    fs.writeFileSync(path.join(dir, 'deck-plan-ws1-fresh.json'), JSON.stringify({ updatedAt: 999_800, mapKey: '00' }), 'utf8')
    fs.writeFileSync(path.join(dir, 'deck-plan-ws1-legacy.json'), JSON.stringify({ mapKey: '00' }), 'utf8')
    const oldDate = new Date(nowMs - 5_000)
    fs.utimesSync(donePath, oldDate, oldDate)

    const res = await pruneExpiredPlanCursors({ io, dir, workspaceKey: 'ws1', now: () => nowMs, ttlMs: 1_000 })
    assert.deepEqual(res.removed.sort(), ['deck-plan-ws1-done-old.json', 'deck-plan-ws1-expired.json'])
    assert.equal(res.kept, 2)
    assert.equal(fs.existsSync(path.join(dir, 'deck-plan-ws1-fresh.json')), true)
    assert.equal(fs.existsSync(path.join(dir, 'deck-plan-ws1-legacy.json')), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
