/**
 * 原生 Git 版本管理前端域模型与状态类型定义。
 * 只保留浏览器端渲染与两步三段式预检-签票写操作所需的纯类型，不引入 Node/服务端实现。
 */

import type { WebApiClient } from '../../api/client.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'

export type VcSubViewId = 'changes' | 'history' | 'branches' | 'worktrees' | 'tools'

export type VcTaskStatus =
  | 'queued'
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'done'
  | 'error'
  | 'interrupted'

export interface VcErrorInfo {
  readonly kind?: string
  readonly reason?: string
  readonly message: string
}

export interface VcFileEntry {
  readonly path: string
  readonly origPath?: string
  readonly status?: string
  readonly staged?: boolean
  readonly unstaged?: boolean
  readonly untracked?: boolean
  readonly conflicted?: boolean
  readonly additions?: number
  readonly deletions?: number
}

export interface VcCommitEntry {
  readonly oid: string
  readonly shortOid: string
  readonly subject: string
  readonly body?: string
  readonly authorName?: string
  readonly authorEmail?: string
  readonly timestampMs?: number
  readonly refs?: readonly string[]
  readonly note?: string
}

export interface VcDiffLine {
  readonly kind: 'add' | 'del' | 'context' | 'hunk' | 'filehead' | 'no-newline' | string
  readonly text: string
}

export interface VcDiffState {
  readonly path: string
  readonly section: 'staged' | 'unstaged' | 'untracked'
  readonly loading: boolean
  readonly error: string | null
  readonly lines: readonly VcDiffLine[]
  readonly truncated: boolean
  readonly reason?: string
}

export interface VcCommitFormInfo {
  readonly loaded: boolean
  readonly loading: boolean
  readonly error: string | null
  readonly authorName: string
  readonly authorEmail: string
  readonly signingEnabled: boolean
  readonly template: string
  readonly amendAvailable: boolean
  readonly amendOid: string
  readonly amendShort: string
  readonly amendSubject: string
  readonly amendMessage: string
}

export interface VcTaskRecord {
  readonly taskId: string
  readonly op: string
  readonly title: string
  readonly status: VcTaskStatus | string
  readonly message: string
  readonly startedAtMs?: number
  readonly updatedAtMs?: number
  readonly finishedAtMs?: number
  readonly progressText?: string
  readonly progressPercent?: number | null
  readonly lines: readonly string[]
  readonly error?: string | null
}

export interface VcBranchItem {
  readonly name: string
  readonly oid: string
  readonly current: boolean
  readonly upstream: string
  readonly ahead: number
  readonly behind: number
  readonly gone: boolean
  readonly commitDateMs?: number
  readonly subject: string
}

export interface VcTagItem {
  readonly name: string
  readonly oid: string
  readonly subject?: string
}

export interface VcBranchesData {
  readonly loaded: boolean
  readonly loading: boolean
  readonly error: string | null
  readonly current: string
  readonly branches: readonly VcBranchItem[]
  readonly tags: readonly VcTagItem[]
  readonly merged: readonly string[]
  readonly notMerged: readonly string[]
}

export interface VcRemoteInfo {
  readonly name: string
  readonly fetchUrl: string
  readonly pushUrl: string
  readonly branchCount: number
  readonly branches: readonly string[]
}

export interface VcWorktreeRow {
  readonly path: string
  readonly head: string
  readonly branch: string
  readonly main: boolean
  readonly bare: boolean
  readonly locked: boolean
  readonly prunable: boolean
}

export interface VcStashEntry {
  readonly selector: string
  readonly index: number
  readonly branch: string
  readonly message: string
  readonly oid?: string
  readonly timestampMs?: number
}

export interface VcPrecheckPreview {
  readonly scope: 'branch' | 'sync' | 'undo' | 'worktree' | 'stash' | 'conflict' | 'config' | 'maintenance'
  readonly op: string
  readonly ticketId: string
  readonly title: string
  readonly summary: string
  readonly command?: string
  readonly danger?: string
  readonly recovery?: string
  readonly confirmRequired: boolean
  readonly payload: Readonly<Record<string, unknown>>
}

export interface VcConflictFileItem {
  readonly path: string
  readonly stages?: readonly string[]
  readonly detail?: string
}

export interface VcRebaseItem {
  readonly index: number
  readonly action: string
  readonly oid: string
  readonly subject: string
}

