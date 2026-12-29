// src/refresh/rooms/host/snapshot-library-handles.ts —— 快照库句柄的缓存与开关（#1863 立起，#1888 拆出）
//
// 为什么单列：宿主侧的快照库门面（snapshot-library.ts）贴着 350 有效行上限，而 #1888 要往门面上
// 加「同步簿记读写、变化行提交、差分基线」四个口。句柄缓存这件事与那些新口无关，搬出来之后
// 门面只留业务读写，句柄这件事仍然只有一份实现。
//
// 约定：
//   1. 按 (工作区, 后端, 仓库身份) 懒开一个库句柄，最多同时留 MAX_HANDLES 个；淘汰时关掉最旧的。
//   2. 缓存句柄是为了让数据库连接只建一次（每次请求都开/关库会白付一次建连与 WAL 恢复的代价）。
//      #1932 起本地路径不再有租约心跳，缓存与「谁拿到写权」无关——本地所有窗口都能写；
//      只有网络盘路径上缓存句柄会顺带保住那份写者租约的心跳。
//   3. 日志出口由宿主注入；没注入就完全不记（与快照树 runtime/log.ts 的可选注入同一口径）。
/// <reference path="../../../workspace-snapshot/node-ambient.d.ts" />
import type {
  OpenWorkspaceSnapshotOptions,
  SnapshotBackend,
  WorkspaceSnapshotHandle,
} from '../../../workspace-snapshot/contract/types.js'
import { SNAPSHOT_WRITE_RETRY_FIRST_MS } from '../../../shared/time-config/src/values.js'

declare const process: { pid: number } | undefined

/** 开库实现的形状：门禁塞假句柄时也要满足它。 */
type SnapshotOpener = (options: OpenWorkspaceSnapshotOptions) => Promise<{ handle: WorkspaceSnapshotHandle }>

/** 快照树只暴露契约；开库这一句是本目录唯一一处动态 import 契约实现的地方。 */
async function defaultSnapshotOpener(options: OpenWorkspaceSnapshotOptions): Promise<{ handle: WorkspaceSnapshotHandle }> {
  const mod = await import('../../../workspace-snapshot/contract/index.js')
  return mod.openWorkspaceSnapshot(options)
}

/**
 * 当前的开库实现。生产永远是 defaultSnapshotOpener，只有门禁会换掉它去塞一个假句柄。
 * 为什么留这个口：要验「写回执失败 → 重试 → 置落后态」这条链路，得让 ingest 按门禁的剧本回
 * write-failed；真库上造一次事务失败要么靠权限、要么靠并发，既慢又不稳定。
 */
let openSnapshot: SnapshotOpener = defaultSnapshotOpener

/**
 * 门禁专用：换掉开库实现（传 null 还原）。换的时候顺手清空已缓存的句柄，避免上一个用例开出来的
 * 真句柄继续被命中、假句柄根本没生效。生产代码不调用。
 */
export function setSnapshotLibraryOpenerForTest(opener: SnapshotOpener | null): void {
  openSnapshot = (typeof opener === 'function') ? opener : defaultSnapshotOpener
  closeSnapshotLibraries()
}

/** 同一工作区最多同时留几个库句柄；工作区一般只有一个，留 4 是给多仓库/多后端切换。 */
export const MAX_HANDLES = 4

/** 开库身份：三个格一起决定库文件与句柄，缺一个都会串工作区。 */
export interface SnapshotLibraryKey {
  workspaceRoot: string
  backend: string
  repoIdentity: string
}

interface HandleEntry {
  handle: WorkspaceSnapshotHandle
  key: string
  /** 若缓存的是本地磁盘上的只读降级句柄，记录上次尝试升级为可写的时刻；非只读或网络盘为 null。 */
  readonlySince: number | null
  /** 正在进行的只读→可写升级任务：并发调用共享同一趟探测，避免重复开库与互关活句柄。 */
  upgrading: Promise<void> | null
  /** 已被 LRU 淘汰或统一关闭：异步升级返回后据此直接关闭新开句柄，避免泄漏与回写废条目。 */
  closed: boolean
}

/** 可选的取句柄参数：允许写前强制尝试升级本地只读句柄，或由测试注入当前时刻。 */
export interface HandleOfOptions {
  preferWritable?: boolean
  at?: number
}

