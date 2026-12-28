/**
 * tests/win-workspace-key-and-snapshot-readonly.test.mts —— Windows 工作区键大小写分桶、
 * 快照库瞬时锁误判只读与空壳 NULL 脏行回归单测。
 *
 * 覆盖三类修复：
 *   1. Windows 非 UNC 盘符路径（含 \\?\X:\ 与 \\.\X:\）在 workspaceKeyOf / chainRootHash /
 *      resolveWorkspaceRoot(realpath) / normalizeSnapshotPathKey / SQLite identityMatches /
 *      snapshot-library-handles cacheKeyOf 下全部统一折叠小写与斜杠方向，同时保留 UNC 与 POSIX 原样大小写；
 *   2. Windows 瞬时竞争错误（EPERM / EBUSY / SQLITE_BUSY / unable to open database file）走短退避重试、
 *      不误判为只读文件系统或库损坏；真正不可写（EROFS / EACCES / SQLITE_READONLY）仍降级只读；
 *      本地磁盘缓存的 readonly 句柄在冷却到期或 preferWritable 时自动升级回可写（网络盘不自动升级）；
 *   3. 同目录共存 map.md 与 spec.md 等场景下全 NULL 空壳 row 写入被拒（既不新建脏行也不覆盖合法容器行），
 *      边替换后清理失联全 NULL 骨架行但不误删正当引用骨架，列表/计数/变化集投影过滤存量全 NULL 脏行。
 *
 * 跑法：node --import ./scripts/ts-hook.mts --test tests/win-workspace-key-and-snapshot-readonly.test.mts
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { normalizeWorkspacePath, resolveWorkspaceRoot } from '../src/host/workspaceKey.ts'
import { workspaceKeyOf } from '../src/refresh/contract/workspace-keys.ts'
import { chainRootHash } from '../src/refresh/kernel/refresh-chain.ts'
import { openWorkspaceSnapshot } from '../src/workspace-snapshot/contract/index.ts'
import { normalizeSnapshotPathKey, resolveSnapshotWorkspaceRoot } from '../src/workspace-snapshot/runtime/paths.ts'
import { isTransientFileBusyError, RebuildBusyError, retryWhileFileBusy } from '../src/workspace-snapshot/runtime/rebuild-lock.ts'
import {
  cacheKeyOf,
  closeSnapshotLibraries,
  handleOf,
  setSnapshotLibraryOpenerForTest,
} from '../src/refresh/rooms/host/snapshot-library-handles.ts'
import { SNAPSHOT_WRITE_RETRY_FIRST_MS } from '../src/shared/time-config/src/values.ts'

function withTempDir(fn: (dir: string) => void | Promise<void>): void | Promise<void> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'win-snap-fix-'))
  const cleanup = () => {
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* Windows 瞬时占用不影响断言结论 */ }
  }
  try {
    const out = fn(dir)
    if (out && typeof (out as Promise<void>).then === 'function') {
      return (out as Promise<void>).finally(cleanup)
    }
    cleanup()
  } catch (error) {
    cleanup()
    throw error
  }
}