export interface VcSubmoduleItem {
  readonly path: string
  readonly name?: string
  readonly oid?: string
  readonly status?: string
  readonly describe?: string
}

export interface VcConfigEntry {
  readonly key: string
  readonly value: string
  readonly scope?: string
}

export interface VcToolsState {
  readonly conflictsLoading: boolean
  readonly conflictsError: string | null
  readonly conflicts: readonly VcConflictFileItem[]
  readonly conflictMarkerText: string
  readonly rebaseLoading: boolean
  readonly rebaseError: string | null
  readonly rebaseActive: boolean
  readonly rebaseSummary: string
  readonly rebaseTodos: readonly VcRebaseItem[]
  readonly submodulesLoading: boolean
  readonly submodulesError: string | null
  readonly submodules: readonly VcSubmoduleItem[]
  readonly configLoading: boolean
  readonly configError: string | null
  readonly configEntries: readonly VcConfigEntry[]
  readonly diagnosticsLoading: boolean
  readonly diagnosticsError: string | null
  readonly diagnosticsResult: string
  readonly maintenanceLoading: boolean
  readonly maintenanceError: string | null
  readonly maintenanceSummary: string
}

export interface VcFirstScreenState {
  readonly repoKind: 'loading' | 'ready' | 'not-repo' | 'error'
  readonly readAtMs: number
  readonly errorMessage: string | null
  readonly branch: string
  readonly detached: boolean
  readonly oid: string
  readonly shortOid: string
  readonly worktreeDisplay: string
  readonly worktreePath: string
  readonly upstream: string
  readonly remote: string
  readonly ahead: number
  readonly behind: number
  readonly merging: boolean
  readonly rebasing: boolean
  readonly cherryPicking: boolean
  readonly reverting: boolean
  readonly bisecting: boolean
  readonly hasCommits: boolean
  readonly bare: boolean
  readonly gitVersion: string
  readonly staged: readonly VcFileEntry[]
  readonly unstaged: readonly VcFileEntry[]
  readonly untracked: readonly VcFileEntry[]
  readonly stagedCount: number
  readonly unstagedCount: number
  readonly conflictCount: number
  readonly commits: readonly VcCommitEntry[]
  readonly hasMoreHistory: boolean
  readonly worktrees: readonly VcWorktreeRow[]
  readonly stashes: readonly VcStashEntry[]
}

export interface VcCloneFormState {
  readonly url: string
  readonly dir: string
  readonly branch: string
  readonly depth: string
  readonly offline: boolean
  readonly busy: boolean
  readonly checkMessage: string | null
  readonly error: string | null
}

export interface VcControllerState {
  readonly activeCwd: string
  readonly activeView: VcSubViewId
  readonly loadingFirstScreen: boolean
  readonly firstScreen: VcFirstScreenState
  readonly actionBusy: boolean
  readonly bannerNotice: string | null
  readonly bannerError: string | null
  readonly diff: VcDiffState | null
  readonly commitForm: VcCommitFormInfo
  readonly historyCommits: readonly VcCommitEntry[]
  readonly historyHasMore: boolean
  readonly historyLoading: boolean
  readonly historySearchQuery: string
  readonly historyError: string | null
  readonly selectedCommitNote: { readonly rev: string; readonly text: string } | null
  readonly branchesData: VcBranchesData
  readonly remotesLoading: boolean
  readonly remotesError: string | null
  readonly remotes: readonly VcRemoteInfo[]
  readonly worktreeActionBusy: boolean
  readonly stashPreview: { readonly selector: string; readonly text: string } | null
  readonly tools: VcToolsState
  readonly pendingConfirm: VcPrecheckPreview | null
  readonly cloneForm: VcCloneFormState
  readonly activeTask: VcTaskRecord | null
  readonly pollingPaused: boolean
  readonly pollCount: number
}

