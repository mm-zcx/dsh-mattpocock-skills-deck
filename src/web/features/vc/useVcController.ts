/**
 * 原生 Git 版本管理主控制器 Hook。
 * 统一托管：
 * - 首屏快照加载与基于 switchEpoch + activeCwd 双重校验的切仓防串台；
 * - 全部写操作严格先预检签票再执行（check -> write）；
 * - 长任务 400ms（消费中央常量 VC_TASK_POLL_INTERVAL_MS）轻轮询与隐藏态自动暂停/恢复。
 */

import { useCallback, useEffect, useRef, useState } from 'react'

import type { ApiResult, VcRoutePath } from '../../../shared/api-contract/index.js'
import { VC_TASK_POLL_INTERVAL_MS } from '../../../shared/time-config/src/values.js'
import {
  cloneOptionsOf,
  clonePathProblem,
  cloneUrlProblem,
} from '../../../shared/version-control/src/clone-options.js'
import { isStaleOrAbortedResult } from '../../api/client.js'
import { isPaneVisible } from '../../state/visibility.js'
import {
  asBoolean,
  asRecord,
  asString,
  createEmptyBranchesData,
  createEmptyCommitForm,
  createEmptyFirstScreen,
  createEmptyToolsState,
  extractPayloadError,
  formatVcErrorRecord,
  isTaskTerminal,
  makeVcRequestId,
  normalizeCommitEntry,
  normalizeStashEntry,
  okDataRecord,
  parseBranchesPayload,
  parseFirstScreenPayload,
  parseRemotesPayload,
  parseTaskRecord,
  vcText,
} from './vc-helpers.js'
import type {
  VcActions,
  VcBranchesData,
  VcCloneFormState,
  VcCommitEntry,
  VcCommitFormInfo,
  VcConflictFileItem,
  VcConfigEntry,
  VcControllerResult,
  VcDiffLine,
  VcDiffState,
  VcFeatureProps,
  VcFileEntry,
  VcFirstScreenState,
  VcPrecheckPreview,
  VcRebaseItem,
  VcRemoteInfo,
  VcSubmoduleItem,
  VcSubViewId,
  VcTaskRecord,
  VcToolsState,
} from './vc-types.js'

const INITIAL_CLONE_FORM: VcCloneFormState = {
  url: '',
  dir: '',
  branch: '',
  depth: '',
  offline: false,
  busy: false,
  checkMessage: null,
  error: null,
}

function checkBrowserPaneVisible(): boolean {
  const win = typeof window !== 'undefined' ? window : undefined
  const doc = typeof document !== 'undefined' ? document : undefined
  if (!win || !doc) return true
  return isPaneVisible(win, doc)
}

