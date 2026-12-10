// src/server/assembly.ts —— 全仓唯一的 Sidecar 静态装配点。
//
// 职责：
// 1. 启动最顶部执行 Node / Electron / node:sqlite 运行时自检（runStartupRuntimeCheck），绝不静默降级；
// 2. 通过标准 ESM 静态 import 一次性装齐 4+1 原生宿主端口、单点日志器、内存强类型设置总线、
//    四后端注册表、SQLite 快照库门面、刷新出站闸与配额账本、单核视野模型（上限 2 个工作区根）、
//    双语技能文档阅读与探测、工作区与设置电话，以及 10 个 deck_* 工具执行入口；
// 3. 全程不读不写 HostCtx，不向 globalThis 写入任何全局单例槽，并在 dispose() 时干净释放所有资源。

import { randomUUID } from 'node:crypto'
import { rm as nodeRm } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

import { createNativeHostPorts } from './ports/index.js'
import type { CreateNativeHostPortsOptions, NativeHostPorts } from './ports/types.js'
import { runStartupRuntimeCheck, type SqliteProbeFn } from './runtime-check.js'

import type { RuntimeHealthInfo } from '../shared/api-contract/index.js'
import { MATT_SKILL_PROBE_NAMES } from '../shared/matt-skills.js'
import { SHELL_RESOLVE_TIMEOUT_MS, DECK_LOCAL_READ_TIMEOUT_MS } from '../shared/time-config/src/values.js'

import { createLogFromPackage } from '../host/logFromPackage.js'
import { createPlatform, type Platform } from '../host/platform/index.js'
import { createPlatformChannel } from '../host/platformChannel.js'
import { createBootstrap } from '../host/bootstrap.js'
import { createSkillProbe } from '../host/skillProbe.js'
import { createSkillDoc } from '../host/skillDoc.js'
import { createSettingsPhones } from '../host/settingsPhones.js'
import { readLocalSettings, writeLocalSettings } from '../host/configStore.js'
import { canonicalWorkspaceKey, forgetWorkspaceRootCache } from '../host/workspaceKey.js'
import { createNotifications } from '../host/notifications.js'
import { createIssuePage } from '../host/issuePage.js'
import { createMapTickets } from '../host/mapTickets.js'
import { createMapBody } from '../host/mapBody.js'
import { createTicketGrouping } from '../host/ticketGrouping.js'
import { createSessionLifecycle } from '../host/sessionLifecycle.js'
import { createRemotePredicates } from '../host/remotePredicates.js'
import { createSnapshotEnvelope, createOwnWorkRoutePhone } from '../host/snapshotEnvelope.js'
import { createHandoffClaim } from '../host/handoffClaim.js'
import { createPickerShell } from '../host/pickerShell.js'
import { createVersionControl } from '../host/versionControl.js'

import { createRegistry } from '../tracker/registry/core.js'
import { loadBuiltinBackendModules } from '../tracker/registry/builtins.js'
import type { BackendContext, SandboxFs } from '../tracker/contract/contexts.js'
import type { BudgetKind } from '../tracker/contract/budget-model.js'

import {
  openWorkspaceSnapshot,
  type OpenWorkspaceSnapshotOptions,
  type OpenWorkspaceSnapshotResult,
  type WorkspaceSnapshotHandle,
} from '../workspace-snapshot/contract/index.js'

import {
  recordIssueRows,
  readSnapshotReplay,
  readSnapshotCounts,
  readIssueDetail,
  recordIssueDetail,
  readContainerProjection,
  readSnapshotDiagnostics,
  readSnapshotLibraryHealth,
  readLibraryVersion,
  readLibraryChangeSet,
  readLibraryStorageStats,
  readLibraryBehind,
  closeSnapshotLibraries,
  setSnapshotLogSink,
  snapshotLibraryHandleCount,
} from '../refresh/rooms/host/snapshot-library.js'
import { createLedger } from '../refresh/rooms/host/quota-ledger.js'
import { createGate } from '../refresh/rooms/host/refresh-gate.js'
import { createBudgetModel } from '../refresh/rooms/host/budget-model.js'
import { createBudgetState } from '../refresh/rooms/host/budget-state.js'
import { createAttention } from '../refresh/rooms/host/host-attention.js'
import { createRepoKeys } from '../refresh/rooms/host/git-execution.js'
import { createNotificationStore } from '../refresh/rooms/host/notification-store.js'
import { createOutboundControl } from '../refresh/rooms/host/outbound-control.js'
import { createLazyWorkRouteBindings, createWorkRouteTableReadout, WORK_ROUTE_TABLE_FIELD } from '../refresh/rooms/host/work-route-readout.js'
import { createSessionOpener } from '../refresh/rooms/host/session-opener.js'
import { createIssueList } from '../refresh/rooms/host/issue-list-fetch.js'
import { createSessionSnapshot } from '../refresh/rooms/host/session-snapshot-cache.js'
import { createSessionRefresh } from '../refresh/rooms/host/session-refresh-schedule.js'
import { createSnapshotReadChannels } from '../refresh/rooms/host/snapshot-read-channels.js'
import { createCommentThreads } from '../refresh/rooms/host/comment-thread-fetch.js'
import { createChainBackoff } from '../refresh/rooms/host/chain-backoff.js'
import { createDetectChain } from '../refresh/rooms/host/check-chain-evaluation.js'
import { createProbeHandler } from '../refresh/rooms/host/probe-handler.js'
import { createPatchWiring } from '../refresh/rooms/host/patch-wiring.js'
import { workspaceKeyOf, hash8 } from '../refresh/contract/workspace-keys.js'
import { hostTimers } from '../refresh/contract/host-timer-ports.js'
import * as hostBudget from '../refresh/kernel/host-budget.js'
import * as toolCost from '../refresh/kernel/tool-call-budget.js'
import { createDeckToolsForHost } from '../refresh/registry/deck-tool-bridge.js'
import { createWorkspaceCwd } from '../host/workspaceCwd.js'

import { createDeckExec, type DeckExecResult } from '../deck/registration/host-delegate.js'
import { withCap } from '../deck/shell/capped-wait.js'
import { createFilePlanStore, planCursorDir } from '../deck/shell/plan-cursor.js'
import { parseWorkspaceFile, WORKSPACE_FILE_REL } from '../deck/shell/workspace-anchor.js'
import { noteDeckGate } from '../deck/shell/table-cell.js'

/** 设置变更监听器签名。 */
export type SettingsListener = (next: Record<string, unknown>) => void

/** 轻量强类型内存设置事件总线，取代全局单例槽。 */
export interface SettingsBus {
  subscribe(listener: SettingsListener): () => void
  emit(next: Record<string, unknown>): void
  getSnapshot(): Record<string, unknown> | null
  dispose(): void
}

/** 单点日志器对外接口（基于 dsh-log，失败时使用受控 stderr 降级实现）。 */
export interface SidecarLogger {
  isEnabled(level: string, event?: string): boolean
  log(level: string, event: string, fields?: Record<string, unknown>): unknown
  flushNow?(): Promise<void>
  release?(): void
  getSwitchState?(): { enabled: boolean }
  handleLogGetSwitch?(): Promise<{ ok: boolean; enabled: boolean }>
  handleLogSetSwitch?(args: { enabled?: unknown }): Promise<{ ok: boolean; enabled: boolean }>
  handleLogExport?(args: { date?: unknown; [key: string]: unknown }): Promise<Record<string, unknown>>
  handleLogClear?(args: { date?: unknown }): Promise<{ ok: boolean; removed: number }>
  handleLogBatch?(args: { entries?: unknown; droppedCount?: unknown }): Promise<unknown>
}

/** 内部统一日志回调口（供领域层与宿主各模块显式注入）。 */
export interface SidecarLogCtx {
  fire(level: string, event: string, fields?: unknown): void
  isEnabled(level: string): boolean
}

