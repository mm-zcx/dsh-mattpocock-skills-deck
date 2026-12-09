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
  closeSnapshotLibraries,
  setSnapshotLogSink,
  snapshotLibraryHandleCount,
} from '../refresh/rooms/host/snapshot-library.js'
import { createLedger } from '../refresh/rooms/host/quota-ledger.js'
import { createGate } from '../refresh/rooms/host/refresh-gate.js'
import { createBudgetModel } from '../refresh/rooms/host/budget-model.js'
import { createAttention } from '../refresh/rooms/host/host-attention.js'
import { createRepoKeys } from '../refresh/rooms/host/git-execution.js'
import { createNotificationStore } from '../refresh/rooms/host/notification-store.js'
import { createOutboundControl } from '../refresh/rooms/host/outbound-control.js'
import { createLazyWorkRouteBindings } from '../refresh/rooms/host/work-route-readout.js'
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

  // 11. 单核视野模型（强制活跃工作区根硬上限为 2）
  const rawAttention = createAttention({
    canonicalKey,
    now: ports.timer.now,
    logCtx,
    hash8,
  })
  const attention: SidecarAttention = {
    maxActive: rawAttention.limits.maxActive,
    reportAttention(windowId: string, cwd: string, visible: boolean, kind?: string): Promise<unknown> {
      return rawAttention.handleFocus({
        windowId,
        workspaceRoot: cwd,
        visible,
        kind: kind ?? (visible ? 'focus' : 'panel-hidden'),
        atMs: ports.timer.now(),
      })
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
    handleFocus(args): Promise<unknown> {
      return rawAttention.handleFocus(args)
    },
    forget(windowIdOrArgs): Promise<unknown> {
      const payload = typeof windowIdOrArgs === 'string' ? { windowId: windowIdOrArgs } : windowIdOrArgs
      return rawAttention.forget(payload)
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

  // 13. 工作区、会话生命周期、按页取票与地图子票模块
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
    openSession: null,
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
    openSession: null,
  })

  // 14. 10 个 deck_* 工具静态组装与执行入口（无 HostCtx / 无全局槽）
  const workRouteBindingsGetter = createLazyWorkRouteBindings({
    getPlatform: platformChannel.getPlatform,
    logCtx,
  })
  const backendObj = {
    platform,
    fs: asyncFsBridge,
    timers: roomTimers,
    exec: platformChannel.detectionExec,
    logEvent: logCtx.fire,
    isEnabled: logCtx.isEnabled,
    outbound: createOutboundControl(logCtx),
  }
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
    canonicalKey,
    dispose,
  }
}
