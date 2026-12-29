/**
 * src/web/features/checks/index.tsx —— 原生环境检查与多追踪器后端选择页签入口
 *
 * 1. 多追踪器后端探测（/api/v1/workspace.detect）、防重切换（/api/v1/workspace.selectBackend）与一步步引导；
 * 2. 分步环境检查链展示（/api/v1/checks.list）、全量与单条重检（/api/v1/checks.run）及明确状态播报；
 * 3. 错误原文脱敏复制与协助修复提示词投递（全量 / 单条均带同步 ref 防连点锁）。
 */

import * as React from 'react'

import type { ChecksSnapshotStats, WorkspaceDetectData } from '../../../shared/api-contract/index.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import { useClientStore } from '../../state/store.js'
import { BackendSelectorSection } from './BackendSelectorSection.js'
import { CheckChainSection } from './CheckChainSection.js'
import {
  buildChecksRunFeedback,
  buildOnboardingGuideSteps,
  copyTextSafely,
  type ChecksFeedbackMessage,
  type StepCopyFeedback,
} from './checks-guidance.js'
import {
  buildCandidateViews,
  buildRepairPrompt,
  buildSingleStepRepairPrompt,
  formatBackendLabel,
  formatStepDiagnosticText,
  isStaleOrAborted,
  normalizeCheckItems,
  trSafe,
  type CheckStepView,
} from './checks-model.js'

