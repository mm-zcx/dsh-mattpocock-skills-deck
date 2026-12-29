/**
 * tests/r12-refresh-notify-and-gitlab-matches.test.mts —— R12 通知中心容错、快照句柄并发升级与落后态边界、
 * 以及 GitLab matches 契约核验回归单测。
 *
 * 关于 GitLab matches 的说明（经 coordinator #86 拍板保留方案 A）：
 *   `tests/verify-1130-gitlab-marker-read.ts` 与 `research/489-appendix.md:84` 已明确登记契约：
 *   GitLab 房在 `.git/config` 或 `docs/agents/issue-tracker.md` 缺失时也会各自落一行
 *   `warn read.degraded`（`matches:git-config` / `matches:tracker-doc`），以区分本房与 Markdown 房。
 *   因此本轮不改动 `src/tracker/rooms/gitlab/index.ts` 的既有 `ENOENT` 记行行为，仅在此复核该契约稳定。
 *
 * 跑法：node --import ./scripts/ts-hook.mts --test tests/r12-refresh-notify-and-gitlab-matches.test.mts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { createNotificationStore } from '../src/refresh/rooms/host/notification-store.ts'
import { eventIdOf } from '../src/refresh/kernel/notification-events.ts'
import {
  MAX_HANDLES,
  closeSnapshotLibraries,
  handleOf,
  setSnapshotLibraryOpenerForTest,
  snapshotLibraryHandleCount,
} from '../src/refresh/rooms/host/snapshot-library-handles.ts'
import {
  __resetLibraryBehindForTests,
  clearLibraryBehind,
  markLibraryBehind,
  noteResyncStarted,
  readLibraryBehind,
  setResyncScheduler,
} from '../src/refresh/rooms/host/snapshot-library-behind.ts'
import { createWritePorts } from '../src/workspace-snapshot/runtime/write-ports.ts'
import { gitlabBackend } from '../src/tracker/rooms/gitlab/index.ts'
import { SNAPSHOT_WRITE_RETRY_FIRST_MS } from '../src/shared/time-config/src/values.ts'

function withTempDir<T>(fn: (dir: string) => T | Promise<T>): T | Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r12-refresh-'))
  const cleanup = () => {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 临时目录清理失败不影响断言结论 */ }
  }
  try {
    const out = fn(dir)
    if (out && typeof (out as Promise<T>).then === 'function') {
      return (out as Promise<T>).finally(cleanup)
    }
    cleanup()
    return out
  } catch (err) {
    cleanup()
    throw err
  }
}