const handles = new Map<string, HandleEntry>()
const inFlightOpens = new Map<string, Promise<WorkspaceSnapshotHandle | null>>()
let cacheGeneration = 0
let leaseSeq = 0

/** #1869：快照库四族事件（开库、租约、写入、损坏重建）的出口；由宿主装配时注入。 */
export type SnapshotLogSink = (level: string, event: string, fields: Record<string, unknown>) => void
let logSink: SnapshotLogSink | null = null

/** 接上日志出口。传 null 关掉（门禁与测试用）。 */
export function setSnapshotLogSink(sink: SnapshotLogSink | null): void {
  logSink = sink
}

/**
 * 仅对 Windows 非 UNC 盘符路径（含 \\?\X:\ 与 \\.\X:\ 前缀）统一斜杠方向、去尾斜杠并折叠小写，
 * 确保同一工作区的不同盘符大小写命中同一缓存句柄与落后态键；UNC 与 POSIX 保持原样。
 */
function normalizeCachePart(raw: string): string {
  const text = String(raw || '').trim()
  if (!text) return ''
  const isExtendedDrive = /^\\\\[?.][\\/][A-Za-z]:/.test(text) || /^\/\/[?.][\\/][A-Za-z]:/.test(text)
  const isDrive = /^[A-Za-z]:[\\/]/.test(text) || /^[A-Za-z]:$/.test(text)
  if (!isDrive && !isExtendedDrive) return text
  let out = text.replace(/\//g, '\\')
  const isRoot = /^[A-Za-z]:\\$/.test(out) || /^\\\\[?.]\\[A-Za-z]:\\$/.test(out)
  if (!isRoot) {
    while (out.length > 3 && out.endsWith('\\') && !/^\\\\[?.]\\[A-Za-z]:\\$/.test(out)) {
      out = out.slice(0, -1)
    }
  }
  return out.toLowerCase()
}

/**
 * 库身份三格 → 缓存键。导出给 snapshot-library-behind.ts 用：落后状态必须与句柄缓存认同一把钥匙，
 * 两边各拼一份迟早会漂成「句柄说这个库、状态记那个库」。
 */
export function cacheKeyOf(input: SnapshotLibraryKey): string {
  return [normalizeCachePart(input.workspaceRoot), input.backend, normalizeCachePart(input.repoIdentity)].join('\u0000')
}

export function supportedBackend(backend: string): backend is SnapshotBackend {
  return backend === 'github' || backend === 'gitlab' || backend === 'gitea' || backend === 'markdown'
}

/** 调用底层开库实现，供首次开库与本地只读句柄升级复用。 */
async function openLibraryHandle(input: SnapshotLibraryKey): Promise<WorkspaceSnapshotHandle | null> {
  try {
    leaseSeq += 1
    const pid = (typeof process !== 'undefined' && process) ? process.pid : 0
    const opened = await openSnapshot({
      workspaceRoot: input.workspaceRoot,
      backend: input.backend as SnapshotBackend,
      repoIdentity: input.repoIdentity,
      // 写者标识只在网络盘路径上被写进 meta 的租约（本地路径根本不写租约，这一格不参与判断）。
      // 前缀用 rw-：旧代码的标识形如 refresh-… / snapshot:…，排查网络盘租约冲突时一眼能分出
      // 「这是读写锁版本写下的」还是「旧版本留下的」。改前缀只影响日志与排查，不影响判断。
      leaseOwner: 'rw-' + pid + '-' + leaseSeq,
      // 必须实时读取当前时钟，不能捕获开库那一刻的时间戳，否则后续写入的 last_queried_ms 会冻结。
      now: () => Date.now(),
      ...(logSink ? { logEvent: logSink as any } : null),
    })
    return opened.handle
  } catch {
    return null
  }
}

/** 判断缓存条目是否属于可尝试冷却升级的本地磁盘只读句柄（网络盘只读由租约控制，不在此自动升级）。 */
function isUpgradeableLocalReadonly(entry: HandleEntry): boolean {
  return entry.handle.mode === 'readonly' && entry.handle.storageKind === 'local'
}

/** 拿一个可用的句柄；开不出来回 null（首屏不许因为库不可用而空，调用方会回落在线路径）。 */
export async function handleOf(input: SnapshotLibraryKey, options?: HandleOfOptions): Promise<WorkspaceSnapshotHandle | null> {
  if (!input.workspaceRoot || !supportedBackend(input.backend)) return null
  const key = cacheKeyOf(input)
  const at = (options && typeof options.at === 'number' && Number.isFinite(options.at)) ? options.at : Date.now()
  const hit = handles.get(key)
  if (hit) {
    // Map 的插入顺序当 LRU：每次命中挪到队尾。
    handles.delete(key)
    handles.set(key, hit)
    if (hit.upgrading) {
      await hit.upgrading
      if (hit.closed || handles.get(key) !== hit) return handles.get(key)?.handle ?? null
      return hit.handle
    }
    if (isUpgradeableLocalReadonly(hit)) {
      // 时钟回拨时重置冷却起点，避免只读句柄被卡在未来时间戳上长期无法重试升级。
      if (hit.readonlySince === null || at < hit.readonlySince) hit.readonlySince = at
      const elapsed = at - hit.readonlySince >= SNAPSHOT_WRITE_RETRY_FIRST_MS
      if (options?.preferWritable === true || elapsed) {
        const startGen = cacheGeneration
        const upgradePromise = (async (): Promise<void> => {
          // 先开新句柄、确认已可写再替换并关闭旧句柄，避免升级失败或并发竞争时把活句柄弄丢。
          const upgraded = await openLibraryHandle(input)
          if (hit.closed || cacheGeneration !== startGen || handles.get(key) !== hit) {
            if (upgraded) {
              try { upgraded.close() } catch { /* 缓存已关闭或条目已淘汰，丢弃新句柄防止泄漏 */ }
            }
            return
          }
          if (upgraded && upgraded.mode === 'writable') {
            const oldHandle = hit.handle
            hit.handle = upgraded
            hit.readonlySince = null
            try { oldHandle.close() } catch { /* 幂等关闭旧只读句柄 */ }
          } else {
            if (upgraded) {
              try { upgraded.close() } catch { /* 仍为只读，丢弃本次探测句柄 */ }
            }
            if (isUpgradeableLocalReadonly(hit)) hit.readonlySince = at
          }
        })().finally(() => {
          if (hit.upgrading === upgradePromise) hit.upgrading = null
        })
        hit.upgrading = upgradePromise
        await upgradePromise
        if (hit.closed || handles.get(key) !== hit) return handles.get(key)?.handle ?? null
      }
    }
    return hit.handle
  }
  const existingOpen = inFlightOpens.get(key)
  if (existingOpen) return existingOpen
  const startGen = cacheGeneration
  const openPromise = (async (): Promise<WorkspaceSnapshotHandle | null> => {
    const openedHandle = await openLibraryHandle(input)
    if (!openedHandle) return null
    if (cacheGeneration !== startGen) {
      try { openedHandle.close() } catch { /* 等待期间已统一关闭缓存，丢弃迟到句柄 */ }
      return null
    }
    const existingEntry = handles.get(key)
    if (existingEntry) {
      try { openedHandle.close() } catch { /* 已有条目占住该键，避免重复句柄泄漏 */ }
      return existingEntry.handle
    }
    while (handles.size >= MAX_HANDLES) {
      const oldestKey = handles.keys().next().value as string | undefined
      if (oldestKey === undefined) break
      const oldest = handles.get(oldestKey)
      handles.delete(oldestKey)
      if (oldest) {
        oldest.closed = true
        try { oldest.handle.close() } catch (e) { /* 关不掉也不影响新句柄 */ }
      }
    }
    const readonlySince = openedHandle.mode === 'readonly' && openedHandle.storageKind === 'local' ? at : null
    handles.set(key, { handle: openedHandle, key, readonlySince, upgrading: null, closed: false })
    return openedHandle
  })().finally(() => {
    if (inFlightOpens.get(key) === openPromise) inFlightOpens.delete(key)
  })
  inFlightOpens.set(key, openPromise)
  return openPromise
}

/** 测试与进程收尾用：关掉所有缓存句柄；之后再用会重新开库。 */
export function closeSnapshotLibraries(): void {
  cacheGeneration += 1
  inFlightOpens.clear()
  for (const entry of handles.values()) {
    entry.closed = true
    try { entry.handle.close() } catch (e) { /* 幂等关闭 */ }
  }
  handles.clear()
}

/** 当前缓存的句柄数（测试断言句柄上限用）。 */
export function snapshotLibraryHandleCount(): number {
  return handles.size
}
