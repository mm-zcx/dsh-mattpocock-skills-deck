/**
 * 原生 Git 版本管理前端纯辅助函数集合。
 * 负责载荷防御性解析、错误文案提取、终态判断、请求序号生成与多语言文案映射。
 */

import type { ApiResult } from '../../../shared/api-contract/index.js'
import type {
  LocaleCode,
  VcBranchItem,
  VcBranchesData,
  VcCommitEntry,
  VcCommitFormInfo,
  VcFileEntry,
  VcFirstScreenState,
  VcRemoteInfo,
  VcStashEntry,
  VcTagItem,
  VcTaskRecord,
  VcToolsState,
  VcWorktreeRow,
} from './vc-types.js'

let vcRequestCounter = 0

/** 生成单调递增的前端写操作请求编号，保证签票执行可追踪且不重复。 */
export function makeVcRequestId(prefix = 'vc'): string {
  vcRequestCounter += 1
  return `${prefix}-${Date.now().toString(36)}-${vcRequestCounter.toString(36)}`
}

/** 根据当前界面语言返回对应中文或英文文案。 */
export function vcText(locale: LocaleCode, zh: string, en: string): string {
  return String(locale).toLowerCase().startsWith('en') ? en : zh
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

export function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/** 构造空的首屏初始状态对象，切仓与挂载前用于安全重置展示。 */
export function createEmptyFirstScreen(
  repoKind: VcFirstScreenState['repoKind'] = 'loading',
  errorMessage: string | null = null,
): VcFirstScreenState {
  return {
    repoKind,
    readAtMs: 0,
    errorMessage,
    branch: '',
    detached: false,
    oid: '',
    shortOid: '',
    worktreeDisplay: '',
    worktreePath: '',
    upstream: '',
    remote: '',
    ahead: 0,
    behind: 0,
    merging: false,
    rebasing: false,
    cherryPicking: false,
    reverting: false,
    bisecting: false,
    hasCommits: true,
    bare: false,
    gitVersion: '',
    staged: [],
    unstaged: [],
    untracked: [],
    stagedCount: 0,
    unstagedCount: 0,
    conflictCount: 0,
    commits: [],
    hasMoreHistory: false,
    worktrees: [],
    stashes: [],
  }
}

export function createEmptyCommitForm(): VcCommitFormInfo {
  return {
    loaded: false,
    loading: false,
    error: null,
    authorName: '',
    authorEmail: '',
    signingEnabled: false,
    template: '',
    amendAvailable: false,
    amendOid: '',
    amendShort: '',
    amendSubject: '',
    amendMessage: '',
  }
}

export function createEmptyBranchesData(): VcBranchesData {
  return {
    loaded: false,
    loading: false,
    error: null,
    current: '',
    branches: [],
    tags: [],
    merged: [],
    notMerged: [],
  }
}

export function createEmptyToolsState(): VcToolsState {
  return {
    conflictsLoading: false,
    conflictsError: null,
    conflicts: [],
    conflictMarkerText: '',
    rebaseLoading: false,
    rebaseError: null,
    rebaseActive: false,
    rebaseSummary: '',
    rebaseTodos: [],
    submodulesLoading: false,
    submodulesError: null,
    submodules: [],
    configLoading: false,
    configError: null,
    configEntries: [],
    diagnosticsLoading: false,
    diagnosticsError: null,
    diagnosticsResult: '',
    maintenanceLoading: false,
    maintenanceError: null,
    maintenanceSummary: '',
  }
}

/** 统一判断任务状态是否已进入不再需要轮询的终态。 */
export function isTaskTerminal(status: string | undefined): boolean {
  const normalized = String(status ?? '').trim().toLowerCase()
  return (
    normalized === 'succeeded' ||
    normalized === 'failed' ||
    normalized === 'cancelled' ||
    normalized === 'done' ||
    normalized === 'error' ||
    normalized === 'interrupted' ||
    normalized === 'completed' ||
    normalized === 'aborted'
  )
}

/** 将 Git 原始错误记录或拒绝原因格式化为可展示给用户的单行文本。 */
export function formatVcErrorRecord(value: unknown, fallback = ''): string {
  if (typeof value === 'string' && value.trim()) {
    return value.trim()
  }
  const rec = asRecord(value)
  if (!rec) return fallback
  const direct = asString(rec.message).trim()
  if (direct) return direct
  const detail = asString(rec.detail).trim()
  if (detail) return detail
  const stderr = asString(rec.stderr).trim()
  if (stderr) return stderr
  const reason = asString(rec.reason).trim()
  if (reason) return reason
  const kind = asString(rec.kind).trim()
  if (kind) return kind
  return fallback
}

/**
 * 从 ApiResult 中提取 HTTP 层或 Git 业务层的失败原因。
 * 当调用本身成功且业务 `{ ok: true }` 时返回 `null`。
 */
export function extractPayloadError<T>(result: ApiResult<T>, fallback: string): string | null {
  if (!result.ok) {
    return result.error?.message || fallback
  }
  const data = asRecord(result.data)
  if (!data) return null
  if (data.ok === false) {
    const decision = asRecord(data.decision)
    const msg =
      formatVcErrorRecord(data.error) ||
      asString(data.message).trim() ||
      asString(data.reason).trim() ||
      (decision ? formatVcErrorRecord(decision.reason || decision.message || decision) : '')
    return msg || fallback
  }
  return null
}

/** 安全提取成功响应的记录对象，在 `ok: false` 时返回 `null`。 */
export function okDataRecord(result: ApiResult<unknown>): Record<string, unknown> | null {
  return result.ok ? asRecord(result.data) : null
}

function normalizeFileEntry(raw: unknown, section: 'staged' | 'unstaged' | 'untracked'): VcFileEntry | null {
  const rec = asRecord(raw)
  if (!rec) return null
  const path = asString(rec.path).trim()
  if (!path) return null
  const status = asString(rec.change) || asString(rec.status) || asString(rec.code) || asString(rec.xy)
  const isUntracked =
    section === 'untracked' ||
    rec.untracked === true ||
    status === 'untracked' ||
    status === '??' ||
    status === '?'
  return {
    path,
    origPath: asString(rec.origPath) || undefined,
    status: status || undefined,
    staged: section === 'staged' || rec.staged === true,
    unstaged: section === 'unstaged' && !isUntracked,
    untracked: isUntracked,
    conflicted: rec.conflict === true || rec.conflicted === true || status === 'UU' || status === 'AA' || status === 'DD',
    additions:
      typeof rec.addedLines === 'number'
        ? rec.addedLines
        : typeof rec.additions === 'number'
          ? rec.additions
          : undefined,
    deletions:
      typeof rec.deletedLines === 'number'
        ? rec.deletedLines
        : typeof rec.deletions === 'number'
          ? rec.deletions
          : undefined,
  }
}

export function normalizeCommitEntry(raw: unknown): VcCommitEntry | null {
  const rec = asRecord(raw)
  if (!rec) return null
  const oid = asString(rec.oid) || asString(rec.hash) || asString(rec.sha)
  if (!oid) return null
  const shortOid = asString(rec.shortOid) || asString(rec.short) || oid.slice(0, 7)
  const subject = asString(rec.subject) || asString(rec.message).split('\n')[0] || shortOid
  const refsRaw = Array.isArray(rec.refs) ? rec.refs : []
  const refs = refsRaw
    .map((item) => (typeof item === 'string' ? item : asString(asRecord(item)?.name)))
    .filter((item) => item.length > 0)
  return {
    oid,
    shortOid,
    subject,
    body: asString(rec.body) || undefined,
    authorName: asString(rec.authorName) || asString(asRecord(rec.author)?.name) || undefined,
    authorEmail: asString(rec.authorEmail) || asString(asRecord(rec.author)?.email) || undefined,
    timestampMs:
      typeof rec.timestampMs === 'number'
        ? rec.timestampMs
        : typeof rec.authorDateMs === 'number'
          ? rec.authorDateMs
          : typeof rec.dateMs === 'number'
            ? rec.dateMs
            : undefined,
    refs: refs.length > 0 ? refs : undefined,
    note: asString(rec.note) || undefined,
  }
}

function normalizeWorktreeRow(raw: unknown): VcWorktreeRow | null {
  const rec = asRecord(raw)
  if (!rec) return null
  const path = asString(rec.path) || asString(rec.dir)
  if (!path) return null
  return {
    path,
    head: asString(rec.head) || asString(rec.oid),
    branch: asString(rec.branch) || (rec.detached === true ? 'HEAD (detached)' : ''),
    main: rec.main === true || rec.isMain === true,
    bare: rec.bare === true,
    locked: rec.locked === true,
    prunable: rec.prunable === true,
  }
}

export function normalizeStashEntry(raw: unknown, fallbackIndex: number): VcStashEntry | null {
  const rec = asRecord(raw)
  if (!rec) return null
  const index = typeof rec.index === 'number' ? rec.index : fallbackIndex
  const selector = asString(rec.selector) || asString(rec.ref) || `stash@{${index}}`
  return {
    selector,
    index,
    branch: asString(rec.branch),
    message: asString(rec.message) || asString(rec.subject) || selector,
    oid: asString(rec.oid) || undefined,
    timestampMs: typeof rec.timestampMs === 'number' ? rec.timestampMs : undefined,
  }
}

/** 解析 `/api/v1/vc.firstScreen` 返回载荷并识别 `not-repo` 与各子切片状态。 */
export function parseFirstScreenPayload(rawData: unknown): VcFirstScreenState {
  const root = asRecord(rawData)
  if (!root) {
    return createEmptyFirstScreen('error', 'Invalid firstScreen response')
  }
  const firstScreen = asRecord(root.firstScreen) ?? root
  const slices = asRecord(firstScreen.slices)
  const workspaceSlice = asRecord(slices?.workspace)
  const workspaceErr = asRecord(workspaceSlice?.error) ?? asRecord(root.error)
  const errorKind = asString(workspaceErr?.kind) || asString(root.reason)

  if (
    errorKind === 'not-repo' ||
    (workspaceSlice?.state === 'err' && errorKind === 'not-repo')
  ) {
    return createEmptyFirstScreen('not-repo', null)
  }

  if (root.ok === false && errorKind !== 'not-repo') {
    const errText = formatVcErrorRecord(root.error, asString(root.message) || 'Failed to read repository')
    return createEmptyFirstScreen('error', errText)
  }

  if (workspaceSlice?.state === 'err') {
    const errText = formatVcErrorRecord(workspaceErr, 'Failed to inspect workspace')
    return createEmptyFirstScreen('error', errText)
  }

  const wsData = asRecord(workspaceSlice?.data)
  const identity = asRecord(wsData?.identity)
  const repo = asRecord(wsData?.repo)
  const syncSlice = asRecord(asRecord(slices?.sync)?.data)
  const changesSlice = asRecord(asRecord(slices?.changes)?.data)
  const historySlice = asRecord(asRecord(slices?.history)?.data)
  const worktreesSlice = asRecord(asRecord(slices?.worktrees)?.data)
  const stashesSlice = asRecord(asRecord(slices?.stashes)?.data)
  const versionSlice = asRecord(asRecord(slices?.version)?.data)

  const oid = asString(identity?.oid)
  const detached = asBoolean(identity?.detached)
  const shortOid = oid ? oid.slice(0, 7) : ''
  const branch = asString(identity?.branch) || (detached ? shortOid || 'HEAD' : 'HEAD')

  const rawStaged = Array.isArray(changesSlice?.staged) ? changesSlice.staged : []
  const rawUnstaged = Array.isArray(changesSlice?.unstaged) ? changesSlice.unstaged : []
  const rawUntrackedExplicit = Array.isArray(changesSlice?.untracked) ? changesSlice.untracked : []

  const staged: VcFileEntry[] = []
  for (const item of rawStaged) {
    const entry = normalizeFileEntry(item, 'staged')
    if (entry) staged.push(entry)
  }

  const unstaged: VcFileEntry[] = []
  const untracked: VcFileEntry[] = []
  const seenUntracked = new Set<string>()

  for (const item of rawUnstaged) {
    const entry = normalizeFileEntry(item, 'unstaged')
    if (!entry) continue
    if (entry.untracked) {
      if (!seenUntracked.has(entry.path)) {
        seenUntracked.add(entry.path)
        untracked.push(entry)
      }
    } else {
      unstaged.push(entry)
    }
  }
  for (const item of rawUntrackedExplicit) {
    const entry = normalizeFileEntry(item, 'untracked')
    if (entry && !seenUntracked.has(entry.path)) {
      seenUntracked.add(entry.path)
      untracked.push(entry)
    }
  }

  const rawCommits = Array.isArray(historySlice?.commits) ? historySlice.commits : []
  const commits = rawCommits
    .map((item) => normalizeCommitEntry(item))
    .filter((item): item is VcCommitEntry => item !== null)

  const worktrees: VcWorktreeRow[] = []
  const rawOthers = Array.isArray(worktreesSlice?.others) ? worktreesSlice.others : []
  const rawWorktreeList = Array.isArray(worktreesSlice?.worktrees) ? worktreesSlice.worktrees : []
  for (const item of [...rawWorktreeList, ...rawOthers]) {
    const row = normalizeWorktreeRow(item)
    if (row && !worktrees.some((existing) => existing.path === row.path)) {
      worktrees.push(row)
    }
  }
  const primaryWorktreePath = asString(identity?.worktreePath)
  if (primaryWorktreePath && !worktrees.some((row) => row.path === primaryWorktreePath)) {
    worktrees.unshift({
      path: primaryWorktreePath,
      head: oid,
      branch,
      main: true,
      bare: asBoolean(repo?.bare),
      locked: false,
      prunable: false,
    })
  }

  const rawStashes = Array.isArray(stashesSlice?.entries) ? stashesSlice.entries : []
  const stashes = rawStashes
    .map((item, idx) => normalizeStashEntry(item, idx))
    .filter((item): item is VcStashEntry => item !== null)

  const ahead =
    typeof identity?.ahead === 'number' ? identity.ahead : asNumber(syncSlice?.ahead)
  const behind =
    typeof identity?.behind === 'number' ? identity.behind : asNumber(syncSlice?.behind)

  return {
    repoKind: 'ready',
    readAtMs: asNumber(firstScreen.readAtMs, Date.now()),
    errorMessage: null,
    branch,
    detached,
    oid,
    shortOid,
    worktreeDisplay: asString(identity?.worktreeDisplay),
    worktreePath: primaryWorktreePath,
    upstream: asString(syncSlice?.upstream),
    remote: asString(syncSlice?.remote),
    ahead,
    behind,
    merging: asBoolean(repo?.merging),
    rebasing: asBoolean(repo?.rebasing),
    cherryPicking: asBoolean(repo?.cherryPicking),
    reverting: asBoolean(repo?.reverting),
    bisecting: asBoolean(repo?.bisecting),
    hasCommits: repo?.hasCommits !== false,
    bare: asBoolean(repo?.bare),
    gitVersion: asString(versionSlice?.gitVersion),
    staged,
    unstaged,
    untracked,
    stagedCount: asNumber(changesSlice?.stagedCount, staged.length),
    unstagedCount: asNumber(changesSlice?.unstagedCount, unstaged.length + untracked.length),
    conflictCount: asNumber(changesSlice?.conflictCount, 0),
    commits,
    hasMoreHistory: asBoolean(historySlice?.hasMore),
    worktrees,
    stashes,
  }
}

/** 标准化后台长任务记录，兼容 `taskId/id` 与 `status/state` 等字段差异。 */
export function parseTaskRecord(raw: unknown, fallbackOp = 'task'): VcTaskRecord | null {
  const rec = asRecord(raw)
  if (!rec) return null
  const taskId = asString(rec.taskId) || asString(rec.id)
  if (!taskId) return null
  const op = asString(rec.op) || asString(rec.kind) || asString(rec.action) || fallbackOp
  const rawState = asString(rec.state)
  const rawConclusion = asString(rec.conclusion)
  const status =
    rawState === 'done' && rawConclusion
      ? rawConclusion
      : asString(rec.status) || rawConclusion || rawState || 'running'
  const linesRaw = Array.isArray(rec.lines)
    ? rec.lines
    : Array.isArray(rec.output)
      ? rec.output
      : Array.isArray(rec.log)
        ? rec.log
        : []
  const lines = linesRaw
    .map((line) => (typeof line === 'string' ? line : asString(asRecord(line)?.text)))
    .filter((line) => line.length > 0)

  let progressText = ''
  let progressPercent: number | null = null
  if (typeof rec.progress === 'number' && Number.isFinite(rec.progress)) {
    progressPercent = Math.max(0, Math.min(100, Math.round(rec.progress)))
    progressText = `${progressPercent}%`
  } else if (typeof rec.progress === 'string') {
    progressText = rec.progress
  } else {
    const pRec = asRecord(rec.progress)
    if (pRec) {
      if (typeof pRec.percent === 'number' && Number.isFinite(pRec.percent)) {
        progressPercent = Math.max(0, Math.min(100, Math.round(pRec.percent)))
      }
      const phase = asString(pRec.phase) || asString(pRec.label) || asString(pRec.text)
      if (phase && progressPercent !== null) {
        progressText = `${phase} (${progressPercent}%)`
      } else if (phase) {
        progressText = phase
      } else if (typeof pRec.current === 'number' && typeof pRec.total === 'number' && pRec.total > 0) {
        const pct = Math.round((pRec.current / pRec.total) * 100)
        progressPercent = pct
        progressText = `${pRec.current}/${pRec.total} (${pct}%)`
      }
    }
  }

  const errText = asString(rec.failureLine) || formatVcErrorRecord(rec.error) || null
  const message =
    asString(rec.summary) ||
    asString(rec.message) ||
    asString(rec.detail) ||
    asString(rec.phase) ||
    errText ||
    progressText ||
    status

  return {
    taskId,
    op,
    title: asString(rec.title) || op,
    status,
    message,
    startedAtMs: typeof rec.startedAtMs === 'number' ? rec.startedAtMs : undefined,
    updatedAtMs: typeof rec.updatedAtMs === 'number' ? rec.updatedAtMs : undefined,
    finishedAtMs: typeof rec.finishedAtMs === 'number' ? rec.finishedAtMs : undefined,
    progressText: progressText || undefined,
    progressPercent,
    lines,
    error: errText,
  }
}

export function parseBranchesPayload(rawData: unknown): Omit<VcBranchesData, 'loaded' | 'loading' | 'error'> {
  const root = asRecord(rawData)
  const rawBranches = Array.isArray(root?.branches) ? root.branches : []
  const branches: VcBranchItem[] = []
  for (const item of rawBranches) {
    const rec = asRecord(item)
    if (!rec) continue
    const name = asString(rec.name)
    if (!name) continue
    branches.push({
      name,
      oid: asString(rec.oid),
      current: rec.current === true,
      upstream: asString(rec.upstream),
      ahead: asNumber(rec.ahead),
      behind: asNumber(rec.behind),
      gone: rec.gone === true,
      commitDateMs: typeof rec.commitDateMs === 'number' ? rec.commitDateMs : undefined,
      subject: asString(rec.subject),
    })
  }

  const rawTags = Array.isArray(root?.tags) ? root.tags : []
  const tags: VcTagItem[] = []
  for (const item of rawTags) {
    if (typeof item === 'string') {
      tags.push({ name: item, oid: '' })
      continue
    }
    const rec = asRecord(item)
    if (!rec) continue
    const name = asString(rec.name)
    if (!name) continue
    tags.push({
      name,
      oid: asString(rec.oid),
      subject: asString(rec.subject) || undefined,
    })
  }

  const merged = Array.isArray(root?.merged)
    ? root.merged.filter((item): item is string => typeof item === 'string')
    : []
  const notMerged = Array.isArray(root?.notMerged)
    ? root.notMerged.filter((item): item is string => typeof item === 'string')
    : []

  return {
    current:
      asString(asRecord(root?.current)?.name) ||
      asString(root?.current) ||
      branches.find((b) => b.current)?.name ||
      '',
    branches,
    tags,
    merged,
    notMerged,
  }
}

export function parseRemotesPayload(rawData: unknown): readonly VcRemoteInfo[] {
  const root = asRecord(rawData)
  const rawRemotes = Array.isArray(root?.remotes) ? root.remotes : []
  const remotes: VcRemoteInfo[] = []
  for (const item of rawRemotes) {
    const rec = asRecord(item)
    if (!rec) continue
    const name = asString(rec.name)
    if (!name) continue
    const branches = Array.isArray(rec.branches)
      ? rec.branches.filter((b): b is string => typeof b === 'string')
      : []
    remotes.push({
      name,
      fetchUrl: asString(rec.fetchUrl) || asString(rec.url),
      pushUrl: asString(rec.pushUrl) || asString(rec.fetchUrl) || asString(rec.url),
      branchCount: asNumber(rec.branchCount, branches.length),
      branches,
    })
  }
  return remotes
}

/** 将毫秒时间戳格式化为适合窄侧栏展示的简短时间标签。 */
export function formatCommitTime(ms: number | undefined, locale: LocaleCode): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
    return ''
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000))
  if (diffSec < 60) return vcText(locale, '刚刚', 'just now')
  if (diffSec < 3600) {
    const mins = Math.floor(diffSec / 60)
    return vcText(locale, `${mins} 分钟前`, `${mins}m ago`)
  }
  if (diffSec < 86400) {
    const hours = Math.floor(diffSec / 3600)
    return vcText(locale, `${hours} 小时前`, `${hours}h ago`)
  }
  const days = Math.floor(diffSec / 86400)
  if (days < 30) return vcText(locale, `${days} 天前`, `${days}d ago`)
  const date = new Date(ms)
  const yyyy = date.getFullYear()
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}