test('1a. workspaceKeyOf 与 chainRootHash 折叠 Windows 盘符大小写并保留 UNC/POSIX 原样', () => {
  // Windows 非 UNC 盘符：大小写与斜杠方向必须落进同一把键。
  assert.equal(workspaceKeyOf('D:\\Code\\WeiShu_main'), workspaceKeyOf('d:\\Code\\WeiShu_main'))
  assert.equal(workspaceKeyOf('D:/Code/WeiShu_main'), workspaceKeyOf('d:\\code\\weishu_main'))
  assert.equal(workspaceKeyOf('\\\\?\\D:/Code/WeiShu_main'), workspaceKeyOf('\\\\?\\d:\\code\\weishu_main'))
  // 反证契约：workspaceKeyOf 保留尾斜杠差异（守住 verify-refresh-workspace-key.ts）。
  assert.notEqual(workspaceKeyOf('D:\\Code\\WeiShu_main\\'), workspaceKeyOf('d:\\code\\weishu_main'))

  // chainRootHash 对 Windows 盘符大小写、斜杠方向、尾斜杠全部归一到同一份 16 位指纹。
  const expectedHash = chainRootHash('d:\\code\\weishu_main')
  assert.match(expectedHash, /^[0-9a-f]{16}$/)
  assert.equal(chainRootHash('D:\\Code\\WeiShu_main'), expectedHash)
  assert.equal(chainRootHash('d:\\Code\\WeiShu_main'), expectedHash)
  assert.equal(chainRootHash('D:/Code/WeiShu_main/'), expectedHash)
  assert.equal(chainRootHash('\\\\.\\C:/Work/Alpha'), chainRootHash('\\\\.\\c:\\work\\alpha'))

  // UNC 与 POSIX 保持大小写敏感，绝不误合并。
  assert.notEqual(workspaceKeyOf('\\\\wsl.localhost\\Ubuntu\\Repo'), workspaceKeyOf('\\\\wsl.localhost\\ubuntu\\repo'))
  assert.notEqual(chainRootHash('\\\\server\\Share\\Repo'), chainRootHash('\\\\server\\share\\repo'))
  assert.notEqual(chainRootHash('//wsl.localhost/Ubuntu/Repo'), chainRootHash('//wsl.localhost/ubuntu/repo'))
  assert.notEqual(chainRootHash('/work/Alpha'), chainRootHash('/work/alpha'))
})

test('1b. resolveWorkspaceRoot 对 Windows realpath 返回的大写盘符重新归一', async () => {
  const winPlat = { os: 'win32', path: path.win32 }
  const norm = normalizeWorkspacePath('D:\\Code\\WeiShu_main', winPlat)
  assert.equal(norm, 'd:\\code\\weishu_main')
  const res = await resolveWorkspaceRoot(norm, {
    platform: winPlat,
    getFs: () => ({
      realpath: async () => 'D:\\Code\\WeiShu_main',
      lstat: async (p: string) => p.toLowerCase() === 'd:\\code\\weishu_main\\docs\\agents\\workspace.yaml',
    }),
  })
  assert.equal(res.root, 'd:\\code\\weishu_main')
  assert.equal(res.source, 'record')
})

test('1c. 快照库 identityMatches 兼容存量库盘符大小写，不触发 identity-mismatch 重建', () => {
  withTempDir((dir) => {
    const dbPath = path.join(dir, 'markdown.sqlite')
    const upperRoot = 'D:\\Code\\WeiShu_main'
    const lowerRoot = 'd:\\code\\weishu_main'
    assert.equal(normalizeSnapshotPathKey('D:/Code/WeiShu_main/'), lowerRoot)
    assert.equal(normalizeSnapshotPathKey('\\\\wsl.localhost\\Ubuntu\\Repo'), '\\\\wsl.localhost\\Ubuntu\\Repo')
    assert.equal(normalizeSnapshotPathKey('acme/widgets'), 'acme/widgets')

    const first = openWorkspaceSnapshot({
      workspaceRoot: upperRoot,
      backend: 'markdown',
      repoIdentity: upperRoot,
      dbPath,
      storageKind: 'local',
      now: () => 1762300000000,
    })
    first.handle.ingest({
      startMergeVersion: 0,
      writes: [{
        effortId: 'demo',
        key: '01',
        groups: {
          row: { completeness: 'complete', value: { type: 'issue', title: '保留下来的票', state: 'open', updatedAtMs: 10 } },
        },
      }],
    })
    first.handle.close()

    // 模拟旧版本写进 meta 的大写盘符与正斜杠写法。
    const raw = new DatabaseSync(dbPath)
    raw.prepare('UPDATE meta SET workspace_root = ?, repo_identity = ? WHERE id = 1')
      .run('D:/Code/WeiShu_main/', 'D:\\Code\\WeiShu_main')
    raw.close()

    const reopened = openWorkspaceSnapshot({
      workspaceRoot: lowerRoot,
      backend: 'markdown',
      repoIdentity: lowerRoot,
      dbPath,
      storageKind: 'local',
      now: () => 1762300001000,
    })
    assert.equal(reopened.diagnostics.some((d) => d.code === 'identity-mismatch-rebuilt'), false)
    assert.equal(reopened.handle.getMergeVersion(), 1)
    assert.equal(reopened.handle.readList({ state: 'all' }).issues[0]?.row.title, '保留下来的票')
    reopened.handle.close()

    // resolveSnapshotWorkspaceRoot 也必须归一盘符大小写。
    const ws = path.join(dir, 'ws')
    mkdirSync(path.join(ws, 'docs', 'agents'), { recursive: true })
    writeFileSync(path.join(ws, 'docs', 'agents', 'workspace.yaml'), 'backend: markdown\n', 'utf8')
    const resolved = resolveSnapshotWorkspaceRoot(ws)
    if (process.platform === 'win32') {
      assert.equal(resolved, resolved.toLowerCase())
    }
  })
})