/** 快照库门面，统一封装句柄开库、读写投影与实例清理。 */
export interface SidecarSnapshotLibrary {
  openSnapshot(options: OpenWorkspaceSnapshotOptions): Promise<OpenWorkspaceSnapshotResult>
  recordIssueRows: typeof recordIssueRows
  readSnapshotReplay: typeof readSnapshotReplay
  readSnapshotCounts: typeof readSnapshotCounts
  readIssueDetail: typeof readIssueDetail
  recordIssueDetail: typeof recordIssueDetail
  readContainerProjection: typeof readContainerProjection
  readSnapshotDiagnostics: typeof readSnapshotDiagnostics
  readSnapshotLibraryHealth: typeof readSnapshotLibraryHealth
  readLibraryVersion: typeof readLibraryVersion
  readLibraryChangeSet: typeof readLibraryChangeSet
  readLibraryStorageStats: typeof readLibraryStorageStats
  handleCount(): number
  closeAll(): void
}

/** 单核视野模型门面，强制活跃工作区根上限（默认 2 个）。 */
export interface SidecarAttention {
  readonly maxActive: number
  reportAttention(windowId: string, cwd: string, visible: boolean, kind?: string): Promise<unknown>
  getActiveRoots(): string[]
  handleFocus(args: {
    windowId?: unknown
    workspaceRoot?: unknown
    kind?: unknown
    visible?: unknown
    lastHumanInputMs?: unknown
    atMs?: unknown
  }): Promise<unknown>
  forget(windowIdOrArgs: string | { windowId?: unknown }): Promise<unknown>
  isActive(root: string): boolean
  sweep(): unknown
  stateOf(): unknown
}

/** 技能定位、双语读取与探测入口集合。 */
export interface SidecarSkillsService {
  readonly probeNames: readonly string[]
  locate: NativeHostPorts['skills']['locate']
  readDoc(args: { name?: string; file?: string; skill?: string }): Promise<Record<string, unknown>>
  probeSkill(name: string, lang: string, cwd: string, opts?: { force?: boolean }): Promise<unknown>
  getMattSkillProbeNames(): Promise<string[]>
  getChainSkillNames(): Promise<string[]>
  invalidate(detail?: unknown): void
}

/** 10 个 deck_* 工具执行与元数据入口。 */
export interface SidecarDeckToolsService {
  readonly names: readonly string[]
  readonly definitions: readonly unknown[]
  readonly missing: readonly string[]
  readonly tools: Record<string, { definition: unknown; run: (exec: unknown, args: Record<string, unknown>) => Promise<unknown> }>
  exec(tool: string, args: Record<string, unknown>, session: { cwd: string; sessionId?: string }): Promise<DeckExecResult>
}

/** 宿主快照读取、刷新与增量变化门面（供 services/ 与兼容桥经 assembly 读取）。 */
export interface SidecarSnapshotOps {
  handleSnapshot(args: Record<string, unknown>): Promise<unknown>
  handleRefresh(args: Record<string, unknown>): Promise<unknown>
  handleSnapshotVersion(args: Record<string, unknown>): Promise<unknown>
  handleSnapshotChanges(args: Record<string, unknown>): Promise<unknown>
  handleContainerProjection(args: Record<string, unknown>): Promise<unknown>
  handleSnapshotStoreStats(args: Record<string, unknown>): Promise<unknown>
  handleProbe(args: Record<string, unknown>): Promise<unknown>
}

/** 宿主工单详情、评论、地图子票、交接与工作路线操作集合。 */
export interface SidecarTicketOps {
  handleIssueDetail(args: Record<string, unknown>): Promise<unknown>
  handleIssueComments(args: Record<string, unknown>): Promise<unknown>
  handleCommentIssue(args: Record<string, unknown>): Promise<unknown>
  handleMapTickets(args: Record<string, unknown>): Promise<unknown>
  handleIssuesPage(args: Record<string, unknown>): Promise<unknown>
  handleHandoffLatest(args: Record<string, unknown>): Promise<unknown>
  handleHandoffResolve(args: Record<string, unknown>): Promise<unknown>
  handleClaim(args: Record<string, unknown>): Promise<unknown>
  handleWorkRoute(args: Record<string, unknown>): Promise<unknown>
  readWorkRouteTable(args: { cwd?: string; sessionId?: string }): Promise<unknown>
}

/** 环境检查链与探测求值集合。 */
export interface SidecarChecksOps {
  handleDetect(args: Record<string, unknown>): Promise<unknown>
  handleChain(args: Record<string, unknown>): Promise<unknown>
  markChainWrite(): void
}

/** 本机目录/文件打开与选择器入口集合。 */
export interface SidecarPickerOps {
  handleOpenFolder(args: Record<string, unknown>): Promise<unknown>
  handlePickDirectory(args: Record<string, unknown>): Promise<unknown>
  handlePickFile(args: Record<string, unknown>): Promise<unknown>
  handleOpenPath(args: Record<string, unknown>): Promise<unknown>
}

/** 只读宿主能力访问口（不导出底层实现，避免上层越界引用房间）。 */
export interface SidecarHostAccess {
  getPlatform(): Promise<Platform | null>
  getTrackerRegistry(): Promise<unknown>
  getDetectionService(): Promise<unknown>
  getChoiceStore(): Promise<unknown>
  getDecisionFn(): Promise<unknown>
  getWorkspaceStore(): Promise<unknown>
  detectionExec(cmd: unknown, args: unknown, opts: unknown, via: unknown): Promise<unknown>
  openSession(cwd: unknown, opts?: unknown): Promise<unknown>
  getGateStats(): Record<string, unknown>
  budgetReadout(backendId: unknown): Promise<unknown>
}

export interface CreateSidecarAssemblyOptions extends CreateNativeHostPortsOptions {
  /** 可选覆盖 Node/Electron 版本来源（测试用）。 */
  versions?: Record<string, string | undefined>
  /** 可选注入 SQLite 运行时探针（测试用，模拟 SQLite 缺失或损坏）。 */
  probeSqlite?: SqliteProbeFn
  /** 可选注入自定义实例编号（缺省自动生成 UUID）。 */
  instanceId?: string
}

export interface SidecarAssembly {
  readonly instanceId: string
  readonly startedAt: number
  readonly runtime: RuntimeHealthInfo
  readonly ports: NativeHostPorts
  readonly settingsBus: SettingsBus
  readonly logger: SidecarLogger
  readonly logCtx: SidecarLogCtx
  readonly platform: Platform
  readonly trackerRegistry: ReturnType<typeof createRegistry>
  readonly snapshotLibrary: SidecarSnapshotLibrary
  readonly ledger: ReturnType<typeof createLedger>
  readonly gate: ReturnType<typeof createGate>
  readonly attention: SidecarAttention
  readonly notifications: ReturnType<typeof createNotifications>
  readonly settings: ReturnType<typeof createSettingsPhones>
  readonly workspace: ReturnType<typeof createWorkspaceCwd>
  readonly repoKeys: ReturnType<typeof createRepoKeys>
  readonly sessionLifecycle: ReturnType<typeof createSessionLifecycle>
  readonly issuePage: ReturnType<typeof createIssuePage>
  readonly mapTickets: ReturnType<typeof createMapTickets>
  readonly skills: SidecarSkillsService
  readonly deckTools: SidecarDeckToolsService
  readonly snapshotOps: SidecarSnapshotOps
  readonly ticketOps: SidecarTicketOps
  readonly checks: SidecarChecksOps
  readonly picker: SidecarPickerOps
  readonly hostAccess: SidecarHostAccess
  readonly versionControlDeps: {
    readonly subprocess: NativeHostPorts['process']
    readonly timer: unknown
    readonly fs: unknown
    readonly getPlatform: () => Promise<Platform | null>
    readonly DEFAULT_CWD: string
    readonly TIMEOUT_MS: number
    readonly gate: ReturnType<typeof createGate>
    readonly logCtx: SidecarLogCtx
    readonly getCacheDir: () => string
  }
  /** 获取进程内唯一的版本管理宿主实例（首次调用时懒初始化并缓存，保证长任务与写票据表进程内唯一）。 */
  getVersionControl(): Record<string, unknown>
  canonicalKey(raw: string): Promise<string>
  dispose(): Promise<void>
}