function buildSnapshotStatChips(
  stats: ChecksSnapshotStats | null,
  locale: 'zh' | 'en',
): ReadonlyArray<{ readonly testId: string; readonly text: string; readonly toneClass?: string }> {
  if (!stats) return []
  const isZh = locale === 'zh'
  const storageLabels: Readonly<Record<string, readonly [string, string]>> = {
    local: ['本地磁盘', 'Local disk'],
    network: ['网络盘', 'Network drive'],
    nfs: ['网络盘', 'Network drive'],
    smb: ['网络盘', 'Network drive'],
    remote: ['网络盘', 'Network drive'],
    memory: ['内存', 'Memory'],
    tmp: ['内存', 'Memory'],
    sync: ['云同步目录', 'Cloud sync'],
    cloud: ['云同步目录', 'Cloud sync'],
  }
  const chips: Array<{ readonly testId: string; readonly text: string; readonly toneClass?: string }> = []
  if (typeof stats.bytes === 'number' && Number.isFinite(stats.bytes) && stats.bytes >= 0) {
    const b = Math.floor(stats.bytes)
    const size = b < 1024 ? (isZh ? `${b} 字节` : `${b} B`) : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(2)} MB`
    chips.push({ testId: 'snapshot-stat-bytes', text: isZh ? `大小：${size}` : `Size: ${size}` })
  }
  if (typeof stats.issueRows === 'number' && Number.isFinite(stats.issueRows) && stats.issueRows >= 0) {
    chips.push({ testId: 'snapshot-stat-rows', text: isZh ? `任务数：${Math.floor(stats.issueRows)} 条` : `Tasks: ${Math.floor(stats.issueRows)}` })
  }
  if (stats.mode === 'writable' || stats.mode === 'readonly') {
    const ro = stats.mode === 'readonly'
    chips.push({ testId: 'snapshot-stat-mode', text: isZh ? `读写模式：${ro ? '只读' : '可读写'}` : `Mode: ${ro ? 'Read-only' : 'Read-write'}`, toneClass: ro ? 'is-triage' : 'is-ready' })
  }
  if (typeof stats.storageKind === 'string' && stats.storageKind.trim() && stats.storageKind !== 'unknown') {
    const pair = storageLabels[stats.storageKind.trim().toLowerCase()] ?? ['其他存储', 'Other storage']
    chips.push({ testId: 'snapshot-stat-storage', text: isZh ? `存储类型：${pair[0]}` : `Storage: ${pair[1]}` })
  }
  return chips
}

export function ChecksFeature({
  store, api, host, sync, locale, tr, renderPrompt, activeCwd, flashToast, deliverPrompt,
}: FeatureTabProps) {
  const bucket = useClientStore(store, (s) => store.getWorkspaceBucket(activeCwd))
  const [detectState, setDetectState] = React.useState<{ cwd: string; data: WorkspaceDetectData | null }>({ cwd: activeCwd, data: null })
  const [detectLoading, setDetectLoading] = React.useState(false)
  const [detectError, setDetectError] = React.useState<string | null>(null)
  const [switchingBackendId, setSwitchingBackendId] = React.useState<string | null>(null)
  const [backendFeedback, setBackendFeedback] = React.useState<ChecksFeedbackMessage | null>(null)
  const [checksLoading, setChecksLoading] = React.useState(false)
  const [checksRunning, setChecksRunning] = React.useState(false)
  const [recheckingStepId, setRecheckingStepId] = React.useState<string | null>(null)
  const [checksError, setChecksError] = React.useState<string | null>(null)
  const [checksFeedback, setChecksFeedback] = React.useState<ChecksFeedbackMessage | null>(null)
  const [fixingTarget, setFixingTarget] = React.useState<string | null>(null)
  const [copyBusyKey, setCopyBusyKey] = React.useState<string | null>(null)
  const [copyFeedback, setCopyFeedback] = React.useState<StepCopyFeedback | null>(null)
  const [snapshotState, setSnapshotState] = React.useState<{ cwd: string; stats: ChecksSnapshotStats | null }>({ cwd: activeCwd, stats: null })

  const activeCwdRef = React.useRef(activeCwd)
  activeCwdRef.current = activeCwd
  const detectSeqRef = React.useRef(0)
  const checksSeqRef = React.useRef(0)
  const mountedRef = React.useRef(true)
  // 同步锁避免 React 批处理窗口内快速双击发出重复写请求或重复投递修复提示词。
  const switchingRef = React.useRef(false)
  const runningChecksRef = React.useRef(false)
  const assistingRef = React.useRef(false)
  const copyingKeyRef = React.useRef<string | null>(null)

  React.useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const loadDetect = React.useCallback(async (force: boolean): Promise<void> => {
    if (!activeCwd) return
    const reqCwd = activeCwd
    const seq = ++detectSeqRef.current
    const epoch = api.getSwitchEpoch()
    setDetectLoading(true)
    setDetectError(null)
    if (force) {
      setBackendFeedback({
        tone: 'info',
        text: locale === 'zh' ? '正在重新探测当前工作区可用方式…' : 'Re-detecting available options…',
      })
    }
    const res = await api.call(
      '/api/v1/workspace.detect',
      { cwd: reqCwd, ...(force ? { force: true } : {}) },
      { epoch, workspaceScoped: true, domain: 'workspace-detect', abortPreviousInDomain: true },
    )
    if (!mountedRef.current || reqCwd !== activeCwdRef.current || seq !== detectSeqRef.current) return
    setDetectLoading(false)
    if (isStaleOrAborted(res)) return
    if (!res.ok) {
      setDetectError(res.error.message)
      if (force) setBackendFeedback({ tone: 'fail', text: res.error.message })
      return
    }
    setDetectState({ cwd: reqCwd, data: res.data })
    if (force) {
      const n = res.data.candidates.filter((c) => c.available).length
      setBackendFeedback({
        tone: 'pass',
        text: locale === 'zh' ? `探测已更新，共找到 ${n} 个可用选项。` : `Detection refreshed: ${n} option(s) available.`,
      })
    }
  }, [activeCwd, api, locale])

  const loadChecksList = React.useCallback(async (): Promise<void> => {
    if (!activeCwd) return
    const reqCwd = activeCwd
    const seq = ++checksSeqRef.current
    const epoch = api.getSwitchEpoch()
    setChecksLoading(true)
    setChecksError(null)

    const res = await api.call(
      '/api/v1/checks.list',
      { cwd: reqCwd, lang: locale },
      { epoch, workspaceScoped: true, domain: 'checks-tab-list', abortPreviousInDomain: true },
    )

    if (!mountedRef.current || reqCwd !== activeCwdRef.current || seq !== checksSeqRef.current) return
    setChecksLoading(false)
    if (isStaleOrAborted(res)) return
    if (!res.ok) {
      setChecksError(res.error.message)
      return
    }
    store.applyChecks(reqCwd, res.data)
    setSnapshotState({ cwd: reqCwd, stats: res.data.snapshotStats ?? null })
  }, [activeCwd, api, locale, store])

  React.useEffect(() => {
    setDetectState({ cwd: activeCwd, data: null })
    setSnapshotState({ cwd: activeCwd, stats: null })
    setDetectError(null)
    setChecksError(null)
    setSwitchingBackendId(null)
    setBackendFeedback(null)
    setChecksFeedback(null)
    setRecheckingStepId(null)
    setCopyFeedback(null)
    setCopyBusyKey(null)
    setFixingTarget(null)
    switchingRef.current = false
    runningChecksRef.current = false
    assistingRef.current = false
    copyingKeyRef.current = null
    if (!activeCwd) return
    void loadDetect(false)
    void loadChecksList()
  }, [activeCwd, loadChecksList, loadDetect])

  const handleSelectBackend = React.useCallback(async (backendId: string): Promise<void> => {
    if (!activeCwd || switchingRef.current) return
    switchingRef.current = true
    const reqCwd = activeCwd
    const epoch = api.getSwitchEpoch()
    const label = formatBackendLabel(backendId, locale)
    setSwitchingBackendId(backendId)
    setDetectError(null)
    setBackendFeedback({
      tone: 'info',
      text: locale === 'zh' ? `正在切换到 ${label}，请稍候…` : `Switching to ${label}, please wait…`,
    })
    const res = await api.call(
      '/api/v1/workspace.selectBackend',
      { cwd: reqCwd, backendId },
      { epoch, workspaceScoped: true, domain: 'workspace-select-backend', abortPreviousInDomain: true },
    )
    if (!mountedRef.current || reqCwd !== activeCwdRef.current) return
    if (isStaleOrAborted(res)) {
      switchingRef.current = false
      setSwitchingBackendId(null)
      return
    }
    if (!res.ok) {
      switchingRef.current = false
      setSwitchingBackendId(null)
      setDetectError(res.error.message)
      setBackendFeedback({ tone: 'fail', text: res.error.message })
      flashToast(trSafe(tr, locale, 'switch.bindFail', '切换失败：{err}', 'Switch failed: {err}', { err: res.error.message }))
      return
    }
    try {
      await sync.refreshCurrent(true)
      if (!mountedRef.current || reqCwd !== activeCwdRef.current) return
      await Promise.all([loadDetect(false), loadChecksList()])
    } finally {
      switchingRef.current = false
      if (mountedRef.current && reqCwd === activeCwdRef.current) setSwitchingBackendId(null)
    }
    if (!mountedRef.current || reqCwd !== activeCwdRef.current) return
    const okMsg = trSafe(tr, locale, 'switch.bindOk', '已切换到 {label}（旧数据已保留）', 'Switched to {label} (previous data kept)', { label })
    setBackendFeedback({ tone: 'pass', text: okMsg })
    flashToast(okMsg)
  }, [activeCwd, api, flashToast, loadChecksList, loadDetect, locale, sync, tr])

  const runChecksWithFeedback = React.useCallback(async (targetStep: CheckStepView | null): Promise<void> => {
    if (!activeCwd || runningChecksRef.current) return
    runningChecksRef.current = true
    const reqCwd = activeCwd
    const seq = ++checksSeqRef.current
    const epoch = api.getSwitchEpoch()
    setChecksRunning(true)
    setRecheckingStepId(targetStep ? targetStep.id : null)
    setChecksError(null)
    setCopyFeedback(null)
    setChecksFeedback({
      tone: 'info',
      text: targetStep
        ? (locale === 'zh' ? `正在重检「${targetStep.title}」…` : `Re-checking "${targetStep.title}"…`)
        : (locale === 'zh' ? '正在重新检查全部项目…' : 'Re-checking all items…'),
    })
    const res = await api.call(
      '/api/v1/checks.run',
      { cwd: reqCwd, lang: locale, force: true },
      { epoch, workspaceScoped: true, domain: 'checks-run', abortPreviousInDomain: true },
    )
    if (!mountedRef.current || reqCwd !== activeCwdRef.current || seq !== checksSeqRef.current) return
    runningChecksRef.current = false
    setChecksRunning(false)
    setRecheckingStepId(null)
    if (isStaleOrAborted(res)) return
    if (!res.ok) {
      setChecksError(res.error.message)
      const failMsg = targetStep
        ? (locale === 'zh' ? `「${targetStep.title}」重检失败：${res.error.message}` : `Re-check failed for "${targetStep.title}": ${res.error.message}`)
        : trSafe(tr, locale, 'env.failFull', '环境检查失败：{err}', 'Environment check failed: {err}', { err: res.error.message })
      setChecksFeedback({ tone: 'fail', text: failMsg })
      flashToast(failMsg)
      return
    }
    store.applyChecks(reqCwd, res.data)
    setSnapshotState({ cwd: reqCwd, stats: res.data.snapshotStats ?? null })
    const outcome = buildChecksRunFeedback({ data: res.data, targetStep, locale, tr })
    setChecksFeedback(outcome.feedback)
    flashToast(outcome.toast)
  }, [activeCwd, api, flashToast, locale, store, tr])

  const detectData = detectState.cwd === activeCwd ? detectState.data : null
  const activeBackendId = detectData?.backendId ?? bucket?.backendId ?? null
  const candidates = React.useMemo(() => buildCandidateViews(detectData, activeBackendId, locale), [activeBackendId, detectData, locale])
  const checksSummary = bucket?.checks ?? null
  const steps = React.useMemo(() => normalizeCheckItems(checksSummary?.items ?? [], tr), [checksSummary?.items, tr])
  const passed = checksSummary?.passed ?? 0
  const total = checksSummary?.total ?? steps.length
  const guideSteps = React.useMemo(() => buildOnboardingGuideSteps({ activeBackendId, candidates, steps, locale }), [activeBackendId, candidates, locale, steps])
  const snapshotChips = React.useMemo(
    () => buildSnapshotStatChips(snapshotState.cwd === activeCwd ? snapshotState.stats : null, locale),
    [activeCwd, locale, snapshotState],
  )

  const deliverWithLock = React.useCallback(async (target: string, promptText: string, label: string): Promise<void> => {
    if (!activeCwd || assistingRef.current) return
    assistingRef.current = true
    setFixingTarget(target)
    try {
      await deliverPrompt(promptText, { cwd: activeCwd, label })
    } finally {
      assistingRef.current = false
      if (mountedRef.current) setFixingTarget(null)
    }
  }, [activeCwd, deliverPrompt])

  const copyWithLock = React.useCallback(async (step: CheckStepView, kind: 'diag' | 'raw', text: string): Promise<void> => {
    const busyKey = `${kind}:${step.id}`
    if (copyingKeyRef.current === busyKey) return
    copyingKeyRef.current = busyKey
    setCopyBusyKey(busyKey)
    let copied = false
    try {
      copied = await copyTextSafely(host.copyText, text)
    } finally {
      if (copyingKeyRef.current === busyKey) copyingKeyRef.current = null
      if (mountedRef.current) setCopyBusyKey(null)
    }
    if (!mountedRef.current) return
    setCopyFeedback({ stepId: step.id, kind, ok: copied })
    flashToast(
      copied
        ? (kind === 'raw' ? (locale === 'zh' ? '已复制错误原文' : 'Error details copied') : trSafe(tr, locale, 'env.stepCopied', '已复制该项诊断信息', 'Step diagnostic copied'))
        : trSafe(tr, locale, 'env.stepCopyFail', '复制失败，请检查剪贴板权限', 'Copy failed — check clipboard permissions'),
    )
  }, [flashToast, host, locale, tr])

  const handleAssistFix = React.useCallback(() => {
    const promptText = buildRepairPrompt({ cwd: activeCwd, backendId: activeBackendId, steps, passed, total, locale, tr, renderPrompt })
    void deliverWithLock('all', promptText, trSafe(tr, locale, 'panel.tabChecks', '环境检查', 'Checks'))
  }, [activeBackendId, activeCwd, deliverWithLock, locale, passed, renderPrompt, steps, total, tr])

  const handleAssistStepFix = React.useCallback((step: CheckStepView) => {
    const promptText = buildSingleStepRepairPrompt({ cwd: activeCwd, backendId: activeBackendId, step, locale, tr, renderPrompt })
    void deliverWithLock(step.id, promptText, `${trSafe(tr, locale, 'panel.tabChecks', '环境检查', 'Checks')} · ${step.title}`)
  }, [activeBackendId, activeCwd, deliverWithLock, locale, renderPrompt, tr])

  return (
    <section className="ms-checks-tab" data-feature-tab="checks">
      <BackendSelectorSection
        locale={locale} tr={tr} activeBackendId={activeBackendId} detectSource={detectData?.source ?? null}
        candidates={candidates} guideSteps={guideSteps} detecting={detectLoading} switchingBackendId={switchingBackendId}
        feedback={backendFeedback} detectError={detectError}
        onRedetect={() => void loadDetect(true)} onSelectBackend={(id) => void handleSelectBackend(id)}
      />
      <CheckChainSection
        locale={locale} tr={tr} activeBackendId={activeBackendId} steps={steps} passed={passed} total={total}
        loading={checksLoading} running={checksRunning} recheckingStepId={recheckingStepId}
        assisting={fixingTarget !== null} fixingTarget={fixingTarget} copyBusyKey={copyBusyKey}
        copyFeedback={copyFeedback} feedback={checksFeedback} error={checksError}
        onRecheck={() => void runChecksWithFeedback(null)} onRecheckStep={(step) => void runChecksWithFeedback(step)}
        onAssistFix={handleAssistFix}
        onCopyStep={(step) => void copyWithLock(step, 'diag', formatStepDiagnosticText({ cwd: activeCwd, backendId: activeBackendId, step, locale }))}
        onCopyRawError={(step, safeRawText) => void copyWithLock(step, 'raw', safeRawText)}
        onAssistStepFix={handleAssistStepFix}
      />
      {snapshotChips.length > 0 && (
        <section
          className="ms-pixel-card"
          data-testid="checks-snapshot-stats"
          aria-label={locale === 'zh' ? '本地快照状态' : 'Local snapshot status'}
        >
          <div className="ms-pixel-card-hd">
            <span className="ms-pixel-badge">{locale === 'zh' ? '本地快照状态' : 'Local snapshot status'}</span>
          </div>
          <div className="ms-chip-row ms-settings-chips">
            {snapshotChips.map((chip) => (
              <span key={chip.testId} className={`ms-pixel-chip${chip.toneClass ? ` ${chip.toneClass}` : ''}`} data-testid={chip.testId}>
                {chip.text}
              </span>
            ))}
          </div>
        </section>
      )}
    </section>
  )
}

export default ChecksFeature