test('2a. 瞬时文件竞争错误走重试且不误判为永久只读，真正只读错误不重试', () => {
  const errWith = (code: string, message: string, errcode?: number) => Object.assign(new Error(message), { code, ...(errcode !== undefined ? { errcode } : null) })

  assert.equal(isTransientFileBusyError(errWith('EPERM', 'operation not permitted')), true)
  assert.equal(isTransientFileBusyError(errWith('EBUSY', 'resource busy')), true)
  assert.equal(isTransientFileBusyError(errWith('SQLITE_BUSY', 'database is locked', 5)), true)
  assert.equal(isTransientFileBusyError(new Error('unable to open database file')), true)
  assert.equal(isTransientFileBusyError(errWith('EROFS', 'read-only file system')), false)
  assert.equal(isTransientFileBusyError(errWith('EACCES', 'permission denied')), false)
  assert.equal(isTransientFileBusyError(errWith('SQLITE_READONLY', 'attempt to write a readonly database')), false)
  assert.equal(isTransientFileBusyError(new RebuildBusyError()), false)

  let calls = 0
  const ok = retryWhileFileBusy(() => {
    calls += 1
    if (calls < 3) throw errWith('EPERM', 'transient windows lock')
    return 'recovered'
  })
  assert.equal(ok, 'recovered')
  assert.equal(calls, 3)

  let roCalls = 0
  assert.throws(() => {
    retryWhileFileBusy(() => {
      roCalls += 1
      throw errWith('EROFS', 'read-only file system')
    })
  }, /read-only/)
  assert.equal(roCalls, 1)
})

