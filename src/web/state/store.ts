/**
 * src/web/state/store.ts —— 双层客户端状态库（基于 React 19 useSyncExternalStore）
 *
 * 严格隔离两层状态（遵循 ADR 20261209 §2.2）：
 *   1. byWorkspace[canonicalCwd]：工作区共享投影缓存（rev、etag、snapshot、checks、notifications、labelColors、syncState）；
 *   2. view：当前面板实例私有阅读态（follow/pinned 模式、activeCwd、switchEpoch、activeTab、共享偏好 prefs
 *      与按规范化工作区根路径隔离的 byWorkspaceDrafts 草稿/筛选状态）。
 *
 * 严禁依赖 window.localStorage：全部持久化偏好只接受来自 Sidecar `/api/v1/prefs.*` 的快照。
 */

import * as React from 'react'

import type {
  ChecksData,
  ChecksSnapshotStats,
  LabelColorEntry,
  NotificationsListData,
  SnapshotChangesData,
  SnapshotReadData,
  WorkspaceSummaryItem,
} from '../../shared/api-contract/index.js'
import { SNAPSHOT_CHANGES_MAX_ROWS } from '../../shared/time-config/src/values.js'
import type { ConnectionStatus } from '../api/client.js'
import { parseSharedPrefs, type SharedPrefsSnapshot } from '../inline/shared-prefs.js'
import {
  canonicalizeWorkspaceCwd,
  mergeIncrementalSnapshot,
  summarizeWorkspaceCounts,
  type WorkspaceChecksSummary,
  type WorkspaceStatusCounts,
} from './snapshot-merge.js'

export { canonicalizeWorkspaceCwd, summarizeWorkspaceCounts, type WorkspaceStatusCounts }

export type SyncState = 'idle' | 'loading' | 'degraded' | 'reconnecting'
export type WorkspaceFollowMode = 'follow' | 'pinned'
export type AppTabId = 'board' | 'map-v2' | 'skills' | 'checks' | 'settings'
export type TicketFilterState = 'open' | 'closed' | 'all'
export type QuickFilterKind = 'all' | 'ready' | 'bug' | 'triage'
export type ThemeMode = 'light' | 'dark'
export interface WorkspaceChecksState extends WorkspaceChecksSummary {
  readonly snapshotStats?: ChecksSnapshotStats
}

function isValidSnapshotStats(value: unknown): value is ChecksSnapshotStats {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const s = value as ChecksSnapshotStats
  return (
    (typeof s.bytes === 'number' && Number.isFinite(s.bytes))
    || (typeof s.issueRows === 'number' && Number.isFinite(s.issueRows))
    || s.mode === 'writable'
    || s.mode === 'readonly'
    || (typeof s.storageKind === 'string' && s.storageKind.trim().length > 0)
  )
}

export interface WorkspaceNotificationsState {
  readonly items: Array<Record<string, unknown>>
  readonly unreadCount: number
}

export interface WorkspaceProjectionState {
  readonly canonicalCwd: string
  readonly rawCwd: string
  readonly rev: number
  readonly etag?: string
  readonly backendId: string | null
  readonly snapshot: Record<string, unknown> | null
  readonly checks: WorkspaceChecksState | null
  readonly notifications: WorkspaceNotificationsState
  readonly labelColors: LabelColorEntry[]
  readonly updatedAt: number | null
  readonly syncState: SyncState
  readonly lastError: string | null
}

export interface WorkspaceDraftState {
  readonly searchQuery: string
  readonly filterState: TicketFilterState
  readonly filterLabels: string[]
  readonly selectedTicketKey: string | null
  readonly commentDraft: string
  readonly quickFilter: QuickFilterKind
  readonly selectedContainerKey?: string
}

export interface ViewPrivateState {
  readonly mode: WorkspaceFollowMode
  readonly activeCwd: string
  readonly hostCwd: string
  readonly workspaces: WorkspaceSummaryItem[]
  readonly switchEpoch: number
  readonly activeTab: AppTabId
  readonly prefs: SharedPrefsSnapshot
  readonly prefsEntries: Record<string, string>
  readonly byWorkspaceDrafts: Record<string, WorkspaceDraftState>
  readonly connectionStatus: ConnectionStatus
  readonly isPaneVisible: boolean
  readonly windowFocused: boolean
  readonly theme: ThemeMode
}

