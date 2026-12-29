/**
 * src/web/state/sync-controller.ts —— 零宽高隐藏保护、焦点感知与改动即时增量同步控制器
 */

import type { WorkspaceSummaryItem } from '../../shared/api-contract/index.js'
import { ATTENTION_HEARTBEAT_MS, SYNC_POLL_GRID_MS } from '../../shared/time-config/src/values.js'
import { isStaleOrAbortedResult, type WebApiClient } from '../api/client.js'
import type { SidecarHostBridge } from '../shell/sidecar-host.js'
import { projectNameFromCwd } from '../shell/workspace-display.js'
import {
  ackNotificationsForActiveWorkspace,
  refreshNotificationsForActiveWorkspace,
} from './notification-sync.js'
import {
  canonicalizeWorkspaceCwd,
  type WebClientStore,
  type WorkspaceFollowMode,
} from './store.js'
import {
  createVisibilityWatcher,
  isPaneVisible,
  isWindowFocused,
  type VisibilityDocumentLike,
  type VisibilityWatchHandle,
  type VisibilityWindowLike,
} from './visibility.js'

export { isPaneVisible, isWindowFocused, type VisibilityDocumentLike, type VisibilityWindowLike }

function makeWindowId(): string {
  const g = typeof globalThis !== 'undefined' ? (globalThis as { crypto?: { randomUUID?: () => string } }) : undefined
  if (g?.crypto && typeof g.crypto.randomUUID === 'function') {
    return `ag-pane-${g.crypto.randomUUID()}`
  }
  return `ag-pane-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export interface SyncControllerOptions {
  readonly api: WebApiClient
  readonly store: WebClientStore
  readonly host: SidecarHostBridge
  readonly windowId?: string
  readonly pollIntervalMs?: number
  readonly attentionIntervalMs?: number
  readonly windowObj?: VisibilityWindowLike | null
  readonly documentObj?: VisibilityDocumentLike | null
  readonly ResizeObserverCtor?: typeof ResizeObserver | null
  readonly setIntervalImpl?: (fn: () => void, ms: number) => ReturnType<typeof setInterval>
  readonly clearIntervalImpl?: (id: ReturnType<typeof setInterval>) => void
}

export interface SyncController {
  start(): Promise<void>
  stop(): void
  isVisible(): boolean
  isFocused(): boolean
  isFocusedOnActiveProject(): boolean
  recheckVisibility(): boolean
  setContainerElement(el: Element | null): void
  switchWorkspace(cwd: string, explicitMode?: WorkspaceFollowMode): Promise<void>
  syncToHostWorkspace(): Promise<void>
  refreshCurrent(force?: boolean): Promise<void>
  applyWriteRev(cwd?: string): Promise<void>
  pollOnce(): Promise<void>
  refreshNotifications(): Promise<{ readonly ok: boolean; readonly error?: string }>
  ackNotifications(req: { readonly ids?: string[]; readonly all?: boolean }): Promise<boolean>
  updatePref(key: string, value: string): Promise<boolean>
  addManualWorkspace(cwd: string): Promise<void>
}

export function createSyncController(options: SyncControllerOptions): SyncController {
  const { api, store, host } = options
  const windowId = options.windowId || makeWindowId()
  const pollIntervalMs = options.pollIntervalMs ?? SYNC_POLL_GRID_MS
  const attentionIntervalMs = options.attentionIntervalMs ?? ATTENTION_HEARTBEAT_MS
  const win = options.windowObj !== undefined ? options.windowObj : (typeof window !== 'undefined' ? window : null)
  const doc = options.documentObj !== undefined ? options.documentObj : (typeof document !== 'undefined' ? document : null)
  const setInt = options.setIntervalImpl ?? ((fn, ms) => globalThis.setInterval(fn, ms))
  const clearInt = options.clearIntervalImpl ?? ((id) => globalThis.clearInterval(id))

  let started = false
  let stopped = false
  let visible = isPaneVisible(win, doc)
  let focused = isWindowFocused(win, doc)
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let attentionTimer: ReturnType<typeof setInterval> | null = null
  let watcher: VisibilityWatchHandle | null = null
  let latestHostUris: string[] = []
  let pollInFlight = false
  let pollEpochInFlight = 0
  let refreshInFlight = false
  let refreshEpochInFlight = 0
  let readFullSeq = 0
  let hostResolveSeq = 0
  let prefWriteQueue: Promise<unknown> = Promise.resolve()
  const pendingPrefs: Record<string, string> = {}

  let offHostWorkspaces: () => void = () => {}
  let offApiConn: () => void = () => {}
  let offApiRecovered: () => void = () => {}

  const stopTimers = (): void => {
    if (pollTimer !== null) { clearInt(pollTimer); pollTimer = null }
    if (attentionTimer !== null) { clearInt(attentionTimer); attentionTimer = null }
  }

  const isFocusedOnActiveProject = (): boolean => {
    if (!visible || !focused) return false
    const view = store.getState().view
    if (!view.activeCwd) return false
    if (view.hostCwd) {
      return canonicalizeWorkspaceCwd(view.hostCwd) === canonicalizeWorkspaceCwd(view.activeCwd)
    }
    return true
  }

  const reportAttention = async (): Promise<void> => {
    if (stopped || !isFocusedOnActiveProject()) return
    await api.call(
      '/api/v1/workspace.attention',
      { windowId, cwd: store.getState().view.activeCwd || null, visible: true },
      { workspaceScoped: false, domain: 'attention', abortPreviousInDomain: true },
    )
  }

  const readFullWorkspace = async (cwd: string, epoch: number): Promise<void> => {
    if (!cwd || stopped || epoch !== api.getSwitchEpoch()) return
    const seq = ++readFullSeq
    store.setWorkspaceSyncState(cwd, 'loading')
    const locale = store.getState().view.prefs.locale
    const [snapRes, checksRes, colorsRes] = await Promise.all([
      api.call('/api/v1/snapshot.read', { cwd, view: 'board' }, { epoch, workspaceScoped: true, domain: 'snapshot-read', abortPreviousInDomain: true }),
      api.call('/api/v1/checks.list', { cwd, lang: locale }, { epoch, workspaceScoped: true, domain: 'checks', abortPreviousInDomain: true }),
      api.call('/api/v1/workspace.labelColors.list', { cwd }, { epoch, workspaceScoped: true, domain: 'label-colors', abortPreviousInDomain: true }),
    ])
    // 同时核对切仓代次与读序号，防止同代次重连并发读时旧快照覆写新读数。
    if (stopped || epoch !== api.getSwitchEpoch() || seq !== readFullSeq) return

    if (snapRes.ok && !isStaleOrAbortedResult(snapRes)) {
      store.applySnapshotRead(cwd, snapRes.data, { degraded: Boolean(snapRes.meta?.degraded) })
    } else if (!snapRes.ok && !isStaleOrAbortedResult(snapRes)) {
      store.setWorkspaceSyncState(cwd, 'degraded', snapRes.error.message)
    }
    if (checksRes.ok && !isStaleOrAbortedResult(checksRes)) store.applyChecks(cwd, checksRes.data)
    if (colorsRes.ok && !isStaleOrAbortedResult(colorsRes)) store.applyLabelColors(cwd, colorsRes.data.rows)
  }

  const refreshCurrent = async (force = true): Promise<void> => {
    const activeCwd = store.getState().view.activeCwd
    if (!activeCwd || stopped) return
    const epoch = api.getSwitchEpoch()
    if (refreshInFlight && refreshEpochInFlight === epoch) return
    refreshInFlight = true
    refreshEpochInFlight = epoch
    try {
      store.setWorkspaceSyncState(activeCwd, 'loading')
      await api.call('/api/v1/snapshot.refresh', { cwd: activeCwd, reason: 'manual', force }, { epoch, workspaceScoped: true, domain: 'snapshot-refresh', abortPreviousInDomain: true })
      if (stopped || epoch !== api.getSwitchEpoch()) return
      await readFullWorkspace(activeCwd, epoch)
    } finally {
      if (refreshEpochInFlight === epoch) {
        refreshInFlight = false
      }
    }
  }

  const pollOnce = async (): Promise<void> => {
    if (stopped || !isFocusedOnActiveProject()) return
    const activeCwd = store.getState().view.activeCwd
    if (!activeCwd) return
    const epoch = api.getSwitchEpoch()
    // 按切仓代次判重，避免旧工作区慢轮询卡住新工作区的首轮增量同步。
    if (pollInFlight && pollEpochInFlight === epoch) return
    const bucket = store.getWorkspaceBucket(activeCwd)
    if (!bucket || bucket.snapshot === null) {
      await readFullWorkspace(activeCwd, epoch)
      return
    }

    pollInFlight = true
    pollEpochInFlight = epoch
    try {
      const res = await api.snapshotChanges(
        { cwd: activeCwd, sinceRev: bucket.rev, ...(bucket.etag ? { etag: bucket.etag } : {}) },
        { epoch, backgroundPoll: true },
      )
      if (stopped || epoch !== api.getSwitchEpoch() || isStaleOrAbortedResult(res)) return
      if (!res.ok) {
        store.setWorkspaceSyncState(activeCwd, 'degraded', res.error.message)
        return
      }
      const { needsFullRead } = store.applySnapshotChanges(activeCwd, res.data)
      if (needsFullRead && !stopped && epoch === api.getSwitchEpoch()) {
        await readFullWorkspace(activeCwd, epoch)
      }
    } finally {
      if (pollEpochInFlight === epoch) pollInFlight = false
    }
  }

  const reconcileSyncTimers = (): void => {
    if (stopped || !isFocusedOnActiveProject()) {
      stopTimers()
      return
    }
    if (pollTimer === null) {
      pollTimer = setInt(() => { void pollOnce() }, pollIntervalMs)
    }
    if (attentionTimer === null) {
      attentionTimer = setInt(() => { void reportAttention() }, attentionIntervalMs)
    }
  }

  const switchWorkspace = async (cwd: string, explicitMode?: WorkspaceFollowMode): Promise<void> => {
    const clean = String(cwd || '').trim()
    if (!clean || stopped) return
    const hostCwd = store.getState().view.hostCwd
    const isHost = Boolean(hostCwd && canonicalizeWorkspaceCwd(hostCwd) === canonicalizeWorkspaceCwd(clean))
    const nextMode: WorkspaceFollowMode = explicitMode ?? (isHost ? 'follow' : 'pinned')
    const nextEpoch = api.advanceSwitchEpoch()
    store.setActiveWorkspace(clean, nextMode, nextEpoch)
    host.setTabTitle(projectNameFromCwd(clean))
    reconcileSyncTimers()
    if (!visible) return
    void reportAttention()
    await readFullWorkspace(clean, nextEpoch)
  }

  const resolveHostWorkspaces = async (rawUris: string[], adoptIfFollow: boolean): Promise<void> => {
    if (stopped) return
    const reqSeq = ++hostResolveSeq
    const startEpoch = api.getSwitchEpoch()
    latestHostUris = [...rawUris]
    const convId = host.getConversationId()
    const listRes = await api.call(
      '/api/v1/workspace.list',
      { ...(convId ? { conversationId: convId } : {}), ...(rawUris.length > 0 ? { workspaceUris: rawUris } : {}) },
      { workspaceScoped: false, domain: 'workspace-list', abortPreviousInDomain: true },
    )
    // 丢弃过期宿主列表回包，避免快速切仓或并发列表响应覆写新工作区坐标。
    if (stopped || reqSeq !== hostResolveSeq || !listRes.ok || isStaleOrAbortedResult(listRes)) return

    const prevFocusedOnActive = isFocusedOnActiveProject()
    const hostResolved = listRes.data.resolvedCwd || ''
    store.setWorkspaces(listRes.data.workspaces, hostResolved)

    const view = store.getState().view
    let switched = false
    if (startEpoch === api.getSwitchEpoch() && hostResolved && ((adoptIfFollow && view.mode === 'follow') || !view.activeCwd)) {
      const same = view.activeCwd && canonicalizeWorkspaceCwd(view.activeCwd) === canonicalizeWorkspaceCwd(hostResolved)
      if (!same) {
        switched = true
        await switchWorkspace(hostResolved, 'follow')
      }
    }
    if (started && !stopped) {
      reconcileSyncTimers()
      const nextFocusedOnActive = isFocusedOnActiveProject()
      if (!switched && !prevFocusedOnActive && nextFocusedOnActive) {
        void reportAttention()
        void pollOnce()
      }
    }
  }

  const handleVisibilityChange = (): boolean => {
    const prevFocusedOnActive = isFocusedOnActiveProject()
    const nextVisible = isPaneVisible(win, doc)
    const nextFocused = watcher ? watcher.isFocused() : isWindowFocused(win, doc)
    visible = nextVisible
    focused = nextFocused
    store.setPaneVisible(nextVisible)
    store.setWindowFocused(nextFocused)
    reconcileSyncTimers()
    const nextFocusedOnActive = isFocusedOnActiveProject()
    if (started && !stopped && !prevFocusedOnActive && nextFocusedOnActive) {
      void reportAttention()
      void pollOnce()
    }
    return nextVisible
  }

  return {
    async start() {
      if (started || stopped) return
      started = true
      visible = isPaneVisible(win, doc)
      focused = isWindowFocused(win, doc)
      store.setPaneVisible(visible)
      store.setWindowFocused(focused)
      watcher = createVisibilityWatcher({ win, doc, ResizeObserverCtor: options.ResizeObserverCtor, onChange: () => { handleVisibilityChange() } })
      offApiConn = api.subscribeConnection((status) => store.setConnectionStatus(status))
      offApiRecovered = api.subscribeRecovered(() => {
        const activeCwd = store.getState().view.activeCwd
        if (isFocusedOnActiveProject() && activeCwd && !stopped) {
          void reportAttention()
          void readFullWorkspace(activeCwd, api.getSwitchEpoch())
        }
      })
      offHostWorkspaces = host.subscribeWorkspaceChanges((_paths, rawUris) => {
        void resolveHostWorkspaces(rawUris, true)
      })

      const prefsRes = await api.call('/api/v1/prefs.get', undefined, { workspaceScoped: false, domain: 'prefs' })
      if (prefsRes.ok && !stopped) store.applyPrefsEntries({ ...prefsRes.data.prefs, ...pendingPrefs })

      const initialPaths = await host.initWorkspaces()
      if (stopped) return
      await resolveHostWorkspaces(initialPaths.length > 0 ? initialPaths : latestHostUris, true)

      if (!stopped) {
        reconcileSyncTimers()
        if (isFocusedOnActiveProject()) void reportAttention()
      }
    },
    stop() {
      stopped = true
      stopTimers()
      watcher?.dispose()
      watcher = null
      offHostWorkspaces()
      offApiConn()
      offApiRecovered()
    },
    isVisible: () => visible,
    isFocused: () => focused,
    isFocusedOnActiveProject,
    recheckVisibility: handleVisibilityChange,
    setContainerElement: (el) => { watcher?.setElement(el) },
    switchWorkspace,
    async syncToHostWorkspace() {
      const startEpoch = api.getSwitchEpoch()
      await resolveHostWorkspaces(latestHostUris, true)
      if (stopped || startEpoch !== api.getSwitchEpoch()) return
      const hostCwd = store.getState().view.hostCwd
      if (hostCwd) await switchWorkspace(hostCwd, 'follow')
    },
    refreshCurrent,
    async applyWriteRev(cwd) {
      const targetCwd = cwd || store.getState().view.activeCwd
      if (!targetCwd || stopped) return
      const epoch = api.getSwitchEpoch()
      await api.call('/api/v1/snapshot.refresh', { cwd: targetCwd, reason: 'write', force: true }, { epoch, workspaceScoped: true, domain: 'snapshot-refresh', abortPreviousInDomain: true })
      if (stopped || epoch !== api.getSwitchEpoch()) return
      await readFullWorkspace(targetCwd, epoch)
    },
    pollOnce,
    refreshNotifications: () => refreshNotificationsForActiveWorkspace({ api, store, isStopped: () => stopped }),
    ackNotifications: (req) => ackNotificationsForActiveWorkspace({ api, store, isStopped: () => stopped }, req),
    async updatePref(key, value) {
      pendingPrefs[key] = value
      store.applyPrefsEntries({ ...store.getState().view.prefsEntries, ...pendingPrefs })
      const runWrite = async (): Promise<boolean> => {
        const res = await api.call('/api/v1/prefs.set', { key, value }, { workspaceScoped: false, domain: 'prefs-set' })
        if (pendingPrefs[key] === value) delete pendingPrefs[key]
        if (res.ok && !stopped) {
          store.applyPrefsEntries({ ...res.data.prefs, ...pendingPrefs })
          return true
        }
        return false
      }
      const task = prefWriteQueue.then(runWrite, runWrite)
      prefWriteQueue = task.then(() => {}, () => {})
      return task
    },
    async addManualWorkspace(cwd) {
      const clean = String(cwd || '').trim()
      if (!clean) return
      const curList = store.getState().view.workspaces
      if (!curList.some((w) => canonicalizeWorkspaceCwd(w.cwd) === canonicalizeWorkspaceCwd(clean))) {
        const nextItem: WorkspaceSummaryItem = { cwd: clean, name: projectNameFromCwd(clean) || clean, backendId: null, active: true }
        store.setWorkspaces([nextItem, ...curList])
      }
      await switchWorkspace(clean)
    },
  }
}