export function useVcController(props: VcFeatureProps): VcControllerResult {
  const { api, store, activeCwd, locale, flashToast } = props

  const [activeView, setActiveView] = useState<VcSubViewId>('changes')
  const [loadingFirstScreen, setLoadingFirstScreen] = useState<boolean>(true)
  const [firstScreen, setFirstScreen] = useState<VcFirstScreenState>(() => createEmptyFirstScreen('loading'))
  const [actionBusy, setActionBusy] = useState<boolean>(false)
  const [bannerNotice, setBannerNotice] = useState<string | null>(null)
  const [bannerError, setBannerError] = useState<string | null>(null)

  const [diff, setDiff] = useState<VcDiffState | null>(null)
  const [commitForm, setCommitForm] = useState<VcCommitFormInfo>(() => createEmptyCommitForm())

  const [historyCommits, setHistoryCommits] = useState<readonly VcCommitEntry[]>([])
  const [historyHasMore, setHistoryHasMore] = useState<boolean>(false)
  const [historyLoading, setHistoryLoading] = useState<boolean>(false)
  const [historySearchQuery, setHistorySearchQuery] = useState<string>('')
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [selectedCommitNote, setSelectedCommitNote] = useState<{ readonly rev: string; readonly text: string } | null>(
    null,
  )

  const [branchesData, setBranchesData] = useState<VcBranchesData>(() => createEmptyBranchesData())
  const [remotesLoading, setRemotesLoading] = useState<boolean>(false)
  const [remotesError, setRemotesError] = useState<string | null>(null)
  const [remotes, setRemotes] = useState<readonly VcRemoteInfo[]>([])

  const [worktreeActionBusy, setWorktreeActionBusy] = useState<boolean>(false)
  const [stashPreview, setStashPreview] = useState<{ readonly selector: string; readonly text: string } | null>(null)
  const [tools, setTools] = useState<VcToolsState>(() => createEmptyToolsState())

  const [pendingConfirm, setPendingConfirm] = useState<VcPrecheckPreview | null>(null)
  const [cloneForm, setCloneForm] = useState<VcCloneFormState>(INITIAL_CLONE_FORM)
  const [activeTask, setActiveTask] = useState<VcTaskRecord | null>(null)
  const [pollingPaused, setPollingPaused] = useState<boolean>(() => !checkBrowserPaneVisible())
  const [pollCount, setPollCount] = useState<number>(0)

  const epochRef = useRef<number>(0)
  const activeCwdRef = useRef<string>(activeCwd)
  const unmountedRef = useRef<boolean>(false)
  const pollInFlightRef = useRef<boolean>(false)
  const activeTaskRef = useRef<VcTaskRecord | null>(null)
  const activeViewRef = useRef<VcSubViewId>(activeView)
  const historySearchRef = useRef<string>(historySearchQuery)

  activeTaskRef.current = activeTask
  activeViewRef.current = activeView
  historySearchRef.current = historySearchQuery

  const isGuardStale = useCallback(
    <T,>(
      result: ApiResult<T> | null,
      capturedLocalEpoch: number,
      capturedStoreEpoch: number,
      capturedCwd: string,
    ): boolean => {
      if (unmountedRef.current) return true
      if (capturedLocalEpoch !== epochRef.current) return true
      if (capturedCwd !== activeCwdRef.current) return true
      if (capturedStoreEpoch !== store.getState().view.switchEpoch) return true
      if (result && isStaleOrAbortedResult(result)) return true
      return false
    },
    [store],
  )

  const clearNotices = useCallback(() => {
    setBannerNotice(null)
    setBannerError(null)
  }, [])

  const notifyOk = useCallback(
    (msg: string) => {
      setBannerError(null)
      setBannerNotice(msg)
      flashToast(msg)
    },
    [flashToast],
  )

  const notifyErr = useCallback((msg: string) => {
    setBannerNotice(null)
    setBannerError(msg)
  }, [])

  /** 调用 Sidecar 路由并统一绑定当前工作区 epoch 与域标识。 */
  const callVc = useCallback(
    async <T = Record<string, unknown>>(
      path: VcRoutePath,
      body: Record<string, unknown>,
      opts?: {
        readonly domain?: string
        readonly abortPreviousInDomain?: boolean
        readonly backgroundPoll?: boolean
      },
    ): Promise<{
      readonly res: ApiResult<T>
      readonly stale: boolean
      readonly localEpoch: number
      readonly storeEpoch: number
      readonly cwd: string
    }> => {
      const localEpoch = epochRef.current
      const storeEpoch = store.getState().view.switchEpoch
      const cwd = activeCwdRef.current
      const res = (await api.call(path as never, body as never, {
        epoch: storeEpoch,
        workspaceScoped: true,
        domain: opts?.domain,
        abortPreviousInDomain: opts?.abortPreviousInDomain,
        backgroundPoll: opts?.backgroundPoll,
      })) as ApiResult<T>
      const stale = isGuardStale(res, localEpoch, storeEpoch, cwd)
      return { res, stale, localEpoch, storeEpoch, cwd }
    },
    [api, isGuardStale, store],
  )

  const refreshFirstScreen = useCallback(async () => {
    const cwd = activeCwdRef.current
    if (!cwd) {
      setLoadingFirstScreen(false)
      setFirstScreen(createEmptyFirstScreen('error', vcText(locale, '未选择工作区路径', 'No active workspace selected')))
      return
    }
    setLoadingFirstScreen(true)
    const { res, stale } = await callVc<Record<string, unknown>>(
      '/api/v1/vc.firstScreen',
      { cwd },
      { domain: 'vc-first-screen', abortPreviousInDomain: true },
    )
    if (stale) return
    setLoadingFirstScreen(false)

    if (!res.ok) {
      const errMsg = res.error?.message || vcText(locale, '读取仓库首屏失败', 'Failed to load repository')
      setFirstScreen(createEmptyFirstScreen('error', errMsg))
      return
    }

    const parsed = parseFirstScreenPayload(okDataRecord(res))
    setFirstScreen(parsed)

    if (parsed.repoKind === 'ready') {
      if (!historySearchRef.current.trim()) {
        setHistoryCommits(parsed.commits)
        setHistoryHasMore(parsed.hasMoreHistory)
        setHistoryError(null)
      }
    } else {
      setHistoryCommits([])
      setHistoryHasMore(false)
    }
  }, [callVc, locale])

  const loadCommitForm = useCallback(async () => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    setCommitForm((prev) => ({ ...prev, loading: true, error: null }))
    const { res, stale } = await callVc<Record<string, unknown>>(
      '/api/v1/vc.commit.form',
      { cwd },
      { domain: 'vc-read', abortPreviousInDomain: true },
    )
    if (stale) return
    const err = extractPayloadError(res, vcText(locale, '读取提交表单信息失败', 'Failed to load commit form'))
    if (err) {
      setCommitForm((prev) => ({ ...prev, loading: false, error: err }))
      return
    }
    const data = okDataRecord(res)
    const identity = asRecord(data?.identity)
    const signing = asRecord(data?.signing)
    const amend = asRecord(data?.amend)
    setCommitForm({
      loaded: true,
      loading: false,
      error: null,
      authorName: asString(identity?.name),
      authorEmail: asString(identity?.email),
      signingEnabled: asBoolean(signing?.enabled),
      template: asString(data?.template),
      amendAvailable: asBoolean(amend?.available),
      amendOid: asString(amend?.oid),
      amendShort: asString(amend?.short),
      amendSubject: asString(amend?.subject),
      amendMessage: asString(amend?.message),
    })
  }, [callVc, locale])

  const loadBranchesAndRemotes = useCallback(async () => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    setBranchesData((prev) => ({ ...prev, loading: true, error: null }))
    setRemotesLoading(true)
    setRemotesError(null)

    const [branchesOutcome, remotesOutcome] = await Promise.all([
      callVc<Record<string, unknown>>('/api/v1/vc.branches.read', { cwd }, { domain: 'vc-branches' }),
      callVc<Record<string, unknown>>('/api/v1/vc.remote.list', { cwd }, { domain: 'vc-remotes' }),
    ])

    if (!branchesOutcome.stale) {
      const bErr = extractPayloadError(
        branchesOutcome.res,
        vcText(locale, '读取分支与标签失败', 'Failed to read branches'),
      )
      if (bErr) {
        setBranchesData((prev) => ({ ...prev, loading: false, error: bErr }))
      } else {
        const parsed = parseBranchesPayload(okDataRecord(branchesOutcome.res))
        setBranchesData({
          loaded: true,
          loading: false,
          error: null,
          ...parsed,
        })
      }
    }

    if (!remotesOutcome.stale) {
      const rErr = extractPayloadError(
        remotesOutcome.res,
        vcText(locale, '读取远端仓库列表失败', 'Failed to read remotes'),
      )
      setRemotesLoading(false)
      if (rErr) {
        setRemotesError(rErr)
      } else {
        setRemotes(parseRemotesPayload(okDataRecord(remotesOutcome.res)))
      }
    }
  }, [callVc, locale])

  const refreshAfterMutation = useCallback(async () => {
    await refreshFirstScreen()
    if (activeViewRef.current === 'branches') {
      await loadBranchesAndRemotes()
    }
  }, [loadBranchesAndRemotes, refreshFirstScreen])

  // 切仓或首次挂载：重置状态并拉取首屏
  useEffect(() => {
    unmountedRef.current = false
    epochRef.current += 1
    activeCwdRef.current = activeCwd
    pollInFlightRef.current = false

    api.abortDomain('vc-first-screen')
    api.abortDomain('vc-task-poll')
    api.abortDomain('vc-read')

    setLoadingFirstScreen(true)
    setFirstScreen(createEmptyFirstScreen('loading'))
    setBannerNotice(null)
    setBannerError(null)
    setDiff(null)
    setCommitForm(createEmptyCommitForm())
    setHistoryCommits([])
    setHistoryHasMore(false)
    setHistorySearchQuery('')
    setHistoryError(null)
    setSelectedCommitNote(null)
    setBranchesData(createEmptyBranchesData())
    setRemotes([])
    setRemotesError(null)
    setStashPreview(null)
    setTools(createEmptyToolsState())
    setPendingConfirm(null)
    setActiveTask(null)
    setPollCount(0)
    setCloneForm(INITIAL_CLONE_FORM)

    void refreshFirstScreen()

    return () => {
      unmountedRef.current = true
      api.abortDomain('vc-first-screen')
      api.abortDomain('vc-task-poll')
      api.abortDomain('vc-read')
    }
  }, [activeCwd, api, refreshFirstScreen])

  // 按需读取 commitForm 或 branches 视图数据
  useEffect(() => {
    if (firstScreen.repoKind !== 'ready') return
    if (activeView === 'changes' && !commitForm.loaded && !commitForm.loading) {
      void loadCommitForm()
    } else if (activeView === 'branches' && !branchesData.loaded && !branchesData.loading) {
      void loadBranchesAndRemotes()
    }
  }, [
    activeView,
    branchesData.loaded,
    branchesData.loading,
    commitForm.loaded,
    commitForm.loading,
    firstScreen.repoKind,
    loadBranchesAndRemotes,
    loadCommitForm,
  ])

  const queryActiveTaskOnce = useCallback(async () => {
    const currentTask = activeTaskRef.current
    if (!currentTask || isTaskTerminal(currentTask.status)) return
    if (pollInFlightRef.current) return

    pollInFlightRef.current = true
    try {
      const { res, stale } = await callVc<Record<string, unknown>>(
        '/api/v1/vc.task.query',
        { cwd: activeCwdRef.current, taskId: currentTask.taskId },
        { domain: 'vc-task-poll', backgroundPoll: true },
      )
      if (stale) return
      setPollCount((c) => c + 1)
      if (!res.ok) return
      const data = okDataRecord(res)
      if (!data) return
      const tasksArr = Array.isArray(data.tasks) ? data.tasks : []
      const rawMatched =
        tasksArr.find((item) => {
          const rec = asRecord(item)
          return rec && (asString(rec.taskId) === currentTask.taskId || asString(rec.id) === currentTask.taskId)
        }) ??
        data.task ??
        tasksArr[0]

      const nextTask = parseTaskRecord(rawMatched, currentTask.op)
      if (!nextTask) return
      setActiveTask(nextTask)

      if (isTaskTerminal(nextTask.status)) {
        const lowerStatus = nextTask.status.toLowerCase()
        if (lowerStatus === 'succeeded' || lowerStatus === 'done' || lowerStatus === 'completed') {
          notifyOk(vcText(locale, `任务 ${nextTask.op} 已完成`, `Task ${nextTask.op} completed`))
        } else if (lowerStatus === 'cancelled') {
          notifyOk(vcText(locale, `任务 ${nextTask.op} 已取消`, `Task ${nextTask.op} cancelled`))
        } else {
          notifyErr(nextTask.error || nextTask.message || vcText(locale, '长任务失败', 'Background task failed'))
        }
        await refreshAfterMutation()
      }
    } finally {
      pollInFlightRef.current = false
    }
  }, [callVc, locale, notifyErr, notifyOk, refreshAfterMutation])

  // 长任务 400ms（VC_TASK_POLL_INTERVAL_MS）轮询通道 + 隐藏态暂停/可见恢复补查
  useEffect(() => {
    const task = activeTask
    if (!task || isTaskTerminal(task.status)) {
      return undefined
    }

    const syncVisibilityAndCatchUp = (catchUpIfVisible: boolean) => {
      const visible = checkBrowserPaneVisible()
      setPollingPaused(!visible)
      if (visible && catchUpIfVisible) {
        void queryActiveTaskOnce()
      }
    }

    syncVisibilityAndCatchUp(false)

    const timerId = globalThis.setInterval(() => {
      if (!checkBrowserPaneVisible()) {
        setPollingPaused(true)
        return
      }
      setPollingPaused(false)
      void queryActiveTaskOnce()
    }, VC_TASK_POLL_INTERVAL_MS)

    const handleVisibilityChange = () => syncVisibilityAndCatchUp(true)
    const doc = typeof document !== 'undefined' ? document : undefined
    const win = typeof window !== 'undefined' ? window : undefined

    doc?.addEventListener?.('visibilitychange', handleVisibilityChange)
    win?.addEventListener?.('resize', handleVisibilityChange)

    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver === 'function' && doc?.documentElement) {
      ro = new ResizeObserver(() => syncVisibilityAndCatchUp(true))
      ro.observe(doc.documentElement)
    }

    return () => {
      globalThis.clearInterval(timerId)
      doc?.removeEventListener?.('visibilitychange', handleVisibilityChange)
      win?.removeEventListener?.('resize', handleVisibilityChange)
      ro?.disconnect()
    }
  }, [activeTask?.taskId, activeTask?.status, queryActiveTaskOnce])

  // === 改动预览与暂存/取消暂存（严格走预检签票再写） ===

  const selectDiffFile = useCallback(
    async (file: VcFileEntry, section: 'staged' | 'unstaged' | 'untracked') => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      setDiff({
        path: file.path,
        section,
        loading: true,
        error: null,
        lines: [],
        truncated: false,
      })
      const payload: Record<string, unknown> = { cwd, path: file.path }
      if (section === 'staged') payload.staged = true
      else if (section === 'untracked') payload.untracked = true
      else payload.unstaged = true

      const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.diff', payload, {
        domain: 'vc-diff',
        abortPreviousInDomain: true,
      })
      if (stale) return
      const err = extractPayloadError(res, vcText(locale, '读取文件差异失败', 'Failed to read diff'))
      if (err) {
        setDiff({ path: file.path, section, loading: false, error: err, lines: [], truncated: false })
        return
      }
      const data = okDataRecord(res)
      const rawLines = Array.isArray(data?.lines) ? data.lines : []
      const lines: VcDiffLine[] = []
      for (const item of rawLines) {
        const rec = asRecord(item)
        if (!rec) continue
        lines.push({
          kind: asString(rec.kind, 'context'),
          text: asString(rec.text),
        })
      }
      setDiff({
        path: asString(data?.path) || file.path,
        section,
        loading: false,
        error: null,
        lines,
        truncated: asBoolean(data?.truncated),
        reason: asString(data?.reason) || undefined,
      })
    },
    [callVc, locale],
  )

  const runTicketedChangeOp = useCallback(
    async (op: 'stage-file' | 'stage-all' | 'unstage', path?: string) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      setActionBusy(true)
      clearNotices()
      try {
        const checkBody: Record<string, unknown> = { cwd, op }
        if (path) checkBody.path = path
        const checkOut = await callVc<Record<string, unknown>>('/api/v1/vc.changes.check', checkBody)
        if (checkOut.stale) return
        const checkErr = extractPayloadError(
          checkOut.res,
          vcText(locale, '暂存区预检失败', 'Staging precheck failed'),
        )
        if (checkErr) {
          notifyErr(checkErr)
          return
        }
        const checkData = okDataRecord(checkOut.res)
        const ticketId = asString(asRecord(checkData?.ticket)?.id)
        if (!ticketId) {
          notifyErr(vcText(locale, '预检未返回签票', 'Missing precheck ticket'))
          return
        }

        const writeOut = await callVc<Record<string, unknown>>('/api/v1/vc.changes.write', {
          cwd,
          op,
          ticketId,
          requestId: makeVcRequestId('changes'),
        })
        if (writeOut.stale) return
        const writeErr = extractPayloadError(
          writeOut.res,
          vcText(locale, '执行暂存变更失败', 'Staging operation failed'),
        )
        if (writeErr) {
          notifyErr(writeErr)
          return
        }
        await refreshFirstScreen()
      } finally {
        if (!unmountedRef.current) setActionBusy(false)
      }
    },
    [callVc, clearNotices, locale, notifyErr, refreshFirstScreen],
  )

  const stageFile = useCallback((path: string) => runTicketedChangeOp('stage-file', path), [runTicketedChangeOp])
  const stageAll = useCallback(() => runTicketedChangeOp('stage-all'), [runTicketedChangeOp])
  const unstageFile = useCallback((path: string) => runTicketedChangeOp('unstage', path), [runTicketedChangeOp])

  const unstageAll = useCallback(async () => {
    const cwd = activeCwdRef.current
    const paths = firstScreen.staged.map((item) => item.path)
    if (!cwd || paths.length === 0) return
    setActionBusy(true)
    clearNotices()
    try {
      const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.unstage', { cwd, paths })
      if (stale) return
      const err = extractPayloadError(res, vcText(locale, '批量取消暂存失败', 'Failed to unstage all'))
      if (err) {
        notifyErr(err)
        return
      }
      await refreshFirstScreen()
    } finally {
      if (!unmountedRef.current) setActionBusy(false)
    }
  }, [callVc, clearNotices, firstScreen.staged, locale, notifyErr, refreshFirstScreen])

  const submitCommit = useCallback(
    async (opts: {
      readonly message: string
      readonly amend: boolean
      readonly all: boolean
      readonly signoff: boolean
      readonly skipHooks: boolean
    }): Promise<boolean> => {
      const cwd = activeCwdRef.current
      if (!cwd) return false
      const message = opts.message.trim()
      if (!message) {
        notifyErr(vcText(locale, '请填写提交说明', 'Please enter a commit message'))
        return false
      }
      setActionBusy(true)
      clearNotices()
      try {
        const plan = {
          mode: opts.amend ? 'amend' : 'staged',
          all: opts.all,
          signoff: opts.signoff,
          skipHooks: opts.skipHooks,
          sign: false,
          target: '',
        }
        const checkOut = await callVc<Record<string, unknown>>('/api/v1/vc.write.check', {
          cwd,
          op: 'commit',
          message,
          plan,
        })
        if (checkOut.stale) return false
        const checkErr = extractPayloadError(checkOut.res, vcText(locale, '提交预检未通过', 'Commit precheck failed'))
        if (checkErr) {
          notifyErr(checkErr)
          return false
        }
        const checkData = okDataRecord(checkOut.res)
        const ticketId = asString(asRecord(checkData?.ticket)?.id)
        if (!ticketId) {
          notifyErr(vcText(locale, '提交预检未签发写票据', 'Commit precheck did not issue a ticket'))
          return false
        }

        const commitOut = await callVc<Record<string, unknown>>('/api/v1/vc.commit', {
          cwd,
          ticketId,
          requestId: makeVcRequestId('commit'),
          message,
          plan: asRecord(checkData?.plan) ?? plan,
        })
        if (commitOut.stale) return false
        const commitErr = extractPayloadError(commitOut.res, vcText(locale, '创建提交失败', 'Commit failed'))
        if (commitErr) {
          notifyErr(commitErr)
          return false
        }
        setDiff(null)
        notifyOk(vcText(locale, '提交已创建', 'Commit created'))
        await refreshAfterMutation()
        void loadCommitForm()
        return true
      } finally {
        if (!unmountedRef.current) setActionBusy(false)
      }
    },
    [callVc, clearNotices, loadCommitForm, locale, notifyErr, notifyOk, refreshAfterMutation],
  )

  // === 历史、备注与撤销 ===

  const loadMoreHistory = useCallback(async () => {
    const cwd = activeCwdRef.current
    if (!cwd || historyLoading) return
    setHistoryLoading(true)
    setHistoryError(null)
    const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.log', {
      cwd,
      count: 25,
      skip: historyCommits.length,
    })
    if (stale) return
    setHistoryLoading(false)
    const err = extractPayloadError(res, vcText(locale, '加载更多提交失败', 'Failed to load more commits'))
    if (err) {
      setHistoryError(err)
      return
    }
    const data = okDataRecord(res)
    const rawCommits = Array.isArray(data?.commits) ? data.commits : []
    const parsed = rawCommits
      .map((item) => normalizeCommitEntry(item))
      .filter((item): item is VcCommitEntry => item !== null)
    setHistoryCommits((prev) => {
      const seen = new Set(prev.map((c) => c.oid))
      const merged = [...prev]
      for (const item of parsed) {
        if (!seen.has(item.oid)) {
          seen.add(item.oid)
          merged.push(item)
        }
      }
      return merged
    })
    setHistoryHasMore(asBoolean(data?.hasMore))
  }, [callVc, historyCommits.length, historyLoading, locale])

  const searchHistory = useCallback(
    async (query: string) => {
      setHistorySearchQuery(query)
      const trimmed = query.trim()
      if (!trimmed) {
        setHistoryCommits(firstScreen.commits)
        setHistoryHasMore(firstScreen.hasMoreHistory)
        setHistoryError(null)
        return
      }
      const cwd = activeCwdRef.current
      if (!cwd) return
      setHistoryLoading(true)
      setHistoryError(null)
      const { res, stale } = await callVc<Record<string, unknown>>(
        '/api/v1/vc.history.query',
        { cwd, kind: 'grep', params: { pattern: trimmed, count: 40 } },
        { domain: 'vc-history-query', abortPreviousInDomain: true },
      )
      if (stale) return
      setHistoryLoading(false)
      const err = extractPayloadError(res, vcText(locale, '筛选提交历史失败', 'Failed to search commit history'))
      if (err) {
        setHistoryError(err)
        return
      }
      const data = okDataRecord(res)
      const rawCommits = Array.isArray(data?.commits) ? data.commits : []
      const parsed = rawCommits
        .map((item) => normalizeCommitEntry(item))
        .filter((item): item is VcCommitEntry => item !== null)
      setHistoryCommits(parsed)
      setHistoryHasMore(false)
    },
    [callVc, firstScreen.commits, firstScreen.hasMoreHistory, locale],
  )

  const loadCommitNote = useCallback(
    async (rev: string) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.history.query', {
        cwd,
        kind: 'notes',
        params: { rev },
      })
      if (stale) return
      const data = okDataRecord(res)
      setSelectedCommitNote({
        rev,
        text: asString(data?.note),
      })
    },
    [callVc],
  )

  const saveCommitNote = useCallback(
    async (rev: string, text: string): Promise<boolean> => {
      const cwd = activeCwdRef.current
      if (!cwd) return false
      setActionBusy(true)
      clearNotices()
      try {
        const checkOut = await callVc<Record<string, unknown>>('/api/v1/vc.note.check', { cwd, rev, text })
        if (checkOut.stale) return false
        const checkErr = extractPayloadError(checkOut.res, vcText(locale, '备注预检失败', 'Note precheck failed'))
        if (checkErr) {
          notifyErr(checkErr)
          return false
        }
        const ticketId = asString(asRecord(okDataRecord(checkOut.res)?.ticket)?.id)
        if (!ticketId) {
          notifyErr(vcText(locale, '未获得备注写入签票', 'Missing note ticket'))
          return false
        }
        const writeOut = await callVc<Record<string, unknown>>('/api/v1/vc.note.write', {
          cwd,
          ticketId,
          requestId: makeVcRequestId('note'),
        })
        if (writeOut.stale) return false
        const writeErr = extractPayloadError(writeOut.res, vcText(locale, '写入提交备注失败', 'Failed to save note'))
        if (writeErr) {
          notifyErr(writeErr)
          return false
        }
        setSelectedCommitNote({ rev, text })
        notifyOk(vcText(locale, '提交备注已更新', 'Commit note saved'))
        return true
      } finally {
        if (!unmountedRef.current) setActionBusy(false)
      }
    },
    [callVc, clearNotices, locale, notifyErr, notifyOk],
  )

  const precheckUndo = useCallback(
    async (opts: {
      readonly op: 'reset-soft' | 'reset-mixed' | 'reset-hard' | 'revert' | 'cherry-pick'
      readonly target: string
      readonly message?: string
    }) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      setActionBusy(true)
      clearNotices()
      try {
        const body: Record<string, unknown> = { cwd, op: opts.op, target: opts.target }
        if (opts.message) body.message = opts.message
        const checkOut = await callVc<Record<string, unknown>>('/api/v1/vc.undo.check', body)
        if (checkOut.stale) return
        const checkErr = extractPayloadError(checkOut.res, vcText(locale, '撤销预检未通过', 'Undo precheck failed'))
        if (checkErr) {
          notifyErr(checkErr)
          return
        }
        const data = okDataRecord(checkOut.res)
        const ticketId = asString(asRecord(data?.ticket)?.id)
        if (!ticketId) {
          notifyErr(vcText(locale, '撤销预检未返回签票', 'Undo precheck missing ticket'))
          return
        }
        const steps = Array.isArray(data?.steps) ? data.steps.filter((s): s is string => typeof s === 'string') : []
        setPendingConfirm({
          scope: 'undo',
          op: opts.op,
          ticketId,
          title: `${opts.op} (${opts.target.slice(0, 7)})`,
          summary: steps.join(' / ') || `${opts.op} -> ${opts.target}`,
          danger: asString(data?.danger) || undefined,
          recovery: asString(data?.recovery) || undefined,
          confirmRequired: true,
          payload: {
            cwd,
            ticketId,
            target: opts.target,
            ...(opts.message ? { message: opts.message } : {}),
          },
        })
      } finally {
        if (!unmountedRef.current) setActionBusy(false)
      }
    },
    [callVc, clearNotices, locale, notifyErr],
  )

  // === 分支、标签与远端同步 ===

  const precheckBranchOp = useCallback(
    async (opts: {
      readonly op: 'create' | 'switch' | 'delete' | 'tag-create' | 'tag-delete'
      readonly name: string
      readonly from?: string
      readonly force?: boolean
    }) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      const name = opts.name.trim()
      if (!name) {
        notifyErr(vcText(locale, '请输入分支或标签名称', 'Please enter a branch or tag name'))
        return
      }
      setActionBusy(true)
      clearNotices()
      try {
        const body: Record<string, unknown> = { cwd, op: opts.op, name }
        if (opts.from?.trim()) body.from = opts.from.trim()
        if (opts.force) body.force = true

        const checkOut = await callVc<Record<string, unknown>>('/api/v1/vc.branch.check', body)
        if (checkOut.stale) return
        const checkErr = extractPayloadError(checkOut.res, vcText(locale, '分支预检未通过', 'Branch precheck failed'))
        if (checkErr) {
          notifyErr(checkErr)
          return
        }
        const data = okDataRecord(checkOut.res)
        const ticketId = asString(asRecord(data?.ticket)?.id)
        if (!ticketId) {
          notifyErr(vcText(locale, '分支预检未返回签票', 'Missing branch ticket'))
          return
        }

        const confirmRequired = asBoolean(data?.confirmRequired)
        const writePayload: Record<string, unknown> = {
          cwd,
          op: opts.op,
          ticketId,
          confirmed: true,
        }

        if (confirmRequired) {
          setPendingConfirm({
            scope: 'branch',
            op: opts.op,
            ticketId,
            title: `${opts.op}: ${name}`,
            summary: formatVcErrorRecord(data?.confirm, `${opts.op} ${name}`),
            confirmRequired: true,
            payload: writePayload,
          })
          return
        }

        const writeOut = await callVc<Record<string, unknown>>('/api/v1/vc.branch.write', {
          ...writePayload,
          requestId: makeVcRequestId('branch'),
        })
        if (writeOut.stale) return
        const writeErr = extractPayloadError(writeOut.res, vcText(locale, '执行分支操作失败', 'Branch operation failed'))
        if (writeErr) {
          notifyErr(writeErr)
          return
        }
        notifyOk(vcText(locale, `已完成 ${opts.op}: ${name}`, `Completed ${opts.op}: ${name}`))
        await refreshAfterMutation()
      } finally {
        if (!unmountedRef.current) setActionBusy(false)
      }
    },
    [callVc, clearNotices, locale, notifyErr, notifyOk, refreshAfterMutation],
  )

  const precheckRemoteOp = useCallback(
    async (opts: { readonly action: 'add' | 'remove'; readonly name: string; readonly url?: string }) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      const name = opts.name.trim()
      if (!name) {
        notifyErr(vcText(locale, '请输入远端名称', 'Please enter a remote name'))
        return
      }
      setActionBusy(true)
      clearNotices()
      try {
        const checkBody: Record<string, unknown> = { cwd, action: opts.action, name }
        if (opts.url?.trim()) checkBody.url = opts.url.trim()
        const checkOut = await callVc<Record<string, unknown>>('/api/v1/vc.remote.check', checkBody)
        if (checkOut.stale) return
        const checkErr = extractPayloadError(checkOut.res, vcText(locale, '远端预检失败', 'Remote precheck failed'))
        if (checkErr) {
          notifyErr(checkErr)
          return
        }
        const data = okDataRecord(checkOut.res)
        const ticketId = asString(asRecord(data?.ticket)?.id)
        if (!ticketId) {
          notifyErr(vcText(locale, '远端预检未返回签票', 'Missing remote ticket'))
          return
        }
        const route = opts.action === 'add' ? '/api/v1/vc.remote.add' : '/api/v1/vc.remote.remove'
        const writeOut = await callVc<Record<string, unknown>>(route, {
          cwd,
          ticketId,
          requestId: makeVcRequestId('remote'),
          confirmed: true,
          name,
          ...(opts.url?.trim() ? { url: opts.url.trim() } : {}),
        })
        if (writeOut.stale) return
        const writeErr = extractPayloadError(writeOut.res, vcText(locale, '远端更新失败', 'Remote operation failed'))
        if (writeErr) {
          notifyErr(writeErr)
          return
        }
        notifyOk(vcText(locale, `远端 ${name} 已更新`, `Remote ${name} updated`))
        await loadBranchesAndRemotes()
      } finally {
        if (!unmountedRef.current) setActionBusy(false)
      }
    },
    [callVc, clearNotices, loadBranchesAndRemotes, locale, notifyErr, notifyOk],
  )

  const precheckSyncOp = useCallback(
    async (opts: {
      readonly action:
        | 'fetch'
        | 'pull-ff-only'
        | 'pull-merge'
        | 'pull-rebase'
        | 'push'
        | 'push-upstream'
        | 'force-push'
      readonly remote?: string
      readonly branch?: string
    }) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      setActionBusy(true)
      clearNotices()
      try {
        const body: Record<string, unknown> = { cwd, action: opts.action }
        if (opts.remote?.trim()) body.remote = opts.remote.trim()
        if (opts.branch?.trim()) body.branch = opts.branch.trim()

        const checkOut = await callVc<Record<string, unknown>>('/api/v1/vc.sync.check', body)
        if (checkOut.stale) return
        const checkErr = extractPayloadError(checkOut.res, vcText(locale, '同步预检未通过', 'Sync precheck failed'))
        if (checkErr) {
          notifyErr(checkErr)
          return
        }
        const data = okDataRecord(checkOut.res)
        const ticketId = asString(asRecord(data?.ticket)?.id)
        if (!ticketId) {
          notifyErr(vcText(locale, '同步预检未签发写票据', 'Sync precheck did not issue a ticket'))
          return
        }

        const confirmRequired = asBoolean(data?.confirmRequired) || opts.action === 'force-push'
        const writePayload: Record<string, unknown> = {
          cwd,
          action: opts.action,
          ticketId,
          confirmed: true,
        }

        if (confirmRequired) {
          setPendingConfirm({
            scope: 'sync',
            op: opts.action,
            ticketId,
            title: vcText(locale, `确认同步操作：${opts.action}`, `Confirm sync: ${opts.action}`),
            summary: formatVcErrorRecord(data?.confirm, asString(data?.command) || opts.action),
            command: asString(data?.command) || undefined,
            confirmRequired: true,
            payload: writePayload,
          })
          return
        }

        const writeOut = await callVc<Record<string, unknown>>('/api/v1/vc.sync.write', {
          ...writePayload,
          requestId: makeVcRequestId('sync'),
        })
        if (writeOut.stale) return
        const writeErr = extractPayloadError(writeOut.res, vcText(locale, '发起同步失败', 'Sync operation failed'))
        if (writeErr) {
          notifyErr(writeErr)
          return
        }
        const wData = okDataRecord(writeOut.res)
        const task = parseTaskRecord(wData?.task ?? wData, opts.action)
        if (task) {
          setActiveTask(task)
          if (isTaskTerminal(task.status)) {
            await refreshAfterMutation()
          }
        } else {
          notifyOk(vcText(locale, `已完成 ${opts.action}`, `Completed ${opts.action}`))
          await refreshAfterMutation()
        }
      } finally {
        if (!unmountedRef.current) setActionBusy(false)
      }
    },
    [callVc, clearNotices, locale, notifyErr, notifyOk, refreshAfterMutation],
  )

  // === 工作树与贮藏 ===

  const precheckWorktreeOp = useCallback(
    async (opts: {
      readonly op: 'add' | 'remove' | 'prune' | 'lock' | 'unlock'
      readonly path?: string
      readonly branch?: string
      readonly reason?: string
    }) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      setWorktreeActionBusy(true)
      clearNotices()
      try {
        const body: Record<string, unknown> = { cwd, op: opts.op }
        if (opts.path?.trim()) body.path = opts.path.trim()
        if (opts.branch?.trim()) body.branch = opts.branch.trim()
        if (opts.reason?.trim()) body.reason = opts.reason.trim()

        const checkOut = await callVc<Record<string, unknown>>('/api/v1/vc.worktree.check', body)
        if (checkOut.stale) return
        const checkErr = extractPayloadError(
          checkOut.res,
          vcText(locale, '工作树预检失败', 'Worktree precheck failed'),
        )
        if (checkErr) {
          notifyErr(checkErr)
          return
        }
        const data = okDataRecord(checkOut.res)
        const ticketId = asString(asRecord(data?.ticket)?.id)
        if (!ticketId) {
          notifyErr(vcText(locale, '工作树预检未返回签票', 'Missing worktree ticket'))
          return
        }
        const writePayload: Record<string, unknown> = {
          cwd,
          op: opts.op,
          ticketId,
          confirm: true,
        }
        if (opts.op === 'remove' || opts.op === 'prune') {
          setPendingConfirm({
            scope: 'worktree',
            op: opts.op,
            ticketId,
            title: `worktree ${opts.op}`,
            summary: opts.path ? `${opts.op}: ${opts.path}` : `worktree ${opts.op}`,
            confirmRequired: true,
            payload: writePayload,
          })
          return
        }
        const writeOut = await callVc<Record<string, unknown>>('/api/v1/vc.worktree.run', {
          ...writePayload,
          requestId: makeVcRequestId('wt'),
        })
        if (writeOut.stale) return
        const writeErr = extractPayloadError(writeOut.res, vcText(locale, '工作树操作失败', 'Worktree operation failed'))
        if (writeErr) {
          notifyErr(writeErr)
          return
        }
        notifyOk(vcText(locale, `工作树 ${opts.op} 已完成`, `Worktree ${opts.op} completed`))
        await refreshFirstScreen()
      } finally {
        if (!unmountedRef.current) setWorktreeActionBusy(false)
      }
    },
    [callVc, clearNotices, locale, notifyErr, notifyOk, refreshFirstScreen],
  )

  const refreshStashes = useCallback(async () => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.stash.write', {
      cwd,
      op: 'list',
      requestId: makeVcRequestId('stash-list'),
    })
    if (stale) return
    const err = extractPayloadError(res, vcText(locale, '读取贮藏列表失败', 'Failed to list stashes'))
    if (err) {
      notifyErr(err)
      return
    }
    const data = okDataRecord(res)
    const rawEntries = Array.isArray(data?.entries) ? data.entries : []
    const parsed = rawEntries
      .map((item, idx) => normalizeStashEntry(item, idx))
      .filter((item): item is NonNullable<typeof item> => item !== null)
    setFirstScreen((prev) => ({ ...prev, stashes: parsed }))
  }, [callVc, locale, notifyErr])

  const inspectStash = useCallback(
    async (selector: string) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.stash.write', {
        cwd,
        op: 'show',
        selector,
        requestId: makeVcRequestId('stash-show'),
      })
      if (stale) return
      const data = okDataRecord(res)
      const text =
        asString(data?.patch) ||
        asString(data?.text) ||
        asString(data?.summary) ||
        JSON.stringify(data?.files ?? data ?? {}, null, 2)
      setStashPreview({ selector, text })
    },
    [callVc],
  )

  const precheckStashOp = useCallback(
    async (opts: {
      readonly op: 'push' | 'push-untracked' | 'apply' | 'pop' | 'drop'
      readonly message?: string
      readonly selector?: string
    }) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      setActionBusy(true)
      clearNotices()
      try {
        const checkBody: Record<string, unknown> = { cwd, op: opts.op }
        if (opts.message?.trim()) checkBody.message = opts.message.trim()
        if (opts.selector?.trim()) checkBody.selector = opts.selector.trim()

        const checkOut = await callVc<Record<string, unknown>>('/api/v1/vc.stash.check', checkBody)
        if (checkOut.stale) return
        const checkErr = extractPayloadError(checkOut.res, vcText(locale, '贮藏预检失败', 'Stash precheck failed'))
        if (checkErr) {
          notifyErr(checkErr)
          return
        }
        const ticketId = asString(asRecord(okDataRecord(checkOut.res)?.ticket)?.id)
        if (!ticketId) {
          notifyErr(vcText(locale, '贮藏预检未返回签票', 'Missing stash ticket'))
          return
        }
        const writePayload: Record<string, unknown> = { cwd, ticketId }
        if (opts.op === 'drop') {
          setPendingConfirm({
            scope: 'stash',
            op: opts.op,
            ticketId,
            title: vcText(locale, `删除贮藏：${opts.selector ?? ''}`, `Drop stash ${opts.selector ?? ''}`),
            summary: vcText(locale, '删除后的贮藏记录将从引用堆栈中移除。', 'The dropped stash entry will be removed.'),
            confirmRequired: true,
            payload: writePayload,
          })
          return
        }

        const writeOut = await callVc<Record<string, unknown>>('/api/v1/vc.stash.write', {
          ...writePayload,
          requestId: makeVcRequestId('stash'),
        })
        if (writeOut.stale) return
        const writeErr = extractPayloadError(writeOut.res, vcText(locale, '贮藏操作失败', 'Stash operation failed'))
        if (writeErr) {
          notifyErr(writeErr)
          return
        }
        notifyOk(vcText(locale, `贮藏 ${opts.op} 已完成`, `Stash ${opts.op} completed`))
        await refreshFirstScreen()
      } finally {
        if (!unmountedRef.current) setActionBusy(false)
      }
    },
    [callVc, clearNotices, locale, notifyErr, notifyOk, refreshFirstScreen],
  )

  // === 进阶工具（冲突 / 变基 / 子模块 / 配置 / 诊断 / 维护） ===

  const loadConflicts = useCallback(async () => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    setTools((prev) => ({ ...prev, conflictsLoading: true, conflictsError: null }))
    const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.conflicts.read', {
      cwd,
      op: 'conflict-list',
    })
    if (stale) return
    const err = extractPayloadError(res, vcText(locale, '读取冲突列表失败', 'Failed to read conflicts'))
    if (err) {
      setTools((prev) => ({ ...prev, conflictsLoading: false, conflictsError: err }))
      return
    }
    const data = okDataRecord(res)
    const rawItems = Array.isArray(data?.conflicts)
      ? data.conflicts
      : Array.isArray(data?.files)
        ? data.files
        : []
    const conflicts: VcConflictFileItem[] = []
    for (const item of rawItems) {
      if (typeof item === 'string') {
        conflicts.push({ path: item })
        continue
      }
      const rec = asRecord(item)
      if (!rec) continue
      const p = asString(rec.path)
      if (!p) continue
      conflicts.push({
        path: p,
        detail: asString(rec.detail) || asString(rec.status) || undefined,
      })
    }
    setTools((prev) => ({ ...prev, conflictsLoading: false, conflictsError: null, conflicts }))
  }, [callVc, locale])

  const inspectConflictFile = useCallback(
    async (path: string) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.conflicts.read', {
        cwd,
        op: 'conflict-view',
        path,
      })
      if (stale) return
      const data = okDataRecord(res)
      const text =
        asString(data?.text) || asString(data?.content) || JSON.stringify(data ?? {}, null, 2)
      setTools((prev) => ({ ...prev, conflictMarkerText: text }))
    },
    [callVc],
  )

  const precheckConflictOp = useCallback(
    async (opts: {
      readonly op: 'take-side' | 'mark-resolved' | 'op-continue' | 'op-abort'
      readonly path?: string
      readonly side?: 'ours' | 'theirs'
    }) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      setActionBusy(true)
      clearNotices()
      try {
        const body: Record<string, unknown> = { cwd, op: opts.op }
        if (opts.path) body.path = opts.path
        if (opts.side) body.side = opts.side
        const checkOut = await callVc<Record<string, unknown>>('/api/v1/vc.conflict.check', body)
        if (checkOut.stale) return
        const err = extractPayloadError(checkOut.res, vcText(locale, '冲突预检失败', 'Conflict precheck failed'))
        if (err) {
          notifyErr(err)
          return
        }
        const ticketId = asString(asRecord(okDataRecord(checkOut.res)?.ticket)?.id)
        if (!ticketId) {
          notifyErr(vcText(locale, '冲突预检未返回签票', 'Missing conflict ticket'))
          return
        }
        setPendingConfirm({
          scope: 'conflict',
          op: opts.op,
          ticketId,
          title: `${opts.op}${opts.path ? `: ${opts.path}` : ''}`,
          summary: `${opts.op}${opts.side ? ` (${opts.side})` : ''}`,
          confirmRequired: true,
          payload: { cwd, op: opts.op, ticketId, confirmed: true },
        })
      } finally {
        if (!unmountedRef.current) setActionBusy(false)
      }
    },
    [callVc, clearNotices, locale, notifyErr],
  )

  const loadRebaseState = useCallback(async () => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    setTools((prev) => ({ ...prev, rebaseLoading: true, rebaseError: null }))
    const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.rebase.read', {
      cwd,
      op: 'rebase-state',
    })
    if (stale) return
    const err = extractPayloadError(res, vcText(locale, '读取变基状态失败', 'Failed to read rebase state'))
    if (err) {
      setTools((prev) => ({ ...prev, rebaseLoading: false, rebaseError: err }))
      return
    }
    const data = okDataRecord(res)
    const active = asBoolean(data?.active) || asBoolean(data?.inProgress)
    const rawTodos = Array.isArray(data?.todos) ? data.todos : []
    const todos: VcRebaseItem[] = []
    for (let i = 0; i < rawTodos.length; i += 1) {
      const rec = asRecord(rawTodos[i])
      if (!rec) continue
      todos.push({
        index: typeof rec.index === 'number' ? rec.index : i,
        action: asString(rec.action, 'pick'),
        oid: asString(rec.oid),
        subject: asString(rec.subject),
      })
    }
    const summary =
      asString(data?.summary) ||
      (active
        ? vcText(locale, '当前存在进行中的 rebase', 'Rebase is currently in progress')
        : vcText(locale, '当前无进行中的 rebase', 'No active rebase in progress'))
    setTools((prev) => ({
      ...prev,
      rebaseLoading: false,
      rebaseError: null,
      rebaseActive: active,
      rebaseSummary: summary,
      rebaseTodos: todos,
    }))
  }, [callVc, locale])

  const loadSubmodules = useCallback(async () => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    setTools((prev) => ({ ...prev, submodulesLoading: true, submodulesError: null }))
    const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.submodules.read', { cwd })
    if (stale) return
    const err = extractPayloadError(res, vcText(locale, '读取子模块列表失败', 'Failed to read submodules'))
    if (err) {
      setTools((prev) => ({ ...prev, submodulesLoading: false, submodulesError: err }))
      return
    }
    const data = okDataRecord(res)
    const rawItems = Array.isArray(data?.submodules)
      ? data.submodules
      : Array.isArray(data?.entries)
        ? data.entries
        : []
    const submodules: VcSubmoduleItem[] = []
    for (const item of rawItems) {
      const rec = asRecord(item)
      if (!rec) continue
      const p = asString(rec.path)
      if (!p) continue
      submodules.push({
        path: p,
        name: asString(rec.name) || undefined,
        oid: asString(rec.oid) || undefined,
        status: asString(rec.status) || undefined,
        describe: asString(rec.describe) || undefined,
      })
    }
    setTools((prev) => ({ ...prev, submodulesLoading: false, submodulesError: null, submodules }))
  }, [callVc, locale])

  const loadConfig = useCallback(async () => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    setTools((prev) => ({ ...prev, configLoading: true, configError: null }))
    const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.config.read', { cwd })
    if (stale) return
    const err = extractPayloadError(res, vcText(locale, '读取 Git 配置失败', 'Failed to read config'))
    if (err) {
      setTools((prev) => ({ ...prev, configLoading: false, configError: err }))
      return
    }
    const data = okDataRecord(res)
    const rawEntries = Array.isArray(data?.entries)
      ? data.entries
      : Array.isArray(data?.items)
        ? data.items
        : []
    const configEntries: VcConfigEntry[] = []
    for (const item of rawEntries) {
      const rec = asRecord(item)
      if (!rec) continue
      const key = asString(rec.key) || asString(rec.name)
      if (!key) continue
      configEntries.push({
        key,
        value: asString(rec.value),
        scope: asString(rec.scope) || undefined,
      })
    }
    setTools((prev) => ({ ...prev, configLoading: false, configError: null, configEntries }))
  }, [callVc, locale])

  const precheckConfigSet = useCallback(
    async (opts: { readonly key: string; readonly value: string; readonly scope: 'local' | 'global' }) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      const key = opts.key.trim()
      if (!key) {
        notifyErr(vcText(locale, '请输入配置项键名', 'Please enter a config key'))
        return
      }
      setActionBusy(true)
      clearNotices()
      try {
        const checkOut = await callVc<Record<string, unknown>>('/api/v1/vc.config.check', {
          cwd,
          op: 'config-set',
          key,
          value: opts.value,
          scope: opts.scope,
        })
        if (checkOut.stale) return
        const err = extractPayloadError(checkOut.res, vcText(locale, '配置写入预检失败', 'Config precheck failed'))
        if (err) {
          notifyErr(err)
          return
        }
        const ticketId = asString(asRecord(okDataRecord(checkOut.res)?.ticket)?.id)
        if (!ticketId) {
          notifyErr(vcText(locale, '配置预检未返回签票', 'Missing config ticket'))
          return
        }
        setPendingConfirm({
          scope: 'config',
          op: 'config-set',
          ticketId,
          title: `${opts.scope}: ${key}`,
          summary: `${key} = ${opts.value}`,
          confirmRequired: true,
          payload: { cwd, op: 'config-set', ticketId, confirmed: true },
        })
      } finally {
        if (!unmountedRef.current) setActionBusy(false)
      }
    },
    [callVc, clearNotices, locale, notifyErr],
  )

  const runDiagnostic = useCallback(
    async (
      kind: 'bisect-status' | 'for-each-ref' | 'grep' | 'replace-list' | 'rev-parse',
      params: Readonly<Record<string, unknown>> = {},
    ) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      setTools((prev) => ({ ...prev, diagnosticsLoading: true, diagnosticsError: null }))
      const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.diagnostics.read', {
        cwd,
        kind,
        params,
      })
      if (stale) return
      const err = extractPayloadError(res, vcText(locale, '诊断读取失败', 'Diagnostic query failed'))
      if (err) {
        setTools((prev) => ({ ...prev, diagnosticsLoading: false, diagnosticsError: err }))
        return
      }
      setTools((prev) => ({
        ...prev,
        diagnosticsLoading: false,
        diagnosticsError: null,
        diagnosticsResult: JSON.stringify(okDataRecord(res) ?? {}, null, 2),
      }))
    },
    [callVc, locale],
  )

  const loadMaintenance = useCallback(
    async (
      op:
        | 'overview'
        | 'objects'
        | 'unreachable'
        | 'repack'
        | 'commit-graph'
        | 'multi-pack-index'
        | 'pack-refs'
        | 'maintenance-status' = 'overview',
    ) => {
      const cwd = activeCwdRef.current
      if (!cwd) return
      setTools((prev) => ({ ...prev, maintenanceLoading: true, maintenanceError: null }))
      const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.maintenance.read', { cwd, op })
      if (stale) return
      const err = extractPayloadError(res, vcText(locale, '维护诊断读取失败', 'Maintenance read failed'))
      if (err) {
        setTools((prev) => ({ ...prev, maintenanceLoading: false, maintenanceError: err }))
        return
      }
      setTools((prev) => ({
        ...prev,
        maintenanceLoading: false,
        maintenanceError: null,
        maintenanceSummary: JSON.stringify(okDataRecord(res) ?? {}, null, 2),
      }))
    },
    [callVc, locale],
  )

  const precheckMaintenanceGc = useCallback(async () => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    setActionBusy(true)
    clearNotices()
    try {
      const checkOut = await callVc<Record<string, unknown>>('/api/v1/vc.maintenance.check', { cwd, op: 'gc' })
      if (checkOut.stale) return
      const err = extractPayloadError(checkOut.res, vcText(locale, 'GC 预检失败', 'GC precheck failed'))
      if (err) {
        notifyErr(err)
        return
      }
      const ticketId = asString(asRecord(okDataRecord(checkOut.res)?.ticket)?.id)
      if (!ticketId) {
        notifyErr(vcText(locale, 'GC 预检未返回签票', 'Missing GC ticket'))
        return
      }
      setPendingConfirm({
        scope: 'maintenance',
        op: 'gc',
        ticketId,
        title: vcText(locale, '确认执行仓库垃圾回收 (git gc)', 'Confirm repository GC'),
        summary: vcText(locale, '将压缩松散对象并清理不可达临时对象。', 'Compresses loose objects and prunes unreachable objects.'),
        confirmRequired: true,
        payload: { cwd, op: 'gc', ticketId, confirmed: true },
      })
    } finally {
      if (!unmountedRef.current) setActionBusy(false)
    }
  }, [callVc, clearNotices, locale, notifyErr])

  const startMaintenanceFsck = useCallback(async () => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    setActionBusy(true)
    clearNotices()
    try {
      const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.task.start', {
        cwd,
        op: 'fsck',
        args: { mode: 'default' },
        requestId: makeVcRequestId('fsck'),
      })
      if (stale) return
      const err = extractPayloadError(res, vcText(locale, '启动完整性检查失败', 'Failed to start fsck'))
      if (err) {
        notifyErr(err)
        return
      }
      const data = okDataRecord(res)
      const task = parseTaskRecord(data?.task ?? data, 'fsck')
      if (task) {
        setActiveTask(task)
        if (isTaskTerminal(task.status)) {
          await refreshAfterMutation()
        }
      }
    } finally {
      if (!unmountedRef.current) setActionBusy(false)
    }
  }, [callVc, clearNotices, locale, notifyErr, refreshAfterMutation])

  // === 统一高风险二次确认执行 ===

  const clearPendingConfirm = useCallback(() => {
    setPendingConfirm(null)
  }, [])

  const confirmPendingAction = useCallback(async () => {
    const pending = pendingConfirm
    if (!pending) return
    setActionBusy(true)
    clearNotices()
    setPendingConfirm(null)
    try {
      const routeMap: Record<VcPrecheckPreview['scope'], VcRoutePath> = {
        branch: '/api/v1/vc.branch.write',
        sync: '/api/v1/vc.sync.write',
        undo: '/api/v1/vc.undo.write',
        worktree: '/api/v1/vc.worktree.run',
        stash: '/api/v1/vc.stash.write',
        conflict: '/api/v1/vc.conflict.write',
        config: '/api/v1/vc.config.write',
        maintenance: '/api/v1/vc.maintenance.write',
      }
      const route = routeMap[pending.scope]
      const { res, stale } = await callVc<Record<string, unknown>>(route, {
        ...pending.payload,
        requestId: makeVcRequestId(pending.scope),
      })
      if (stale) return
      const err = extractPayloadError(res, vcText(locale, `执行 ${pending.op} 失败`, `Failed to run ${pending.op}`))
      if (err) {
        notifyErr(err)
        return
      }
      const data = okDataRecord(res)
      const task = parseTaskRecord(data?.task, pending.op)
      if (task) {
        setActiveTask(task)
        if (isTaskTerminal(task.status)) {
          await refreshAfterMutation()
        }
      } else {
        notifyOk(vcText(locale, `已完成 ${pending.title}`, `Completed ${pending.title}`))
        await refreshAfterMutation()
      }
    } finally {
      if (!unmountedRef.current) setActionBusy(false)
    }
  }, [callVc, clearNotices, locale, notifyErr, notifyOk, pendingConfirm, refreshAfterMutation])

  // === 非仓库克隆向导与任务取消 ===

  const updateCloneForm = useCallback((patch: Partial<VcCloneFormState>) => {
    setCloneForm((prev) => ({ ...prev, ...patch }))
  }, [])

  const precheckAndStartClone = useCallback(async () => {
    const cwd = activeCwdRef.current
    if (!cwd) return
    const url = cloneForm.url.trim()
    const dir = cloneForm.dir.trim()

    const urlIssue = cloneUrlProblem(url)
    if (urlIssue) {
      setCloneForm((prev) => ({ ...prev, error: vcText(locale, `无效仓库地址 (${urlIssue})`, `Invalid URL (${urlIssue})`) }))
      return
    }
    const pathIssue = clonePathProblem(dir)
    if (pathIssue) {
      setCloneForm((prev) => ({ ...prev, error: vcText(locale, `无效目标目录 (${pathIssue})`, `Invalid target directory (${pathIssue})`) }))
      return
    }

    const parsedDepth = cloneForm.depth.trim() ? Number(cloneForm.depth.trim()) : undefined
    const optsResult = cloneOptionsOf({
      url,
      dir,
      branch: cloneForm.branch.trim() || undefined,
      depth: typeof parsedDepth === 'number' && Number.isFinite(parsedDepth) && parsedDepth > 0 ? parsedDepth : undefined,
      offline: cloneForm.offline,
    })
    if (!optsResult.ok) {
      setCloneForm((prev) => ({ ...prev, error: optsResult.message }))
      return
    }
    const opts = optsResult.options as {
      readonly branch?: string | null
      readonly depth?: number | null
      readonly offline?: boolean
    }

    setCloneForm((prev) => ({ ...prev, busy: true, error: null, checkMessage: null }))
    try {
      const checkOut = await callVc<Record<string, unknown>>('/api/v1/vc.clone.check', {
        cwd,
        op: 'start',
        url,
        dir,
        ...(opts.branch ? { branch: opts.branch } : {}),
        ...(opts.depth ? { depth: opts.depth } : {}),
        ...(opts.offline ? { offline: true } : {}),
      })
      if (checkOut.stale) return
      if (!checkOut.res.ok) {
        const errText =
          checkOut.res.error?.message || vcText(locale, '克隆预检失败', 'Clone precheck failed')
        setCloneForm((prev) => ({
          ...prev,
          busy: false,
          error: errText,
        }))
        return
      }
      const checkData = okDataRecord(checkOut.res)
      const checkErrKind = asString(asRecord(checkData?.error)?.kind) || asString(checkData?.reason)
      // 注意：在非仓库目录调用 vc.clone.check 时后端可能先因 resolveRepoRoot 返回 not-repo，
      // 只有真实目标冲突（如 target-not-empty）或参数无效才应拦截。
      if (checkData?.ok === false && checkErrKind !== 'not-repo') {
        const msg = extractPayloadError(checkOut.res, vcText(locale, '克隆预检未通过', 'Clone precheck rejected'))
        setCloneForm((prev) => ({ ...prev, busy: false, error: msg }))
        return
      }
      if (checkData?.ok === true && asRecord(checkData.decision)?.allowed === false) {
        const msg = extractPayloadError(checkOut.res, vcText(locale, '克隆目标不可用', 'Clone target blocked'))
        setCloneForm((prev) => ({ ...prev, busy: false, error: msg }))
        return
      }

      setCloneForm((prev) => ({
        ...prev,
        checkMessage: vcText(locale, '预检通过，正在启动克隆任务…', 'Precheck passed, starting clone task...'),
      }))

      const startOut = await callVc<Record<string, unknown>>('/api/v1/vc.task.start', {
        cwd,
        op: 'clone',
        args: {
          url,
          dir,
          ...(opts.branch ? { branch: opts.branch } : {}),
          ...(opts.depth ? { depth: opts.depth } : {}),
          ...(opts.offline ? { offline: true } : {}),
        },
        requestId: makeVcRequestId('clone'),
      })
      if (startOut.stale) return
      const startErr = extractPayloadError(startOut.res, vcText(locale, '启动克隆任务失败', 'Failed to start clone task'))
      if (startErr) {
        setCloneForm((prev) => ({ ...prev, busy: false, error: startErr }))
        return
      }

      const startData = okDataRecord(startOut.res)
      const task = parseTaskRecord(startData?.task ?? startData, 'clone')
      setCloneForm((prev) => ({ ...prev, busy: false, error: null }))
      if (task) {
        setActiveTask(task)
        if (isTaskTerminal(task.status)) {
          await refreshFirstScreen()
        }
      }
    } finally {
      if (!unmountedRef.current) {
        setCloneForm((prev) => (prev.busy ? { ...prev, busy: false } : prev))
      }
    }
  }, [callVc, cloneForm.branch, cloneForm.depth, cloneForm.dir, cloneForm.offline, cloneForm.url, locale, refreshFirstScreen])

  const cancelActiveTask = useCallback(async () => {
    const task = activeTaskRef.current
    const cwd = activeCwdRef.current
    if (!task || !cwd) return
    const { res, stale } = await callVc<Record<string, unknown>>('/api/v1/vc.task.cancel', {
      cwd,
      taskId: task.taskId,
    })
    if (stale) return
    const err = extractPayloadError(res, vcText(locale, '取消任务失败', 'Failed to cancel task'))
    if (err) {
      notifyErr(err)
      return
    }
    const cancelData = okDataRecord(res)
    const nextTask = parseTaskRecord(cancelData?.task ?? cancelData, task.op)
    if (nextTask) {
      setActiveTask(nextTask)
    } else {
      setActiveTask((prev) => (prev ? { ...prev, status: 'cancelled' } : null))
    }
    notifyOk(vcText(locale, '已发送取消任务请求', 'Cancellation requested'))
  }, [callVc, locale, notifyErr, notifyOk])

  const dismissFinishedTask = useCallback(() => {
    setActiveTask((prev) => (prev && isTaskTerminal(prev.status) ? null : prev))
  }, [])

  const actions: VcActions = {
    setActiveView,
    refreshFirstScreen,
    clearNotices,
    clearPendingConfirm,
    confirmPendingAction,
    selectDiffFile,
    stageFile,
    stageAll,
    unstageFile,
    unstageAll,
    loadCommitForm,
    submitCommit,
    loadMoreHistory,
    searchHistory,
    loadCommitNote,
    saveCommitNote,
    precheckUndo,
    loadBranchesAndRemotes,
    precheckBranchOp,
    precheckRemoteOp,
    precheckSyncOp,
    precheckWorktreeOp,
    refreshStashes,
    inspectStash,
    precheckStashOp,
    loadConflicts,
    inspectConflictFile,
    precheckConflictOp,
    loadRebaseState,
    loadSubmodules,
    loadConfig,
    precheckConfigSet,
    runDiagnostic,
    loadMaintenance,
    precheckMaintenanceGc,
    startMaintenanceFsck,
    updateCloneForm,
    precheckAndStartClone,
    cancelActiveTask,
    dismissFinishedTask,
    queryActiveTaskOnce,
  }

  return {
    state: {
      activeCwd,
      activeView,
      loadingFirstScreen,
      firstScreen,
      actionBusy,
      bannerNotice,
      bannerError,
      diff,
      commitForm,
      historyCommits,
      historyHasMore,
      historyLoading,
      historySearchQuery,
      historyError,
      selectedCommitNote,
      branchesData,
      remotesLoading,
      remotesError,
      remotes,
      worktreeActionBusy,
      stashPreview,
      tools,
      pendingConfirm,
      cloneForm,
      activeTask,
      pollingPaused,
      pollCount,
    },
    actions,
  }
}