test('2b. snapshot-library-handles 归一缓存键并对本地 readonly 句柄冷却/写前升级', async () => {
  assert.equal(
    cacheKeyOf({ workspaceRoot: 'D:\\Code\\WeiShu_main', backend: 'markdown', repoIdentity: 'D:\\Code\\WeiShu_main' }),
    cacheKeyOf({ workspaceRoot: 'd:/code/weishu_main/', backend: 'markdown', repoIdentity: 'd:\\code\\weishu_main' }),
  )
  assert.notEqual(
    cacheKeyOf({ workspaceRoot: '\\\\server\\Share\\A', backend: 'markdown', repoIdentity: '\\\\server\\Share\\A' }),
    cacheKeyOf({ workspaceRoot: '\\\\server\\share\\a', backend: 'markdown', repoIdentity: '\\\\server\\share\\a' }),
  )

  let openCount = 0
  let closedIds: string[] = []
  let modePlan: Array<'readonly' | 'writable'> = ['readonly', 'writable']
  let storageKind: 'local' | 'network' = 'local'
  const makeFake = (id: string, mode: 'readonly' | 'writable', kind: 'local' | 'network') => ({
    mode,
    storageKind: kind,
    legacyWriterBlocked: false,
    id,
    close() { closedIds.push(id) },
    getDiagnostics: () => [],
    getMergeVersion: () => 0,
    readSyncBookkeeping: () => ({ watermarkMs: 0, generation: 0, pending: [], fullEnumerationMs: 0 }),
    readCounts: () => ({ total: 0, open: 0, closed: 0, takeable: 0, blocked: 0, claimed: 0, completeness: 'known' as const }),
    readStorageStats: () => ({ bytes: 0, rows: 0, storageKind: kind }),
    readList: () => ({ mergeVersion: 0, generatedAtMs: 0, issues: [] }),
    readIssueDetail: () => ({ mergeVersion: 0, generatedAtMs: 0, issue: null }),
    readContainerProjection: () => ({ mergeVersion: 0, generatedAtMs: 0, container: null, issues: [] }),
    readChangeSet: () => ({ mergeVersion: 0, generatedAtMs: 0, full: false, reason: null, changes: [], missing: [] }),
    ingest: () => ({ committed: mode === 'writable', mergeVersion: 0, ...(mode === 'readonly' ? { reason: 'readonly' as const } : null) }),
    writeSyncBookkeeping: () => ({ committed: mode === 'writable', state: { watermarkMs: 0, generation: 0, pending: [], fullEnumerationMs: 0 } }),
    markMissing: () => ({ committed: mode === 'writable', mergeVersion: 0, marked: 0 }),
    rebuild: () => {},
  }) as any

  try {
    setSnapshotLibraryOpenerForTest(async () => {
      openCount += 1
      const nextMode = modePlan.shift() ?? 'writable'
      return { handle: makeFake('h-' + openCount, nextMode, storageKind) }
    })

    const key = { workspaceRoot: 'D:\\Code\\WeiShu_main', backend: 'markdown', repoIdentity: 'D:\\Code\\WeiShu_main' }
    const t0 = 1_000_000
    const h1 = await handleOf(key, { at: t0 })
    assert.equal(h1?.mode, 'readonly')
    assert.equal(openCount, 1)

    // 冷却期内普通命中不重开，避免高频抖动。
    const h2 = await handleOf({ workspaceRoot: 'd:/code/weishu_main/', backend: 'markdown', repoIdentity: 'd:\\code\\weishu_main' }, { at: t0 + 1000 })
    assert.equal(h2, h1)
    assert.equal(openCount, 1)

    // 冷却期结束后自动升级为可写，并关闭旧的只读句柄。
    const h3 = await handleOf(key, { at: t0 + SNAPSHOT_WRITE_RETRY_FIRST_MS + 1 })
    assert.equal(h3?.mode, 'writable')
    assert.equal(openCount, 2)
    assert.deepEqual(closedIds, ['h-1'])

    // preferWritable 写前检测可忽略冷却直接尝试升级。
    closeSnapshotLibraries()
    openCount = 0
    closedIds = []
    modePlan = ['readonly', 'writable']
    const h4 = await handleOf(key, { at: t0 })
    assert.equal(h4?.mode, 'readonly')
    const h5 = await handleOf(key, { at: t0 + 10, preferWritable: true })
    assert.equal(h5?.mode, 'writable')
    assert.equal(openCount, 2)
    assert.deepEqual(closedIds, ['h-1'])

    // 网络盘只读句柄由租约控制，不得自动重开升级。
    closeSnapshotLibraries()
    openCount = 0
    closedIds = []
    storageKind = 'network'
    modePlan = ['readonly', 'writable']
    const net1 = await handleOf(key, { at: t0 })
    const net2 = await handleOf(key, { at: t0 + SNAPSHOT_WRITE_RETRY_FIRST_MS * 10, preferWritable: true })
    assert.equal(net1, net2)
    assert.equal(net2?.mode, 'readonly')
    assert.equal(openCount, 1)
  } finally {
    setSnapshotLibraryOpenerForTest(null)
  }
})