export interface ClientStateModel {
  readonly byWorkspace: Record<string, WorkspaceProjectionState>
  readonly view: ViewPrivateState
}

export const DEFAULT_WORKSPACE_DRAFT: WorkspaceDraftState = Object.freeze({
  searchQuery: '',
  filterState: 'open',
  filterLabels: [],
  selectedTicketKey: null,
  commentDraft: '',
  quickFilter: 'all',
  selectedContainerKey: '',
})

export function createDefaultWorkspaceDraft(): WorkspaceDraftState {
  return {
    ...DEFAULT_WORKSPACE_DRAFT,
    filterLabels: [],
  }
}

function createEmptyBucket(canonicalCwd: string, rawCwd: string): WorkspaceProjectionState {
  return {
    canonicalCwd,
    rawCwd,
    rev: 0,
    backendId: null,
    snapshot: null,
    checks: null,
    notifications: { items: [], unreadCount: 0 },
    labelColors: [],
    updatedAt: null,
    syncState: 'idle',
    lastError: null,
  }
}

export interface WebClientStoreOptions {
  readonly initialTab?: AppTabId
  readonly initialTheme?: ThemeMode
  readonly initialVisible?: boolean
  readonly initialPrefs?: Record<string, string>
}

export interface WebClientStore {
  getState(): ClientStateModel
  subscribe(listener: () => void): () => void
  getWorkspaceBucket(cwd: string): WorkspaceProjectionState | null
  getWorkspaceDraft(cwd: string): WorkspaceDraftState
  setWorkspaceSyncState(cwd: string, syncState: SyncState, error?: string | null): void
  applySnapshotRead(rawCwd: string, data: SnapshotReadData, opts?: { degraded?: boolean; now?: number }): void
  applySnapshotChanges(rawCwd: string, data: SnapshotChangesData, opts?: { now?: number }): { needsFullRead: boolean }
  applyChecks(rawCwd: string, data: ChecksData): void
  applyNotifications(rawCwd: string, data: NotificationsListData): void
  applyLabelColors(rawCwd: string, rows: LabelColorEntry[]): void
  setActiveWorkspace(cwd: string, mode: WorkspaceFollowMode, switchEpoch: number): void
  setViewMode(mode: WorkspaceFollowMode): void
  setWorkspaces(workspaces: WorkspaceSummaryItem[], hostCwd?: string): void
  setActiveTab(tab: AppTabId): void
  applyPrefsEntries(entries: Record<string, string>): void
  updateWorkspaceDraft(cwd: string, patch: Partial<WorkspaceDraftState>): void
  setConnectionStatus(status: ConnectionStatus): void
  setPaneVisible(visible: boolean): void
  setWindowFocused(focused: boolean): void
  setTheme(theme: ThemeMode): void
}