export interface VcActions {
  readonly setActiveView: (view: VcSubViewId) => void
  readonly refreshFirstScreen: () => Promise<void>
  readonly clearNotices: () => void
  readonly clearPendingConfirm: () => void
  readonly confirmPendingAction: () => Promise<void>
  // 改动与提交
  readonly selectDiffFile: (file: VcFileEntry, section: 'staged' | 'unstaged' | 'untracked') => Promise<void>
  readonly stageFile: (path: string) => Promise<void>
  readonly stageAll: () => Promise<void>
  readonly unstageFile: (path: string) => Promise<void>
  readonly unstageAll: () => Promise<void>
  readonly loadCommitForm: () => Promise<void>
  readonly submitCommit: (opts: {
    readonly message: string
    readonly amend: boolean
    readonly all: boolean
    readonly signoff: boolean
    readonly skipHooks: boolean
  }) => Promise<boolean>
  // 历史、备注与撤销
  readonly loadMoreHistory: () => Promise<void>
  readonly searchHistory: (query: string) => Promise<void>
  readonly loadCommitNote: (rev: string) => Promise<void>
  readonly saveCommitNote: (rev: string, text: string) => Promise<boolean>
  readonly precheckUndo: (opts: {
    readonly op: 'reset-soft' | 'reset-mixed' | 'reset-hard' | 'revert' | 'cherry-pick'
    readonly target: string
    readonly message?: string
  }) => Promise<void>
  // 分支、标签与远端同步
  readonly loadBranchesAndRemotes: () => Promise<void>
  readonly precheckBranchOp: (opts: {
    readonly op: 'create' | 'switch' | 'delete' | 'tag-create' | 'tag-delete'
    readonly name: string
    readonly from?: string
    readonly force?: boolean
  }) => Promise<void>
  readonly precheckRemoteOp: (opts: {
    readonly action: 'add' | 'remove'
    readonly name: string
    readonly url?: string
  }) => Promise<void>
  readonly precheckSyncOp: (opts: {
    readonly action: 'fetch' | 'pull-ff-only' | 'pull-merge' | 'pull-rebase' | 'push' | 'push-upstream' | 'force-push'
    readonly remote?: string
    readonly branch?: string
  }) => Promise<void>
  // 工作树与贮藏
  readonly precheckWorktreeOp: (opts: {
    readonly op: 'add' | 'remove' | 'prune' | 'lock' | 'unlock'
    readonly path?: string
    readonly branch?: string
    readonly reason?: string
  }) => Promise<void>
  readonly refreshStashes: () => Promise<void>
  readonly inspectStash: (selector: string) => Promise<void>
  readonly precheckStashOp: (opts: {
    readonly op: 'push' | 'push-untracked' | 'apply' | 'pop' | 'drop'
    readonly message?: string
    readonly selector?: string
  }) => Promise<void>
  // 进阶工具
  readonly loadConflicts: () => Promise<void>
  readonly inspectConflictFile: (path: string) => Promise<void>
  readonly precheckConflictOp: (opts: {
    readonly op: 'take-side' | 'mark-resolved' | 'op-continue' | 'op-abort'
    readonly path?: string
    readonly side?: 'ours' | 'theirs'
  }) => Promise<void>
  readonly loadRebaseState: () => Promise<void>
  readonly loadSubmodules: () => Promise<void>
  readonly loadConfig: () => Promise<void>
  readonly precheckConfigSet: (opts: {
    readonly key: string
    readonly value: string
    readonly scope: 'local' | 'global'
  }) => Promise<void>
  readonly runDiagnostic: (
    kind: 'bisect-status' | 'for-each-ref' | 'grep' | 'replace-list' | 'rev-parse',
    params?: Readonly<Record<string, unknown>>,
  ) => Promise<void>
  readonly loadMaintenance: (
    op?:
      | 'overview'
      | 'objects'
      | 'unreachable'
      | 'repack'
      | 'commit-graph'
      | 'multi-pack-index'
      | 'pack-refs'
      | 'maintenance-status',
  ) => Promise<void>
  readonly precheckMaintenanceGc: () => Promise<void>
  readonly startMaintenanceFsck: () => Promise<void>
  // 克隆与长任务
  readonly updateCloneForm: (patch: Partial<VcCloneFormState>) => void
  readonly precheckAndStartClone: () => Promise<void>
  readonly cancelActiveTask: () => Promise<void>
  readonly dismissFinishedTask: () => void
  readonly queryActiveTaskOnce: () => Promise<void>
}

export interface VcControllerResult {
  readonly state: VcControllerState
  readonly actions: VcActions
}

export type VcFeatureProps = FeatureTabProps
export type VcApiClient = WebApiClient
export type LocaleCode = FeatureTabProps['locale']