test('3. 拒绝全 NULL 空壳 row 写入、清理失联骨架并过滤存量 NULL 脏行，保留正当边引用', () => {
  withTempDir((dir) => {
    const dbPath = path.join(dir, 'markdown.sqlite')
    const opened = openWorkspaceSnapshot({
      workspaceRoot: dir,
      backend: 'markdown',
      repoIdentity: dir,
      dbPath,
      storageKind: 'local',
      now: () => 1762300000000,
    })
    const { handle } = opened

    // 1) 同目录 map.md + spec.md 均 key='00'：全 NULL 空壳写入既不新增脏行，也不覆盖合法 map.md 行。
    const mapRes = handle.ingest({
      startMergeVersion: 0,
      writes: [
        {
          effortId: 'three-power-merge',
          key: '00',
          groups: {
            row: { completeness: 'complete', value: { type: 'map', title: '三权合并地图', state: 'open', updatedAtMs: 100 } },
          },
        },
        {
          effortId: 'three-power-merge',
          key: '00',
          groups: {
            row: { completeness: 'complete', value: { type: null, state: null, title: null, updatedAtMs: 200 } },
          },
        },
      ],
    })
    assert.equal(mapRes.committed, true)
    assert.equal(handle.readList({ state: 'all' }).issues.length, 1)
    assert.equal(handle.readList({ state: 'all' }).issues[0]?.row.type, 'map')
    assert.equal(handle.readList({ state: 'all' }).issues[0]?.row.title, '三权合并地图')

    // 2) 全新 key 的全 NULL 空壳写入：不建行、不推进版本。
    const vBefore = handle.getMergeVersion()
    const shellOnly = handle.ingest({
      startMergeVersion: vBefore,
      writes: [{
        effortId: 'empty-dir',
        key: '00',
        groups: { row: { completeness: 'complete', value: { type: null, state: null, title: null } } },
      }],
    })
    assert.equal(shellOnly.committed, true)
    assert.equal(handle.getMergeVersion(), vBefore)
    assert.equal(handle.readIssueDetail({ effortId: 'empty-dir', key: '00' }).issue, null)

    // 3) 正当引用骨架仍可保留；边被清空后失联全 NULL 骨架行自动清理。
    handle.ingest({
      startMergeVersion: handle.getMergeVersion(),
      writes: [{
        effortId: 'three-power-merge',
        key: '01',
        groups: {
          row: { completeness: 'complete', value: { type: 'issue', title: '子票 01', state: 'open', updatedAtMs: 100 } },
          parents: { completeness: 'complete', value: ['99'] },
        },
      }],
    })
    assert.equal(handle.readIssueDetail({ effortId: 'three-power-merge', key: '99' }).issue?.referenceSkeleton, true)
    assert.equal(handle.readList({ state: 'all' }).issues.some((i) => i.key === '99'), false)

    handle.ingest({
      startMergeVersion: handle.getMergeVersion(),
      writes: [{
        effortId: 'three-power-merge',
        key: '01',
        groups: { parents: { completeness: 'complete', value: [] } },
      }],
    })
    assert.equal(handle.readIssueDetail({ effortId: 'three-power-merge', key: '99' }).issue, null)

    // 4) 存量脏行（issue_group='row' 但 type/state 全为 NULL）在列表/计数/变化集中均被过滤。
    handle.close()
    const raw = new DatabaseSync(dbPath)
    raw.prepare(
      'INSERT INTO issue (effort_id, key, type, title, state, first_seen_ms, last_seen_ms, last_change_version) VALUES (?, ?, NULL, NULL, NULL, 1, 1, 999)',
    ).run('three-power-merge', 'dirty-00')
    const dirtyId = Number((raw.prepare('SELECT issue_id FROM issue WHERE effort_id = ? AND key = ?').get('three-power-merge', 'dirty-00') as { issue_id: number }).issue_id)
    raw.prepare(
      "INSERT INTO issue_group (issue_id, group_name, completeness, last_queried_ms, written_version) VALUES (?, 'row', 'complete', 1, 1)",
    ).run(dirtyId)
    raw.close()

    const reopened = openWorkspaceSnapshot({
      workspaceRoot: dir,
      backend: 'markdown',
      repoIdentity: dir,
      dbPath,
      storageKind: 'local',
      now: () => 1762300002000,
    })
    assert.equal(reopened.handle.readList({ state: 'all' }).issues.some((i) => i.key === 'dirty-00'), false)
    assert.equal(reopened.handle.readCounts().total, 2)
    assert.equal(reopened.handle.readChangeSet({ sinceVersion: 0, maxRows: 100, maxAgeMs: 0 }).changes.some((i) => i.key === 'dirty-00'), false)
    reopened.handle.close()
  })
})