export function createClientStore(options: WebClientStoreOptions = {}): WebClientStore {
  const initialEntries = options.initialPrefs ? { ...options.initialPrefs } : {}
  let state: ClientStateModel = {
    byWorkspace: {},
    view: {
      mode: 'follow',
      activeCwd: '',
      hostCwd: '',
      workspaces: [],
      switchEpoch: 1,
      activeTab: options.initialTab ?? 'board',
      prefs: parseSharedPrefs(initialEntries),
      prefsEntries: initialEntries,
      byWorkspaceDrafts: {},
      connectionStatus: 'connected',
      isPaneVisible: options.initialVisible ?? true,
      windowFocused: true,
      theme: options.initialTheme ?? 'light',
    },
  }

  const listeners = new Set<() => void>()
  const emit = (): void => {
    for (const listener of Array.from(listeners)) {
      try { listener() } catch {}
    }
  }

  const updateBucket = (
    rawCwd: string,
    updater: (prev: WorkspaceProjectionState) => WorkspaceProjectionState,
  ): void => {
    const canon = canonicalizeWorkspaceCwd(rawCwd)
    if (!canon) return
    const prev = state.byWorkspace[canon] ?? createEmptyBucket(canon, rawCwd)
    const next = updater(prev)
    if (next === prev && state.byWorkspace[canon]) return
    state = { ...state, byWorkspace: { ...state.byWorkspace, [canon]: next } }
    emit()
  }

  const updateView = (patch: Partial<ViewPrivateState>): void => {
    state = { ...state, view: { ...state.view, ...patch } }
    emit()
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getWorkspaceBucket(cwd) {
      const canon = canonicalizeWorkspaceCwd(cwd)
      return canon ? (state.byWorkspace[canon] ?? null) : null
    },
    getWorkspaceDraft(cwd) {
      const canon = canonicalizeWorkspaceCwd(cwd)
      return canon ? (state.view.byWorkspaceDrafts[canon] ?? DEFAULT_WORKSPACE_DRAFT) : DEFAULT_WORKSPACE_DRAFT
    },
    setWorkspaceSyncState(cwd, syncState, error = null) {
      updateBucket(cwd, (prev) => ({ ...prev, rawCwd: cwd || prev.rawCwd, syncState, lastError: error }))
    },
    applySnapshotRead(rawCwd, data, opts = {}) {
      const targetCwd = data.cwd || rawCwd
      updateBucket(targetCwd, (prev) => ({
        ...prev,
        rawCwd: targetCwd || prev.rawCwd,
        rev: data.rev,
        backendId: data.backendId ?? prev.backendId,
        snapshot: data.snapshot ?? prev.snapshot,
        updatedAt: data.updatedAt ?? opts.now ?? Date.now(),
        syncState: opts.degraded ? 'degraded' : 'idle',
        lastError: null,
      }))
    },
    applySnapshotChanges(rawCwd, data, opts = {}) {
      const targetCwd = data.cwd || rawCwd
      const canon = canonicalizeWorkspaceCwd(targetCwd)
      const prev = canon ? state.byWorkspace[canon] : undefined

      if (data.unchanged === true || data.changed === false) {
        updateBucket(targetCwd, (cur) => ({
          ...cur,
          rev: data.rev,
          etag: data.etag ?? cur.etag,
          updatedAt: opts.now ?? cur.updatedAt ?? Date.now(),
          syncState: 'idle',
          lastError: null,
        }))
        return { needsFullRead: false }
      }

      const deltaObj = data.snapshot && typeof data.snapshot === 'object' && !Array.isArray(data.snapshot)
        ? (data.snapshot as Record<string, unknown>)
        : null
      const hasFullArrays = Boolean(deltaObj && (Array.isArray(deltaObj.issues) || Array.isArray(deltaObj.maps)))

      if (data.full === true && !hasFullArrays) {
        updateBucket(targetCwd, (cur) => ({ ...cur, etag: data.etag ?? cur.etag, syncState: 'loading' }))
        return { needsFullRead: true }
      }
      if (hasFullArrays && deltaObj) {
        updateBucket(targetCwd, (cur) => ({
          ...cur,
          rev: data.rev,
          etag: data.etag ?? cur.etag,
          snapshot: deltaObj,
          updatedAt: opts.now ?? Date.now(),
          syncState: 'idle',
          lastError: null,
        }))
        return { needsFullRead: false }
      }
      const hasDeltaItems = Boolean(
        deltaObj && (
          (Array.isArray(deltaObj.changed) && deltaObj.changed.length > 0)
          || (Array.isArray(deltaObj.missing) && deltaObj.missing.length > 0)
        ),
      )
      if (data.changed === true && !hasDeltaItems) {
        updateBucket(targetCwd, (cur) => ({ ...cur, etag: data.etag ?? cur.etag, syncState: 'loading' }))
        return { needsFullRead: true }
      }
      const changedCount = deltaObj && Array.isArray(deltaObj.changed) ? deltaObj.changed.length : 0
      if (!prev || !prev.snapshot || changedCount > SNAPSHOT_CHANGES_MAX_ROWS) {
        updateBucket(targetCwd, (cur) => ({ ...cur, etag: data.etag ?? cur.etag, syncState: 'loading' }))
        return { needsFullRead: true }
      }
      const merged = deltaObj ? mergeIncrementalSnapshot(prev.snapshot, deltaObj) : prev.snapshot
      updateBucket(targetCwd, (cur) => ({
        ...cur,
        rev: data.rev,
        etag: data.etag ?? cur.etag,
        snapshot: merged,
        updatedAt: opts.now ?? Date.now(),
        syncState: 'idle',
        lastError: null,
      }))
      return { needsFullRead: false }
    },
    applyChecks(rawCwd, data) {
      // 同工作区若新回包未带 snapshotStats，保留既有有效读数，避免切页签或降级回包清空；不同 cwd 由 bucket 键天然隔离。
      updateBucket(data.cwd || rawCwd, (prev) => {
        const nextStats = isValidSnapshotStats(data.snapshotStats)
          ? { ...data.snapshotStats }
          : prev.checks?.snapshotStats
        return {
          ...prev,
          backendId: data.backendId ?? prev.backendId,
          checks: {
            items: Array.isArray(data.items) ? data.items : [],
            passed: Number(data.passed || 0),
            total: Number(data.total || 0),
            ...(nextStats ? { snapshotStats: nextStats } : {}),
          },
        }
      })
    },
    applyNotifications(rawCwd, data) {
      updateBucket(rawCwd, (prev) => ({
        ...prev,
        notifications: { items: Array.isArray(data.items) ? data.items : [], unreadCount: Number(data.unreadCount || 0) },
      }))
    },
    applyLabelColors(rawCwd, rows) {
      updateBucket(rawCwd, (prev) => ({ ...prev, labelColors: Array.isArray(rows) ? rows : [] }))
    },
    setActiveWorkspace(cwd, mode, switchEpoch) {
      const canon = canonicalizeWorkspaceCwd(cwd)
      const byWorkspace = canon && !state.byWorkspace[canon]
        ? { ...state.byWorkspace, [canon]: createEmptyBucket(canon, cwd) }
        : state.byWorkspace
      state = { byWorkspace, view: { ...state.view, activeCwd: cwd, mode, switchEpoch } }
      emit()
    },
    setViewMode(mode) { if (state.view.mode !== mode) updateView({ mode }) },
    setWorkspaces(workspaces, hostCwd) {
      updateView({ workspaces: Array.isArray(workspaces) ? workspaces : [], ...(hostCwd !== undefined ? { hostCwd } : {}) })
    },
    setActiveTab(activeTab) { if (state.view.activeTab !== activeTab) updateView({ activeTab }) },
    applyPrefsEntries(entries) {
      const nextEntries = entries && typeof entries === 'object' ? { ...entries } : {}
      updateView({ prefsEntries: nextEntries, prefs: parseSharedPrefs(nextEntries) })
    },
    updateWorkspaceDraft(cwd, patch) {
      const canon = canonicalizeWorkspaceCwd(cwd)
      if (!canon) return
      const cur = state.view.byWorkspaceDrafts[canon] ?? DEFAULT_WORKSPACE_DRAFT
      updateView({ byWorkspaceDrafts: { ...state.view.byWorkspaceDrafts, [canon]: { ...cur, ...patch } } })
    },
    setConnectionStatus(connectionStatus) { if (state.view.connectionStatus !== connectionStatus) updateView({ connectionStatus }) },
    setPaneVisible(isPaneVisible) { if (state.view.isPaneVisible !== isPaneVisible) updateView({ isPaneVisible }) },
    setWindowFocused(windowFocused) { if (state.view.windowFocused !== windowFocused) updateView({ windowFocused }) },
    setTheme(theme) { if (state.view.theme !== theme) updateView({ theme }) },
  }
}

/** React 19 外部存储订阅 Hook：按选择器返回稳定切片，状态树引用不变时不重复计算。 */
export function useClientStore<T>(store: WebClientStore, selector: (state: ClientStateModel) => T): T {
  const cacheRef = React.useRef<{ state: ClientStateModel; selected: T } | null>(null)
  const getSnapshot = React.useCallback(() => {
    const curState = store.getState()
    if (cacheRef.current && cacheRef.current.state === curState) return cacheRef.current.selected
    const selected = selector(curState)
    cacheRef.current = { state: curState, selected }
    return selected
  }, [store, selector])
  return React.useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot)
}