function createSettingsBus(): SettingsBus {
  const listeners = new Set<SettingsListener>()
  let snapshot: Record<string, unknown> | null = null
  let disposed = false

  return {
    subscribe(listener: SettingsListener): () => void {
      if (disposed || typeof listener !== 'function') {
        return () => {}
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    emit(next: Record<string, unknown>): void {
      if (disposed) return
      snapshot = next && typeof next === 'object' ? { ...next } : next
      for (const listener of Array.from(listeners)) {
        try {
          listener(next)
        } catch {
          // 单个订阅者抛错不应中断向其余订阅者广播设置变化
        }
      }
    },
    getSnapshot(): Record<string, unknown> | null {
      return snapshot ? { ...snapshot } : null
    },
    dispose(): void {
      disposed = true
      listeners.clear()
      snapshot = null
    },
  }
}

function parseGithubRepoUrl(url: unknown): { owner: string; name: string } | null {
  const s = String(url || '').trim()
  const m = s.match(/github\.com[\/:]([^\/\s]+)\/([^\/\s]+?)(?:\.git)?\s*$/)
  if (!m) return null
  return { owner: m[1], name: m[2] }
}

interface SidecarHostTimerService {
  timeout(handler: () => void, ms?: number): unknown
  timeout(ms: number): Promise<unknown>
  interval(fn: () => void, ms: number): () => void
}

function createFallbackLogger(stderrWrite: (line: string) => void): SidecarLogger {
  return {
    isEnabled(level: string): boolean {
      return level === 'error' || level === 'warn'
    },
    log(level: string, event: string, fields?: Record<string, unknown>): { ok: boolean } {
      if (level === 'error' || level === 'warn') {
        try {
          const payload = fields ? ` ${JSON.stringify(fields)}` : ''
          stderrWrite(`[mattskillsdeck:log:${level}] ${event}${payload}\n`)
        } catch {
          // 降级日志写入失败时静默返回，避免反向影响主业务
        }
      }
      return { ok: true }
    },
    async flushNow(): Promise<void> {},
    release(): void {},
  }
}

/**
 * 构建 Sidecar 进程级完整服务装配。
 *
 * 这是全仓唯一的静态后端装配点：以纯静态 ESM 导入组织全部核心域与端口，
 * 完全摆脱旧宿主 HostCtx 与 globalThis 全局单例槽。
 */
export async function createSidecarAssembly(options: CreateSidecarAssemblyOptions = {}): Promise<SidecarAssembly> {
  const instanceId = options.instanceId && options.instanceId.trim()
    ? options.instanceId.trim()
    : randomUUID()
  const startedAt = Date.now()
  const ports = createNativeHostPorts(options)

  // 1. 启动最顶部执行 Node / Electron / node:sqlite 运行时自检，结果暴露在 assembly.runtime 上
  const runtime = runStartupRuntimeCheck({
    stderrWrite: ports.env.stderrWrite,
    versions: options.versions,
    probeSqlite: options.probeSqlite,
  })

  // 2. 跟踪全部宿主活动计时器，确保 dispose() 时无残留句柄挂起事件循环
  const activeTimers = new Set<() => void>()
  function timeoutImpl(fnOrMs: number | (() => void), ms?: number): any {
    if (typeof fnOrMs === 'number') {
      return new Promise<void>((resolve) => {
        let cancelFn: (() => void) | null = null
        const wrappedCancel = (): void => {
          if (cancelFn) cancelFn()
          activeTimers.delete(wrappedCancel)
          resolve()
        }
        cancelFn = ports.timer.setTimeout(() => {
          activeTimers.delete(wrappedCancel)
          resolve()
        }, fnOrMs)
        activeTimers.add(wrappedCancel)
      })
    }
    let cancelFn: (() => void) | null = null
    const wrappedCancel = (): void => {
      activeTimers.delete(wrappedCancel)
      if (cancelFn) cancelFn()
    }
    cancelFn = ports.timer.setTimeout(() => {
      activeTimers.delete(wrappedCancel)
      fnOrMs()
    }, ms ?? 0)
    activeTimers.add(wrappedCancel)
    return wrappedCancel
  }
  const trackedTimerAdapter: SidecarHostTimerService = {
    timeout: timeoutImpl,
    interval(fn: () => void, ms: number): () => void {
      const cancelFn = ports.timer.setInterval(fn, ms)
      const wrappedCancel = (): void => {
        activeTimers.delete(wrappedCancel)
        cancelFn()
      }
      activeTimers.add(wrappedCancel)
      return wrappedCancel
    },
  }

  // 为兼容旧宿主/房间接口（FsSvc / SandboxFs），把同步 resolve 包装为 Promise<string> 桥接件
  const asyncFsBridge: SandboxFs & Omit<NativeHostPorts['fs'], 'resolve'> = {
    ...ports.fs,
    async resolve(rel: string, opts?: { cwd?: string }): Promise<string> {
      return ports.fs.resolve(rel, opts)
    },
    async stat(p: string) {
      return ports.fs.stat(p)
    },
    async lstat(p: string) {
      return ports.fs.lstat(p)
    },
    async listDir(p: string) {
      return ports.fs.listDir(p)
    },
    async mkdir(dir: string, opts?: unknown) {
      await ports.fs.mkdir(dir, opts as { recursive?: boolean } | undefined)
    },
    async rm(p: string, opts?: unknown) {
      await nodeRm(p, opts as { recursive?: boolean; force?: boolean } | undefined)
    },
    async unlink(p: string) {
      await ports.fs.unlink(p)
    },
    async rename(from: string, to: string) {
      await ports.fs.rename(from, to)
    },
    async writeText(p: string, text: string, ..._rest: unknown[]) {
      await ports.fs.writeText(p, text)
    },
  }

  // 3. 轻量强类型内存设置总线（彻底替代 globalThis 全局槽）
  const settingsBus = createSettingsBus()
  const homeResolver = options.homeDir
    ? (): string => options.homeDir as string
    : (): string => os.homedir()
  const envVars: Record<string, string | undefined> = options.env ?? process.env

  // 4. 原生平台适配器与四后端注册表
  const platform = await createPlatform({
    subprocess: ports.process,
    fs: asyncFsBridge,
    timer: trackedTimerAdapter,
    homedir: homeResolver,
    envVars,
  })

  // 单点日志开关代理（初始化 settings 后再接通真实配置读写）
  let settingsPhonesRef: ReturnType<typeof createSettingsPhones> | null = null
  let logger: SidecarLogger = createFallbackLogger(ports.env.stderrWrite)
  const logCtx: SidecarLogCtx = {
    isEnabled(level: string): boolean {
      try {
        return logger.isEnabled(level)
      } catch {
        return level === 'error' || level === 'warn'
      }
    },
    fire(level: string, event: string, fields?: unknown): void {
      try {
        if (!logger.isEnabled(level)) return
        const resolvedFields = typeof fields === 'function'
          ? (fields as () => Record<string, unknown>)()
          : ((fields && typeof fields === 'object' ? fields : {}) as Record<string, unknown>)
        logger.log(level, event, resolvedFields)
      } catch {
        // 日志发送异常不外泄
      }
    },
  }

  // 5. 创建单点设置电话，并绑定到内存 settingsBus（绝不读写 globalThis 全局槽）
  const settings = createSettingsPhones({
    getPlatform: async () => platform,
    readLocalSettings,
    writeLocalSettings,
    fs: ports.fs,
    logCtx,
    onSettingsChanged: (next: Record<string, unknown>) => {
      settingsBus.emit(next)
    },
    disableGlobalBus: true,
  })
  settingsPhonesRef = settings

  // 6. 单点创建 dsh-log 日志器（显式注入 cacheDir/fs/timer/switchSource，绝不写入 globalThis）
  try {
    const pkgLogger = await createLogFromPackage({
      fs: ports.fs,
      timer: trackedTimerAdapter,
      getCacheDir: () => ports.env.cacheDir,
      cacheDir: ports.env.cacheDir,
      getPlatform: async () => platform,
      DEFAULT_CWD: ports.env.dataDir,
      pluginVersion: ports.env.pluginVersion,
      switchSource: {
        get: async () => (settingsPhonesRef ? settingsPhonesRef.readDebugSwitchEnabled() : null),
        set: async (enabled: boolean) => (settingsPhonesRef ? settingsPhonesRef.writeDebugSwitchEnabled(enabled) : null),
      },
    })
    if (pkgLogger && typeof (pkgLogger as SidecarLogger).log === 'function') {
      logger = pkgLogger as SidecarLogger
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    ports.env.stderrWrite(`[mattskillsdeck:sidecar] logger init failed, using stderr fallback: ${msg}\n`)
  }

  // 7. 静态装配四后端注册表（仅经 tracker/registry/core 与 tracker/registry/builtins 门面）
  let platformChannelRef: ReturnType<typeof createPlatformChannel> | null = null
  const roomTimers = hostTimers(trackedTimerAdapter) as unknown as BackendContext['timers']
  const backendCtxForRooms: BackendContext = {
    platform: {
      path: platform.path,
      fs: asyncFsBridge,
      resolveExecutable: platform.resolveExecutable,
      getHome: async () => (await platform.getHome()) || '',
      env: {
        get: (name: string) => platform.env.get(name),
        has: (name: string) => platform.env.has(name),
      },
    },
    fs: asyncFsBridge,
    timers: roomTimers,
    exec: (cmd, args, opts) => {
      if (platformChannelRef) {
        return platformChannelRef.detectionExec(cmd, args, opts, 'backend') as ReturnType<BackendContext['exec']>
      }
      return Promise.resolve({ stdout: '', stderr: 'platformChannel 未完成初始化', code: -1 })
    },
    logEvent: (level, event, fields) => logCtx.fire(level, event, fields),
    isEnabled: logCtx.isEnabled,
    outbound: createOutboundControl(logCtx),
  }
  const trackerRegistry = createRegistry(backendCtxForRooms)
  const builtinModules = await loadBuiltinBackendModules()
  for (const mod of builtinModules) {
    try {
      trackerRegistry.register(mod)
    } catch {
      // 单个内置后端注册失败不阻塞其余后端
    }
  }

  // 8. 配额账本与刷新出站闸
  const ledger = createLedger({ logCtx, now: ports.timer.now })
  const budgetModel = createBudgetModel({ getTrackerRegistry: () => trackerRegistry })
  await budgetModel.ensure()
  const gateLedgerAdapter: NonNullable<Parameters<typeof createGate>[0]>['ledger'] = {
    view(backendId: string, bucketName: string) {
      return {
        bucket: bucketName,
        ...ledger.view(backendId, bucketName),
      }
    },
    noteRateLimited(backendId: string, bucketName: string, seconds: unknown, at: number) {
      return ledger.noteRateLimited(backendId, bucketName, seconds, at)
    },
    hourOf(accountName: string, backendId: string) {
      return ledger.hourOf(accountName, backendId)
    },
    syncDue(backendId: string, at?: unknown) {
      return ledger.syncDue(backendId, at)
    },
  }
  const gate = createGate({
    ledger: gateLedgerAdapter,
    logCtx,
    now: ports.timer.now,
    hash8,
    budget: hostBudget,
    budgetModelOf: (backendId: string): { kind: BudgetKind } => {
      const model = budgetModel.budgetModelOf(backendId) as { kind?: BudgetKind } | null | undefined
      return model && model.kind ? { kind: model.kind } : { kind: 'unknown' }
    },
  })

  // 9. 技能启动清单、双语阅读与单技能探测
  const bootstrap = createBootstrap({
    skills: ports.skills,
    logger: {
      warn: (msg: string) => logCtx.fire('warn', 'skill.probe', { msg }),
      info: (msg: string) => logCtx.fire('info', 'skill.probe', { msg }),
    },
    pluginRoot: ports.env.pluginRoot,
  })
  const skillDoc = createSkillDoc({
    pluginRoot: ports.env.pluginRoot,
    homeDir: options.homeDir,
  })

  // 先建立工作区规范键回调与状态占位，再串联 platformChannel 与 skillProbe
  const canonicalKey = async (raw: string): Promise<string> => {
    try {
      const result = await canonicalWorkspaceKey(raw, {
        platform,
        getFs: () => asyncFsBridge,
        logCtx,
      })
      return typeof result === 'string' && result ? result : raw
    } catch {
      return raw
    }
  }

  const skillProbe = createSkillProbe({
    skills: ports.skills,
    fs: asyncFsBridge,
    getPlatform: async () => platform,
    getWorkspaceStore: async () => {
      if (!platformChannelRef) {
        return {
          get: () => null,
          set: () => {},
          has: () => false,
          clear: () => {},
          invalidate: () => {},
          invalidateByBackend: () => {},
          keys: () => [],
          onRegistryBindStale: () => {},
        }
      }
      return platformChannelRef.getWorkspaceStore()
    },
    resetChainCache: () => {},
    logCtx,
  })

  const platformChannel = createPlatformChannel({
    subprocess: ports.process,
    timer: trackedTimerAdapter,
    fs: asyncFsBridge,
    platform,
    trackerRegistry,
    homedir: homeResolver,
    envVars,
    DEFAULT_CWD: ports.env.dataDir,
    TIMEOUT_MS: 30000,
    getMattSkillProbeNames: bootstrap.getMattSkillProbeNames,
    getChainSkillNames: bootstrap.getChainSkillNames,
    probeSkill: skillProbe.probeSkill,
    logCtx,
    gate,
    getGate: () => gate,
  })
  platformChannelRef = platformChannel

  // 10. 仓库钥匙与通知历史
  const ghState = { path: null as string | null, lastError: null as string | null }
  const repoKeysMap: Record<string, { owner: string; name: string }> = {}
  const repoRootsMap: Record<string, string | undefined> = {}

  const repoKeys = createRepoKeys({
    subprocess: ports.process,
    timer: trackedTimerAdapter as unknown as Parameters<typeof createRepoKeys>[0]['timer'],
    fs: asyncFsBridge,
    DEFAULT_CWD: ports.env.dataDir,
    TIMEOUT_MS: 30000,
    repoKeys: repoKeysMap,
    repoRoots: repoRootsMap,
    getGhPath: () => ghState.path,
    setGhPath: (value) => { ghState.path = value; return value },
    getGhLastError: () => ghState.lastError,
    setGhLastError: (value) => { ghState.lastError = value; return value },
    getPlatform: platformChannel.getPlatform as unknown as Parameters<typeof createRepoKeys>[0]['getPlatform'],
    getWorkspaceStore: platformChannel.getWorkspaceStore as unknown as Parameters<typeof createRepoKeys>[0]['getWorkspaceStore'],
    setCache: () => {},
    clearWorkspaceStore: platformChannel.clearWorkspaceStore,
    namingSweepSoon: () => {},
    parseGithubRepo: parseGithubRepoUrl,
    logCtx,
    gate,
    getGate: () => gate,
    cacheDir: ports.env.cacheDir,
    resolveCacheDir: () => ports.env.cacheDir,
  })

  const notifications = createNotifications({
    fs: asyncFsBridge,
    loadStore: async () => ({ createNotificationStore }),
    getPlatform: platformChannel.getPlatform,
    getCacheDir: () => ports.env.cacheDir,
    getRepoKey: repoKeys.getRepoKey,
    defaultCwd: ports.env.dataDir,
    logCtx,
  })

  // 11. 单核视野模型（强制活跃工作区根硬上限为 2，并与刷新出站闸活跃集同源同步）
  const rawAttention = createAttention({
    canonicalKey,
    now: ports.timer.now,
    logCtx,
    hash8,
  })
  let allowedAttentionRoots: string[] = []
  function syncAttentionToGate(): void {
    try {
      const st = rawAttention.stateOf() as { active?: Array<{ root?: string }> }
      const roots = Array.isArray(st?.active)
        ? st.active.map((item) => String(item.root || '')).filter(Boolean)
        : []
      for (const root of roots) {
        if (!allowedAttentionRoots.includes(root)) {
          try { gate.setWorkspace(workspaceKeyOf(root), { active: true }) } catch {}
        }
      }
      for (const prev of allowedAttentionRoots) {
        if (!roots.includes(prev)) {
          try { gate.setWorkspace(workspaceKeyOf(prev), { active: false }) } catch {}
        }
      }
      allowedAttentionRoots = roots
    } catch {
      // 忽略门闸活跃集同步次生异常
    }
  }
  const attention: SidecarAttention = {
    maxActive: rawAttention.limits.maxActive,
    async reportAttention(windowId: string, cwd: string, visible: boolean, kind?: string): Promise<unknown> {
      const reply = await rawAttention.handleFocus({
        windowId,
        workspaceRoot: cwd,
        visible,
        kind: kind ?? (visible ? 'focus' : 'panel-hidden'),
        atMs: ports.timer.now(),
      })
      syncAttentionToGate()
      return reply
    },
    getActiveRoots(): string[] {
      const st = rawAttention.stateOf() as { active?: Array<{ root: string; audience?: string }> }
      if (!Array.isArray(st?.active)) return []
      // 仅返回处于活跃探测档（audience === 'probe'）的工作区根，严格兑现同时活跃上限为 2 的视野模型语义；
      // 刚被挤出的临时收尾档（audience === 'linger'）可从 stateOf().linger 查看。
      return st.active
        .filter((item) => item.audience !== 'linger')
        .map((item) => item.root)
    },
    async handleFocus(args): Promise<unknown> {
      const reply = await rawAttention.handleFocus(args)
      syncAttentionToGate()
      return reply
    },
    async forget(windowIdOrArgs): Promise<unknown> {
      const payload = typeof windowIdOrArgs === 'string' ? { windowId: windowIdOrArgs } : windowIdOrArgs
      const reply = await rawAttention.forget(payload)
      syncAttentionToGate()
      return reply
    },
    isActive(root: string): boolean {
      return rawAttention.isActive(root)
    },
    sweep(): unknown {
      return rawAttention.sweep()
    },
    stateOf(): unknown {
      return rawAttention.stateOf()
    },
  }

  // 12. SQLite 快照库门面（接入日志出口并追踪所有打开句柄）
  setSnapshotLogSink((level, event, fields) => {
    logCtx.fire(level, event, fields)
  })
  const directSnapshotHandles = new Set<WorkspaceSnapshotHandle>()
  const snapshotLibrary: SidecarSnapshotLibrary = {
    async openSnapshot(openOptions: OpenWorkspaceSnapshotOptions): Promise<OpenWorkspaceSnapshotResult> {
      const result = await openWorkspaceSnapshot({
        ...openOptions,
        now: openOptions.now ?? ports.timer.now,
        logEvent: openOptions.logEvent ?? ((level, event, fields) => logCtx.fire(level, event, fields)),
      })
      if (result && result.handle) {
        directSnapshotHandles.add(result.handle)
      }
      return result
    },
    recordIssueRows,
    readSnapshotReplay,
    readSnapshotCounts,
    readIssueDetail,
    recordIssueDetail,
    readContainerProjection,
    readSnapshotDiagnostics,
    readSnapshotLibraryHealth,
    readLibraryVersion,
    readLibraryChangeSet,
    readLibraryStorageStats,
    handleCount(): number {
      return snapshotLibraryHandleCount() + directSnapshotHandles.size
    },
    closeAll(): void {
      closeSnapshotLibraries()
      for (const handle of Array.from(directSnapshotHandles)) {
        try {
          handle.close()
        } catch {
          // 幂等关闭，不阻塞其余句柄释放
        }
      }
      directSnapshotHandles.clear()
    },
  }

  // 13. 公共会话装配、工作区、会话生命周期、按页取票与地图子票模块
  const backendObj = {
    platform,
    fs: asyncFsBridge,
    timers: roomTimers,
    exec: platformChannel.detectionExec,
    logEvent: logCtx.fire,
    isEnabled: logCtx.isEnabled,
    outbound: createOutboundControl(logCtx),
  }

  const openSession = createSessionOpener({
    getTrackerRegistry: () => trackerRegistry,
    ledger,
    backendCtx: () => backendObj,
    logCtx: {
      fire: (level: unknown, event: unknown, fields: unknown) => {
        logCtx.fire(String(level || 'info'), String(event || ''), fields)
      },
    },
    getDecisionFn: platformChannel.getDecisionFn,
    ensureBackend: (backendId: string, budget: unknown) => {
      try {
        if (ledger && typeof ledger.ensureBackend === 'function') {
          ledger.ensureBackend(String(backendId), budget as Parameters<typeof ledger.ensureBackend>[1])
        }
      } catch {
        // 幂等建桶失败时保留原状态
      }
    },
  })

  const workspace = createWorkspaceCwd({
    fs: asyncFsBridge,
    DEFAULT_CWD: ports.env.dataDir,
    getPlatform: platformChannel.getPlatform as unknown as Parameters<typeof createWorkspaceCwd>[0]['getPlatform'],
    getTrackerRegistry: platformChannel.getTrackerRegistry as unknown as Parameters<typeof createWorkspaceCwd>[0]['getTrackerRegistry'],
    getWorkspaceStore: platformChannel.getWorkspaceStore as unknown as Parameters<typeof createWorkspaceCwd>[0]['getWorkspaceStore'],
    getChoiceStore: platformChannel.getChoiceStore as unknown as Parameters<typeof createWorkspaceCwd>[0]['getChoiceStore'],
    getDecisionFn: platformChannel.getDecisionFn,
    getDetectionService: platformChannel.getDetectionService,
    canonicalKey,
    setCache: () => {},
    logCtx,
    detectionExec: platformChannel.detectionExec,
    openSession,
    forgetWorkspaceRootCache,
  })

  const sessionLifecycle = createSessionLifecycle({
    fs: asyncFsBridge,
    DEFAULT_CWD: ports.env.dataDir,
    errText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
    getDetectionService: platformChannel.getDetectionService,
    getTrackerRegistry: platformChannel.getTrackerRegistry,
    getPlatform: platformChannel.getPlatform,
    canonicalKey,
    logCtx,
  })

  const issuePage = createIssuePage({
    normCwd: canonicalKey,
    selectEarly: sessionLifecycle.selectEarly,
    getTrackerRegistry: platformChannel.getTrackerRegistry,
    getPlatform: platformChannel.getPlatform,
    getRepoKey: repoKeys.getRepoKey,
    fs: asyncFsBridge,
    DEFAULT_CWD: ports.env.dataDir,
    detectionExec: platformChannel.detectionExec,
    logCtx,
    openSession,
  })

  const ticketGrouping = createTicketGrouping()
  const mapBody = createMapBody()
  const mapTickets = createMapTickets({
    canonicalKey,
    selectEarly: sessionLifecycle.selectEarly,
    isComposerSelection: sessionLifecycle.isComposerSelection,
    getTrackerRegistry: platformChannel.getTrackerRegistry,
    getPlatform: platformChannel.getPlatform,
    fs: asyncFsBridge,
    DEFAULT_CWD: ports.env.dataDir,
    logCtx,
    groupTickets: ticketGrouping.groupTickets,
    getMapBody: async () => mapBody,
    detectionExec: platformChannel.detectionExec,
    openSession,
  })

  // 14. 10 个 deck_* 工具静态组装与执行入口（无 HostCtx / 无全局槽）
  const workRouteBindingsGetter = createLazyWorkRouteBindings({
    getPlatform: platformChannel.getPlatform,
    logCtx,
  })
  const builtTools = createDeckToolsForHost({
    gate,
    ledger,
    registry: trackerRegistry,
    budget: hostBudget,
    estimate: toolCost.estimateToolCost,
    costInputFrom: toolCost.toolCostInputFrom,
    handleFor: (s: { cwd?: string } | null | undefined) => ({ cwd: (s && s.cwd) || '' }),
    canonicalKey,
    readWorkspaceFileText: async (rootCwd: unknown): Promise<string | null> => {
      try {
        const cwdStr = typeof rootCwd === 'string' ? rootCwd : ''
        if (!cwdStr) return null
        const target = path.join(cwdStr, WORKSPACE_FILE_REL)
        const readPromise = ports.fs.readText(target).then(
          (txt) => (typeof txt === 'string' && txt ? txt : null),
          () => null,
        )
        const raced = await withCap(readPromise, DECK_LOCAL_READ_TIMEOUT_MS)
        return raced && raced.ok === true ? (raced.value as string | null) : null
      } catch {
        return null
      }
    },
    parseWorkspaceFile,
    sandboxPolicyFor: async () => ({ policy: undefined, sessionId: '' }),
    backendCtx: () => backendObj,
    planStore: (info: { cwd?: string; workspaceKey?: string } | null | undefined) => {
      try {
        const cwd = String((info && info.cwd) || '')
        if (!cwd) return null
        return createFilePlanStore({
          io: {
            readText: (p: string) => asyncFsBridge.resolve(p).then((t) => asyncFsBridge.readText(t)),
            writeText: (p: string, text: string) => asyncFsBridge.resolve(p).then((t) => asyncFsBridge.writeText(t, text)),
          },
          dir: planCursorDir(cwd, platform.path.join),
          workspaceKey: (info && info.workspaceKey) || '',
          now: ports.timer.now,
        })
      } catch {
        return null
      }
    },
    resolveTimeoutMs: SHELL_RESOLVE_TIMEOUT_MS,
    invalidate: () => {},
    workRouteNote: async (input: unknown) => {
      try {
        const bindings = await workRouteBindingsGetter()
        return bindings ? await bindings.note(input) : { ok: false, reason: 'no-store' }
      } catch {
        return { ok: false, reason: 'threw' }
      }
    },
    workRouteRead: async (input: unknown) => {
      try {
        const bindings = await workRouteBindingsGetter()
        return bindings ? await bindings.read(input) : { ok: false, reason: 'no-store' }
      } catch {
        return { ok: false, reason: 'read-failed' }
      }
    },
    workRouteRelease: async (input: unknown) => {
      try {
        const bindings = await workRouteBindingsGetter()
        return bindings ? await bindings.release(input) : { ok: false, reason: 'no-store' }
      } catch {
        return { ok: false, reason: 'threw' }
      }
    },
    workRouteRunning: async () => [],
    hourUsage: () => {
      try {
        const snap = ledger.snapshot() as { byAccount?: Record<string, { hour?: { requests: number; points: number } }> }
        return snap?.byAccount?.['ai-tool']?.hour || { requests: 0, points: 0 }
      } catch {
        return { requests: 0, points: 0 }
      }
    },
    ensureReading: async () => ({ ok: true }),
    noteGate: (info: unknown) => {
      try {
        noteDeckGate(info)
      } catch {
        // 门禁记迹失败不影响调用结果
      }
    },
    log: logCtx,
    workspaceKeyOf: (root: unknown) => workspaceKeyOf(root),
    now: ports.timer.now,
  }) as {
    tools: Record<string, { definition: unknown; run: (exec: unknown, args: Record<string, unknown>) => Promise<unknown> }>
    names: readonly string[]
    definitions: readonly unknown[]
    missing: readonly string[]
  }

  const deckExec = createDeckExec({
    getTable: async () => builtTools,
    logCtx,
    noteWriteFailure: (info: Record<string, unknown>) => notifications.noteWriteFailure(info),
  })

  const deckTools: SidecarDeckToolsService = {
    names: builtTools.names,
    definitions: builtTools.definitions,
    missing: builtTools.missing,
    tools: builtTools.tools,
    exec(tool: string, args: Record<string, unknown>, session: { cwd: string; sessionId?: string }): Promise<DeckExecResult> {
      return deckExec.handleDeckExec({ tool, args, session })
    },
  }

  // 15. 完整宿主服务面（快照读取/刷新、工单评论/交接、检查链、本机打开/选择器，严格隔离于 assembly）
  const errText = (e: unknown): string => {
    if (e === undefined || e === null) return '未知错误'
    if (typeof e === 'string') return e
    if (e instanceof Error) return e.message
    const rec = e as { message?: unknown; error?: unknown }
    if (typeof rec.message === 'string') return rec.message
    if (typeof rec.error === 'string') return rec.error
    try { return JSON.stringify(e) } catch { return String(e) }
  }
  const upcaseState = (s: unknown): 'OPEN' | 'CLOSED' => (String(s || '').toUpperCase() === 'CLOSED' ? 'CLOSED' : 'OPEN')
  const upcaseSnapStates = (inner: any): any => {
    if (!inner || typeof inner !== 'object') return inner
    ;(inner.maps || []).forEach((m: any) => {
      m.state = upcaseState(m.state)
      ;(m.tickets || []).forEach((t: any) => {
        t.state = upcaseState(t.state)
        if (Array.isArray(t.blockedBy)) t.blockedBy.forEach((b: any) => { if (b && typeof b === 'object' && b.state != null) b.state = upcaseState(b.state) })
        if (Array.isArray(t.blocking)) t.blocking.forEach((b: any) => { if (b && typeof b === 'object' && b.state != null) b.state = upcaseState(b.state) })
      })
    })
    ;(inner.issues || []).forEach((it: any) => { it.state = upcaseState(it.state) })
    return inner
  }
  const lastIssueIndexByRepo: Record<string, Record<string, string>> = {}
  const lastProbeAtByRepo: Record<string, number> = {}
  const degradedByCwd: Record<string, boolean> = {}
  const issueIndexFromSnapshot = (snap: any): Record<string, string> => {
    const index: Record<string, string> = {}
    const items = snap && Array.isArray(snap.issues) ? snap.issues : []
    for (const item of items) {
      if (item && item.number !== undefined && item.number !== null && item.isPullRequest !== true) {
        index[String(item.number)] = String(item.state || '').toUpperCase() + '|' + String(item.updatedAt || '')
      }
    }
    return index
  }
  const issueIndexChanged = (before: Record<string, string> | null | undefined, after: Record<string, string>): boolean => {
    if (!before) return true
    const beforeKeys = Object.keys(before)
    const afterKeys = Object.keys(after)
    if (beforeKeys.length !== afterKeys.length) return true
    for (const k of afterKeys) {
      if (before[k] !== after[k]) return true
    }
    return false
  }
  const rememberIssueIndex = (repo: { owner?: string; name?: string } | null | undefined, index: Record<string, string>): void => {
    if (repo && repo.owner && repo.name) lastIssueIndexByRepo[`${repo.owner}/${repo.name}`] = index
  }
  const isRateLimitError = (r: unknown): boolean => {
    const rec = r as { error?: unknown; kind?: unknown } | null | undefined
    const t = String((rec && rec.error) || (rec && rec.kind) || '').toLowerCase()
    return /rate\s*limit|ratelimit|403/.test(t)
  }

  // 供 Group C 既有房间辅助模块消费的内部只读端口视图（绝不触碰 globalThis 或向外泄露 HostCtx）
  const internalPortView = {
    get(name: string): unknown {
      if (name === 'fs') return asyncFsBridge
      if (name === 'timer') return trackedTimerAdapter
      return undefined
    },
  }

  const snapshotLibraryFull = Object.assign({}, snapshotLibrary, {
    readLibraryBehind,
  })

  const workRouteTableReadout = createWorkRouteTableReadout({
    read: async (input) => {
      const bindings = await workRouteBindingsGetter()
      return bindings ? bindings.read(input) : { ok: false, reason: 'no-store' }
    },
    rootKeyOf: workspaceKeyOf,
    now: ports.timer.now,
  })
  const ownWorkRoutePhone = createOwnWorkRoutePhone({
    readout: workRouteTableReadout,
    canonicalKey,
    logCtx,
  })

  const issueList = createIssueList({
    getRepoKey: repoKeys.getRepoKey,
    issueIndexFromSnapshot,
    issueIndexChanged,
    rememberIssueIndex,
    openSession,
    onIssueRows: async (cwd: string, ref: { backend?: unknown; refId?: unknown } | null | undefined, rows: unknown[]) => {
      return snapshotLibrary.recordIssueRows({
        workspaceRoot: cwd,
        backend: String((ref && ref.backend) || ''),
        repoIdentity: String((ref && ref.refId) || ''),
        rows: rows as Parameters<typeof snapshotLibrary.recordIssueRows>[0]['rows'],
      })
    },
    getSnapshotLibrary: async () => snapshotLibraryFull,
    logCtx,
    noteSnapshot: (snap: unknown, cwd: unknown) => {
      notifications.noteSnapshot(snap, cwd).catch(() => {})
    },
  })

  const adoptSnapshot = (snap: any, cwd: unknown): unknown => {
    const out = issueList.adoptSnapshot(snap, cwd)
    try {
      if (cwd) degradedByCwd[String(cwd)] = Boolean(snap && snap.fallback === 'rest')
    } catch {}
    return out
  }

  const snapshotEnvelope = createSnapshotEnvelope({
    getGhPath: () => ghState.path,
    getGhLastError: () => ghState.lastError,
    adoptSnapshot,
    logCtx,
    workRouteTableReadout,
    workRouteTableField: WORK_ROUTE_TABLE_FIELD,
  })

  const budgetReadout = createBudgetState({
    getTrackerRegistry: platformChannel.getTrackerRegistry,
    ledger,
  })

  const gateSend = (scope: unknown, run: () => unknown): Promise<{ result: unknown }> => {
    return Promise.resolve(
      gate.send(scope as Parameters<typeof gate.send>[0], run as Parameters<typeof gate.send>[1]) as unknown as { result: unknown },
    )
  }

  const runDetectionExec = (cmd: unknown, args: unknown, opts: unknown, via: unknown): Promise<unknown> => {
    return platformChannel.detectionExec(
      cmd,
      (Array.isArray(args) ? args.map(String) : null),
      opts as Parameters<typeof platformChannel.detectionExec>[2],
      via,
    )
  }

  const sessionSnapshot = createSessionSnapshot({
    envelope: snapshotEnvelope,
    canonicalKey,
    selectEarly: sessionLifecycle.selectEarly,
    isComposerSelection: sessionLifecycle.isComposerSelection,
    getTrackerRegistry: async () => trackerRegistry as any,
    getPlatform: (async () => platform) as any,
    ctx: internalPortView,
    send: gateSend,
    budgetReadout,
    openSession,
    getSnapshotLibrary: async () => snapshotLibraryFull,
    upcaseSnapStates,
    computeLevels: ticketGrouping.computeLevels,
    groupTickets: ticketGrouping.groupTickets,
    getRepoRoot: async (cwd: string) => (await repoKeys.getRepoRoot(cwd)) || '',
    getRepoKey: repoKeys.getRepoKey,
    adoptSnapshot,
    detectionExec: runDetectionExec,
    getGhPath: () => ghState.path,
    getGhLastError: () => ghState.lastError,
    errText,
    DEFAULT_CWD: ports.env.dataDir,
    logCtx,
    noteRefreshFailure: (cwd: unknown, err: unknown, info?: unknown) => {
      notifications.noteRefreshFailure(cwd, err, info).catch(() => {})
    },
  })

  const sessionRefresh = createSessionRefresh({
    envelope: snapshotEnvelope as any,
    canonicalKey,
    selectEarly: sessionLifecycle.selectEarly,
    isComposerSelection: sessionLifecycle.isComposerSelection as any,
    resetGhCache: repoKeys.resetGhCache,
    send: gateSend,
    budgetReadout,
    openSession,
    getSnapshotLibrary: async () => snapshotLibraryFull,
    getTrackerRegistry: async () => trackerRegistry as any,
    getPlatform: (async () => platform) as any,
    ctx: internalPortView,
    upcaseSnapStates,
    computeLevels: ticketGrouping.computeLevels as any,
    groupTickets: ticketGrouping.groupTickets,
    getRepoRoot: async (cwd: string) => (await repoKeys.getRepoRoot(cwd)) || '',
    getRepoKey: repoKeys.getRepoKey,
    adoptSnapshot,
    detectionExec: runDetectionExec,
    getGhPath: () => ghState.path,
    getGhLastError: () => ghState.lastError,
    errText,
    DEFAULT_CWD: ports.env.dataDir,
    logCtx,
    noteRefreshFailure: (cwd: unknown, err: unknown) => {
      notifications.noteRefreshFailure(cwd, err).catch(() => {})
    },
  })

  const snapshotReadChannels = createSnapshotReadChannels({
    canonicalKey,
    selectEarly: sessionLifecycle.selectEarly,
    getTrackerRegistry: platformChannel.getTrackerRegistry,
    getSnapshotLibrary: async () => snapshotLibraryFull,
    getRepoKey: repoKeys.getRepoKey,
    openSession,
    logEvent: (level, event, fields) => logCtx.fire(level, event, fields),
  })

  const patchWiring = createPatchWiring({
    d: {
      getSnapshotLibrary: async () => snapshotLibraryFull,
      getRepoKey: repoKeys.getRepoKey,
    },
    gate,
    backendIdOf: () => '',
    openSession,
    workspaceKeyOf,
    logCtx,
    getTrackerRegistry: platformChannel.getTrackerRegistry,
  })

  const probeHandler = createProbeHandler({
    canonicalKey,
    selectEarly: sessionLifecycle.selectEarly,
    isComposerSelection: sessionLifecycle.isComposerSelection,
    getTrackerRegistry: platformChannel.getTrackerRegistry,
    getPlatform: platformChannel.getPlatform,
    ctx: internalPortView,
    detectionExec: platformChannel.detectionExec,
    fetchIssueIndexWindowed: issueList.fetchIssueIndexWindowed,
    issueIndexChanged,
    rememberIssueIndex,
    commitIssueIndex: issueList.commitIssueIndex,
    degradedStandingOf: (cwd: unknown) => Boolean(degradedByCwd[String(cwd)]),
    lastIssueIndexByRepo,
    lastProbeAtByRepo,
    deltaRefresh: async (cwd: unknown, opts: unknown) => patchWiring.patchOf()?.deltaRefresh?.(cwd, opts),
    takeWritePatch: async (cwd: unknown) => patchWiring.patchOf()?.takeWritePatch?.(cwd) ?? null,
    refreshClosedPulls: (cwd: unknown) => issueList.refreshClosedPulls(String(cwd || '')),
    errText,
    openSession,
    logCtx,
    noteRefreshFailure: (cwd: unknown, err: unknown, info?: unknown) => {
      notifications.noteRefreshFailure(cwd, err, info).catch(() => {})
    },
    getSnapshotLibrary: async () => snapshotLibraryFull,
  })

  const commentThreads = createCommentThreads({
    normCwd: canonicalKey,
    selectEarly: sessionLifecycle.selectEarly,
    isComposerSelection: sessionLifecycle.isComposerSelection,
    getTrackerRegistry: platformChannel.getTrackerRegistry,
    getPlatform: platformChannel.getPlatform,
    ctx: internalPortView,
    timer: trackedTimerAdapter,
    DEFAULT_CWD: ports.env.dataDir,
    errText,
    isRateLimitError,
    getRepoKey: repoKeys.getRepoKey,
    execProc: repoKeys.execProc,
    fetchIssueIndex: issueList.fetchIssueIndex,
    issueIndexFromSnapshot,
    setCache: () => {},
    openSession,
    getSnapshotLibrary: async () => snapshotLibraryFull,
    logCtx,
  })

  const handoffClaim = createHandoffClaim({
    fs: asyncFsBridge,
    DEFAULT_CWD: ports.env.dataDir,
    normCwd: canonicalKey,
    openSession,
    setCache: () => {},
    logCtx,
  })

  const pickerShell = createPickerShell({
    DEFAULT_CWD: ports.env.dataDir,
    getPlatform: platformChannel.getPlatform,
    subprocess: ports.process,
    timer: trackedTimerAdapter,
    logCtx,
  })

  const remotePredicates = createRemotePredicates()
  const chainBackoff = createChainBackoff({ logCtx })
  const chainByKey = new Map<string, { ts: number; key: string; value: unknown }>()
  const detectChain = createDetectChain({
    gate,
    openSession: ((cwd: unknown, opts?: unknown) => openSession(cwd, opts as Parameters<typeof openSession>[1])) as any,
    canonicalKey,
    DEFAULT_CWD: ports.env.dataDir,
    resetGhCache: repoKeys.resetGhCache,
    getDetectionService: platformChannel.getDetectionService as any,
    getPlatform: (async () => platform) as any,
    getTrackerRegistry: async () => trackerRegistry as any,
    getRepoKey: repoKeys.getRepoKey,
    getRepoIdentity: (async (cwd: string) => repoKeys.getRepoIdentity(cwd)) as any,
    timer: trackedTimerAdapter as any,
    probeSkill: skillProbe.probeSkill,
    mdPredicate: remotePredicates.mdPredicate as any,
    getChainCache: (key: unknown) => {
      if (!key) return { ts: 0, key: null, value: null }
      const k = String(key)
      const hit = chainByKey.get(k)
      if (hit) {
        chainByKey.delete(k)
        chainByKey.set(k, hit)
        return hit
      }
      return { ts: 0, key: k, value: null }
    },
    setChainCache: (v: any) => {
      if (!v || !v.key) {
        chainByKey.clear()
        return
      }
      const k = String(v.key)
      if (chainByKey.has(k)) chainByKey.delete(k)
      chainByKey.set(k, { ts: v.ts, key: k, value: v.value })
      if (chainByKey.size > 20) {
        const oldest = chainByKey.keys().next().value
        if (oldest !== undefined) chainByKey.delete(oldest)
      }
    },
    getChainBackoff: async () => chainBackoff,
    logCtx,
    sandboxPolicyFor: async () => ({ policy: undefined, sessionId: '' }),
  })

  const snapshotOps: SidecarSnapshotOps = {
    handleSnapshot: (args) => sessionSnapshot.handleSnapshot(args),
    handleRefresh: (args) => sessionRefresh.handleRefresh(args),
    handleSnapshotVersion: (args) => snapshotReadChannels.handleSnapshotVersion(args),
    handleSnapshotChanges: (args) => snapshotReadChannels.handleSnapshotChanges(args),
    handleContainerProjection: (args) => snapshotReadChannels.handleContainerProjection(args),
    handleSnapshotStoreStats: (args) => snapshotReadChannels.handleSnapshotStoreStats(args),
    handleProbe: (args) => probeHandler.handleProbe(args),
  }

  const ticketOps: SidecarTicketOps = {
    handleIssueDetail: (args) => commentThreads.handleIssueDetail(args),
    handleIssueComments: (args) => commentThreads.handleIssueComments(args),
    handleCommentIssue: (args) => commentThreads.handleCommentIssue(args),
    handleMapTickets: (args) => mapTickets.handleMapTickets(args),
    handleIssuesPage: (args) => issuePage.handleIssuesPage(args),
    handleHandoffLatest: (args) => handoffClaim.handleHandoffLatest(args),
    handleHandoffResolve: (args) => handoffClaim.handleHandoffResolve(args),
    handleClaim: (args) => handoffClaim.handleClaim(args),
    handleWorkRoute: (args) => ownWorkRoutePhone.handleWorkRoute(args),
    async readWorkRouteTable(args) {
      const bindings = await workRouteBindingsGetter()
      if (!bindings || typeof bindings.read !== 'function') return { ok: false, reason: 'no-store' }
      const rawCwd = typeof args.cwd === 'string' && args.cwd.trim() ? await canonicalKey(args.cwd) : ''
      if (!rawCwd) return { ok: false, reason: 'no-workspace' }
      return bindings.read({
        rootKey: workspaceKeyOf(rawCwd),
        sessionId: typeof args.sessionId === 'string' ? args.sessionId : '',
        at: ports.timer.now(),
      })
    },
  }

  const checks: SidecarChecksOps = {
    handleDetect: (args) => detectChain.handleDetect(args),
    handleChain: (args) => detectChain.handleChain(args),
    markChainWrite: () => detectChain.markChainWrite(),
  }

  const picker: SidecarPickerOps = {
    handleOpenFolder: (args) => pickerShell.handleOpenFolder(args),
    handlePickDirectory: (args) => pickerShell.handlePickDirectory(args),
    handlePickFile: (args) => pickerShell.handlePickFile(args),
    handleOpenPath: (args) => pickerShell.handleOpenPath(args),
  }

  const hostAccess: SidecarHostAccess = {
    getPlatform: () => platformChannel.getPlatform() as Promise<Platform | null>,
    getTrackerRegistry: () => platformChannel.getTrackerRegistry(),
    getDetectionService: () => platformChannel.getDetectionService(),
    getChoiceStore: () => platformChannel.getChoiceStore(),
    getDecisionFn: () => platformChannel.getDecisionFn(),
    getWorkspaceStore: () => platformChannel.getWorkspaceStore(),
    detectionExec: runDetectionExec,
    openSession: (cwd, opts) => openSession(cwd, opts as Parameters<typeof openSession>[1]),
    getGateStats: () => gate.stats(),
    budgetReadout: (backendId) => budgetReadout(backendId),
  }

  const versionControlDeps = {
    subprocess: ports.process,
    timer: trackedTimerAdapter,
    fs: asyncFsBridge,
    getPlatform: () => platformChannel.getPlatform() as Promise<Platform | null>,
    DEFAULT_CWD: ports.env.dataDir,
    TIMEOUT_MS: 30000,
    gate,
    logCtx,
    getCacheDir: () => ports.env.cacheDir,
  }

  // 15b. 进程内唯一版本管理宿主实例（懒初始化，确保长任务在途表与全部写票据表进程内唯一不丢失）
  let versionControlInstance: Record<string, unknown> | null = null
  function getVersionControl(): Record<string, unknown> {
    if (!versionControlInstance) {
      versionControlInstance = createVersionControl(versionControlDeps) as Record<string, unknown>
    }
    return versionControlInstance
  }

  const skills: SidecarSkillsService = {
    probeNames: MATT_SKILL_PROBE_NAMES,
    locate: ports.skills.locate,
    readDoc: (args) => skillDoc.readDoc(args),
    probeSkill: skillProbe.probeSkill,
    getMattSkillProbeNames: bootstrap.getMattSkillProbeNames,
    getChainSkillNames: bootstrap.getChainSkillNames,
    invalidate: skillProbe.invalidateSkillProbeCaches,
  }

  let disposed = false
  async function dispose(): Promise<void> {
    if (disposed) return
    disposed = true

    settingsBus.dispose()
    try {
      skillProbe.dispose?.()
    } catch {
      // 忽略清理异常，继续释放后续资源
    }

    for (const cancel of Array.from(activeTimers)) {
      try {
        cancel()
      } catch {
        // 忽略单个定时器撤回异常
      }
    }
    activeTimers.clear()

    try {
      snapshotLibrary.closeAll()
    } catch {
      // 忽略关闭快照句柄时的次生异常
    }
    setSnapshotLogSink(null)

    try {
      platformChannel.clearWorkspaceStore()
    } catch {
      // 忽略缓存清理异常
    }

    try {
      await logger.flushNow?.()
    } catch {
      // 忽略刷盘异常
    }
    try {
      logger.release?.()
    } catch {
      // 忽略日志句柄释放异常
    }
  }

  return {
    instanceId,
    startedAt,
    runtime,
    ports,
    settingsBus,
    logger,
    logCtx,
    platform,
    trackerRegistry,
    snapshotLibrary,
    ledger,
    gate,
    attention,
    notifications,
    settings,
    workspace,
    repoKeys,
    sessionLifecycle,
    issuePage,
    mapTickets,
    skills,
    deckTools,
    snapshotOps,
    ticketOps,
    checks,
    picker,
    hostAccess,
    versionControlDeps,
    getVersionControl,
    canonicalKey,
    dispose,
  }
}