function makeFakeHandle(id: string, mode: 'readonly' | 'writable', storageKind: 'local' | 'network', closedIds: string[]) {
  return {
    id,
    mode,
    storageKind,
    legacyWriterBlocked: false,
    close() { closedIds.push(id) },
    getDiagnostics: () => [],
    getMergeVersion: () => 0,
    readSyncBookkeeping: () => ({ watermarkMs: 0, generation: 0, pending: [], fullEnumerationMs: 0 }),
    readCounts: () => ({ total: 0, open: 0, closed: 0, takeable: 0, blocked: 0, claimed: 0, completeness: 'known' as const }),
    readStorageStats: () => ({ bytes: 0, rows: 0, storageKind }),
    readList: () => ({ mergeVersion: 0, generatedAtMs: 0, issues: [] }),
    readIssueDetail: () => ({ mergeVersion: 0, generatedAtMs: 0, issue: null }),
    readContainerProjection: () => ({ mergeVersion: 0, generatedAtMs: 0, container: null, issues: [] }),
    readChangeSet: () => ({ mergeVersion: 0, generatedAtMs: 0, full: false, reason: null, changes: [], missing: [] }),
    ingest: () => ({ committed: mode === 'writable', mergeVersion: 0, ...(mode === 'readonly' ? { reason: 'readonly' as const } : null) }),
    writeSyncBookkeeping: () => ({ committed: mode === 'writable', state: { watermarkMs: 0, generation: 0, pending: [], fullEnumerationMs: 0 } }),
    markMissing: () => ({ committed: mode === 'writable', mergeVersion: 0, marked: 0 }),
    rebuild: () => {},
  } as any
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

test('1. GitLab matches 保持 verify-1130 既有契约：缺文件仍上报 matches:git-config/tracker-doc，正常否定静默', async () => {
  await withTempDir(async (ws) => {
    const logged: Array<{ level: string; event: string; fields: Record<string, unknown> }> = []
    const makeFs = () => ({
      resolve: async (rel: string, opts?: { cwd?: string }) => 't:' + path.posix.join(opts?.cwd || '', rel),
      readText: async (target: string) => fs.readFileSync(target.slice(2), 'utf8'),
    })
    const ctxFor = () => {
      const f = makeFs()
      return {
        cwd: ws,
        opId: 'r12-gl',
        fs: f,
        platform: { fs: f },
        isEnabled: () => true,
        logEvent: (level: string, event: string, fields: Record<string, unknown>) => {
          logged.push({ level, event, fields })
        },
        exec: async () => ({ stdout: '', stderr: '', code: 0 }),
      }
    }

    // 空工作区：依 verify-1130 既有契约落 2 行 warn read.degraded。
    const miss = await gitlabBackend.matches({ cwd: ws } as never, ctxFor() as never)
    assert.equal(miss, false)
    assert.deepEqual(
      logged.map((x) => `${x.level}:${x.event}:${String(x.fields.reason)}`).sort(),
      ['warn:read.degraded:matches:git-config', 'warn:read.degraded:matches:tracker-doc'],
    )

    // 写入合法的非 GitLab 文件：正常否定结论，零 read.degraded。
    logged.length = 0
    fs.mkdirSync(path.join(ws, '.git'), { recursive: true })
    fs.mkdirSync(path.join(ws, 'docs', 'agents'), { recursive: true })
    fs.writeFileSync(path.join(ws, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:acme/demo.git\n', 'utf8')
    fs.writeFileSync(path.join(ws, 'docs', 'agents', 'issue-tracker.md'), '# Issue tracker: GitHub\n', 'utf8')
    const hitGithub = await gitlabBackend.matches({ cwd: ws } as never, ctxFor() as never)
    assert.equal(hitGithub, false)
    assert.equal(logged.length, 0)
  })
})

test('2a. 通知中心：瞬时非 ENOENT 读盘失败不覆写冲掉既有历史，ENOENT 可正常新建，坏 JSON 可重写', async () => {
  await withTempDir(async (dir) => {
    let clock = 1_000_000
    let transientReadErr: Error | null = null
    let writeCalls = 0
    const filePath = path.join(dir, 'notification-events__acme__demo.json')
    const fsFacade = {
      resolve: async (p: string) => p,
      readText: async (p: string) => {
        if (transientReadErr) throw transientReadErr
        return fs.readFileSync(p, 'utf8')
      },
      writeText: async (p: string, txt: string) => {
        writeCalls += 1
        fs.writeFileSync(p, txt, 'utf8')
      },
    }
    const store = createNotificationStore({
      fs: fsFacade,
      getPlatform: async () => ({ fs: { resolve: async (p: string) => p }, path: { join: (...xs: string[]) => path.join(...xs) } }),
      getCacheDir: async () => dir,
      getRepoKey: async () => ({ owner: 'acme', name: 'demo' }),
      now: () => clock,
      retentionMs: 600_000,
      dedupeMs: 60_000,
      maxEvents: 50,
    })

    // 首次文件不存在（ENOENT）→ 正常写入新建文件。
    const first = await store.noteSnapshot({ fallback: 'rest', fallbackReason: 'quota' }, '/ws')
    assert.equal(first, 1)
    assert.equal(writeCalls, 1)
    const before = fs.readFileSync(filePath, 'utf8')

    // 模拟 Windows 瞬时文件锁 EBUSY（非 ENOENT）：既不返回旧历史被清空的错觉，也不允许 writeText 覆盖原文件。
    transientReadErr = Object.assign(new Error('resource busy'), { code: 'EBUSY' })
    clock += 1000
    const blocked = await store.noteRefreshFailure('/ws', new Error('boom'))
    assert.equal(blocked, null)
    assert.equal(writeCalls, 1)
    assert.equal(fs.readFileSync(filePath, 'utf8'), before)

    // 读取恢复后，既有未闭合降级开始依然完好无损。
    transientReadErr = null
    const recovered = await store.read('/ws')
    assert.equal(recovered.length, 1)
    assert.equal(recovered[0].type, 'degraded-start')
    assert.equal(recovered[0].endedAt, null)
    assert.equal(recovered[0].params.reason, 'quota')

    // 坏 JSON（readText 成功）仍允许下一笔写入重写恢复。
    fs.writeFileSync(filePath, '{corrupt', 'utf8')
    const rewritten = await store.noteRefreshFailure('/ws', new Error('after corrupt'))
    assert.equal(rewritten, 1)
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    assert.equal(parsed.schema, 1)
    assert.equal(parsed.events.length, 1)
  })
})

test('2b. 通知中心：跨仓库隔离、只闭合最晚一条、非末尾去重日志类型准确、凭据脱敏', async () => {
  await withTempDir(async (dir) => {
    let clock = 2_000_000
    const fired: Array<{ level: string; event: string; fields: Record<string, unknown> }> = []
    const repos: Record<string, { owner: string; name: string }> = {
      '/ws-a': { owner: 'acme', name: 'alpha' },
      '/ws-b': { owner: 'acme', name: 'beta' },
    }
    const store = createNotificationStore({
      fs: {
        resolve: async (p: string) => p,
        readText: async (p: string) => fs.readFileSync(p, 'utf8'),
        writeText: async (p: string, txt: string) => fs.writeFileSync(p, txt, 'utf8'),
      },
      getPlatform: async () => ({ fs: { resolve: async (p: string) => p }, path: { join: (...xs: string[]) => path.join(...xs) } }),
      getCacheDir: async () => dir,
      getRepoKey: async (cwd: unknown) => repos[String(cwd)] || null,
      logCtx: { fire: (level: string, event: string, fields: Record<string, unknown>) => fired.push({ level, event, fields }) },
      now: () => clock,
      retentionMs: 600_000,
      dedupeMs: 60_000,
      maxEvents: 50,
    })

    // 预置两条同仓库未闭合降级开始 + 一条另一仓库事件，验证只闭合最晚一条且跨仓库互不干扰。
    const fileA = path.join(dir, 'notification-events__acme__alpha.json')
    fs.writeFileSync(fileA, JSON.stringify({
      schema: 1,
      repo: 'acme/alpha',
      writtenAtMs: clock,
      events: [
        { id: eventIdOf('acme/alpha', 'degraded-start', 1000), type: 'degraded-start', repo: 'acme/alpha', startedAt: 1000, endedAt: null, count: 1, code: 'degraded-start', params: { reason: 'other' }, updatedAt: 1000 },
        { id: eventIdOf('acme/alpha', 'degraded-start', 2000), type: 'degraded-start', repo: 'acme/alpha', startedAt: 2000, endedAt: null, count: 1, code: 'degraded-start', params: { reason: 'quota' }, updatedAt: 2000 },
      ],
    }))
    await store.noteSnapshot({ fallback: 'rest' }, '/ws-b')
    await store.noteSnapshot({ fallback: 'github' }, '/ws-a')

    const evA = await store.read('/ws-a')
    assert.equal(evA.find((e) => e.startedAt === 2000)?.endedAt, clock)
    assert.equal(evA.find((e) => e.startedAt === 1000)?.endedAt, null)
    const evB = await store.read('/ws-b')
    assert.equal(evB.length, 1)
    assert.equal(evB[0].endedAt, null)

    // 先记 refresh-failed，再追加 degraded-recovery（占末尾），再在去重窗内记 refresh-failed：日志 type 必须仍是 refresh-failed。
    clock += 1000
    await store.noteRefreshFailure('/ws-a', 'Authorization: Bearer secret_token_123456 ghp_abcdefghij123456')
    clock += 1000
    await store.noteSnapshot({ fallback: 'github' }, '/ws-a')
    clock += 1000
    fired.length = 0
    await store.noteRefreshFailure('/ws-a', 'glpat-secretToken123456')
    assert.equal(fired.length, 1)
    assert.equal(fired[0].fields.type, 'refresh-failed')

    const afterDedupe = await store.read('/ws-a')
    const refreshItem = afterDedupe.find((e) => e.type === 'refresh-failed')
    assert.equal(refreshItem?.count, 2)
    assert.equal(refreshItem?.params.reason?.includes('secret_token_123456'), false)
    assert.equal(refreshItem?.params.reason?.includes('ghp_abcdefghij123456'), false)

    await store.noteWriteFailure({ cwd: '/ws-a', tool: 'deck_issue_patch', reason: 'PRIVATE-TOKEN: mySecretToken999' })
    const afterWriteFail = await store.read('/ws-a')
    const writeItem = afterWriteFail.find((e) => e.type === 'write-failed')
    assert.equal(writeItem?.params.reason?.includes('mySecretToken999'), false)
  })
})

test('3a. snapshot-library-handles：并发升级 single-flight 只开一次、只关旧只读句柄、不误关新可写句柄', async () => {
  const closedIds: string[] = []
  let openCount = 0
  const gate = deferred<{ handle: any }>()
  const key = { workspaceRoot: 'D:\\Code\\R12Demo', backend: 'markdown', repoIdentity: 'D:\\Code\\R12Demo' }

  try {
    setSnapshotLibraryOpenerForTest(async () => {
      openCount += 1
      if (openCount === 1) return { handle: makeFakeHandle('ro-1', 'readonly', 'local', closedIds) }
      return gate.promise
    })

    const t0 = 10_000
    const initial = await handleOf(key, { at: t0 })
    assert.equal(initial?.mode, 'readonly')
    assert.equal(openCount, 1)

    // 冷却到期后并发发起 3 次取句柄：只能触发 1 次升级开库。
    const p1 = handleOf(key, { at: t0 + SNAPSHOT_WRITE_RETRY_FIRST_MS + 1 })
    const p2 = handleOf(key, { at: t0 + SNAPSHOT_WRITE_RETRY_FIRST_MS + 2, preferWritable: true })
    const p3 = handleOf(key, { at: t0 + 10 })
    await Promise.resolve()
    assert.equal(openCount, 2)

    gate.resolve({ handle: makeFakeHandle('rw-2', 'writable', 'local', closedIds) })
    const [h1, h2, h3] = await Promise.all([p1, p2, p3])
    assert.equal(h1, h2)
    assert.equal(h2, h3)
    assert.equal(h1?.mode, 'writable')
    assert.deepEqual(closedIds, ['ro-1'])
    assert.equal(snapshotLibraryHandleCount(), 1)
  } finally {
    setSnapshotLibraryOpenerForTest(null)
  }
})

test('3b. snapshot-library-handles：并发冷开只建一份、升级失败丢弃探测句柄、close/LRU淘汰不泄漏迟到句柄、时钟回拨不卡死', async () => {
  const closedIds: string[] = []
  let openCount = 0
  const key = { workspaceRoot: 'D:\\Code\\R12Cold', backend: 'markdown', repoIdentity: 'D:\\Code\\R12Cold' }

  try {
    // 1) 并发冷开 single-flight。
    const coldGate = deferred<{ handle: any }>()
    setSnapshotLibraryOpenerForTest(async () => {
      openCount += 1
      return coldGate.promise
    })
    const c1 = handleOf(key, { at: 1000 })
    const c2 = handleOf(key, { at: 1001 })
    assert.equal(openCount, 1)
    coldGate.resolve({ handle: makeFakeHandle('cold-ro', 'readonly', 'local', closedIds) })
    const [ch1, ch2] = await Promise.all([c1, c2])
    assert.equal(ch1, ch2)
    assert.equal(snapshotLibraryHandleCount(), 1)

    // 2) 升级仍返回 readonly：丢弃探测句柄，保留旧句柄可读并重置冷却起点。
    openCount = 0
    setSnapshotLibraryOpenerForTest(async () => {
      openCount += 1
      return { handle: makeFakeHandle('ro-' + openCount, 'readonly', 'local', closedIds) }
    })
    closedIds.length = 0
    const r0 = await handleOf(key, { at: 50_000 })
    assert.equal(r0?.mode, 'readonly')
    const rFail = await handleOf(key, { at: 50_000 + SNAPSHOT_WRITE_RETRY_FIRST_MS + 1 })
    assert.equal(rFail, r0)
    assert.equal(openCount, 2)
    assert.deepEqual(closedIds, ['ro-2'])

    // 3) 时钟回拨后应重置 readonlySince，再次等待一个冷却窗即可触发升级。
    const rBack = await handleOf(key, { at: 1_000 })
    assert.equal(rBack, r0)
    assert.equal(openCount, 2)
    const rAfterBack = await handleOf(key, { at: 1_000 + SNAPSHOT_WRITE_RETRY_FIRST_MS + 1 })
    assert.equal(rAfterBack, r0)
    assert.equal(openCount, 3)

    // 4) 升级在途期间调用 closeSnapshotLibraries()：迟到句柄立即关闭且返回 null。
    openCount = 0
    const lateGate = deferred<{ handle: any }>()
    setSnapshotLibraryOpenerForTest(async () => {
      openCount += 1
      if (openCount === 1) return { handle: makeFakeHandle('pre-close-ro', 'readonly', 'local', closedIds) }
      return lateGate.promise
    })
    closedIds.length = 0
    await handleOf(key, { at: 1000 })
    const latePromise = handleOf(key, { at: 1000 + SNAPSHOT_WRITE_RETRY_FIRST_MS + 1 })
    closeSnapshotLibraries()
    lateGate.resolve({ handle: makeFakeHandle('late-rw', 'writable', 'local', closedIds) })
    assert.equal(await latePromise, null)
    assert.deepEqual(closedIds, ['pre-close-ro', 'late-rw'])
    assert.equal(snapshotLibraryHandleCount(), 0)

    // 5) 升级在途期间条目被 LRU 淘汰：迟到句柄同样立即关闭，不回写缓存。
    openCount = 0
    const evictGate = deferred<{ handle: any }>()
    setSnapshotLibraryOpenerForTest(async (opts) => {
      openCount += 1
      if (opts.repoIdentity === key.repoIdentity && openCount > 1) return evictGate.promise
      return { handle: makeFakeHandle('h-' + openCount, openCount === 1 ? 'readonly' : 'writable', 'local', closedIds) }
    })
    closedIds.length = 0
    await handleOf(key, { at: 1000 })
    const evictPromise = handleOf(key, { at: 1000 + SNAPSHOT_WRITE_RETRY_FIRST_MS + 1 })
    for (let i = 0; i < MAX_HANDLES; i += 1) {
      await handleOf({ workspaceRoot: `D:\\Code\\Other${i}`, backend: 'markdown', repoIdentity: `D:\\Code\\Other${i}` }, { at: 2000 + i })
    }
    evictGate.resolve({ handle: makeFakeHandle('evicted-rw', 'writable', 'local', closedIds) })
    assert.equal(await evictPromise, null)
    assert.ok(closedIds.includes('h-1'))
    assert.ok(closedIds.includes('evicted-rw'))
    assert.equal(snapshotLibraryHandleCount(), MAX_HANDLES)
  } finally {
    setSnapshotLibraryOpenerForTest(null)
  }
})

test('3c. snapshot-library-behind 与 write-ports：空白键忽略、重同步只排一次、BEGIN 异常结构化返回', () => {
  __resetLibraryBehindForTests()
  const scheduled: string[] = []
  setResyncScheduler((k) => scheduled.push(k.repoIdentity))
  try {
    assert.equal(markLibraryBehind({ workspaceRoot: '   ', backend: 'github', repoIdentity: 'a/b' }, 'write-failed').behind, false)
    assert.equal(markLibraryBehind({ workspaceRoot: '/ws', backend: '  ', repoIdentity: 'a/b' }, 'write-failed').behind, false)
    assert.equal(scheduled.length, 0)

    const key = { workspaceRoot: 'D:\\Code\\Behind', backend: 'github', repoIdentity: 'acme/behind' }
    assert.equal(markLibraryBehind(key, 'write-failed').behind, true)
    assert.equal(markLibraryBehind(key, 'write-failed').behind, true)
    assert.equal(scheduled.length, 1)

    noteResyncStarted(key)
    assert.equal(readLibraryBehind(key).behind, true)
    markLibraryBehind(key, 'write-failed')
    assert.equal(scheduled.length, 2)

    clearLibraryBehind(key)
    assert.equal(readLibraryBehind(key).behind, false)
  } finally {
    __resetLibraryBehindForTests()
  }

  // write-ports：BEGIN IMMEDIATE 与回读均抛错时仍返回结构化 write-failed，不抛裸异常；readonly 不开事务。
  const sqlCalls: string[] = []
  const brokenDb = {
    exec(sql: string) {
      sqlCalls.push(sql)
      throw new Error('database is locked')
    },
    prepare() {
      throw new Error('prepare failed')
    },
  } as unknown as DatabaseSync
  const ports = createWritePorts({
    db: () => brokenDb,
    now: () => 1234,
    mode: () => 'writable',
    storageKind: 'local',
    legacyWriteBlocked: () => false,
    assertOpen: () => {},
  })
  const res = ports.writeSyncBookkeeping({ watermarkMs: 10, expectedGeneration: 0 })
  assert.equal(res.committed, false)
  assert.equal(res.reason, 'write-failed')
  assert.match(res.detail || '', /locked/)
  assert.deepEqual(sqlCalls, ['BEGIN IMMEDIATE'])

  const roCalls: string[] = []
  const roPorts = createWritePorts({
    db: () => ({ exec: (s: string) => roCalls.push(s), prepare: () => ({ get: () => ({ merge_version: 3, sync_watermark_ms: 0, sync_generation: 0, sync_pending_json: '[]', sync_full_enum_ms: 0 }) }) }) as unknown as DatabaseSync,
    now: () => 1234,
    mode: () => 'readonly',
    storageKind: 'network',
    legacyWriteBlocked: () => false,
    assertOpen: () => {},
  })
  assert.equal(roPorts.ingest({ startMergeVersion: 0, writes: [] }).reason, 'readonly')
  assert.equal(roPorts.writeSyncBookkeeping({ watermarkMs: 1 }).reason, 'readonly')
  assert.equal(roPorts.markMissing([], 0).reason, 'readonly')
  assert.equal(roCalls.length, 0)
})
