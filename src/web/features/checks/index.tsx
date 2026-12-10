/**
 * src/web/features/checks/index.tsx —— 原生环境检查与多追踪器后端选择页签入口
 *
 * 阶段二票 #06 正式交付（替换 #04 预留占位插槽）：
 *   1. 多追踪器后端探测（/api/v1/workspace.detect）与一键切换（/api/v1/workspace.selectBackend）；
 *   2. 分步环境检查链展示（/api/v1/checks.list）、强制重跑（/api/v1/checks.run）与写入双层状态库；
 *   3. 未通过项或未绑定后端时一键通过 deliverPrompt 将检查异常上下文发往对话协助修复。
 */

import * as React from 'react'

import type { WorkspaceDetectData } from '../../../shared/api-contract/index.js'
import type { FeatureTabProps } from '../../shell/feature-props.js'
import { useClientStore } from '../../state/store.js'
import { BackendSelectorSection } from './BackendSelectorSection.js'
import { CheckChainSection } from './CheckChainSection.js'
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

export function ChecksFeature({
  store,
  api,
  host,
  sync,
  locale,
  tr,
  renderPrompt,
  activeCwd,
  flashToast,
  deliverPrompt,
}: FeatureTabProps) {
  const bucket = useClientStore(store, (s) => store.getWorkspaceBucket(activeCwd))

  const [detectState, setDetectState] = React.useState<{ cwd: string; data: WorkspaceDetectData | null }>({
    cwd: activeCwd,
    data: null,
  })
  const [detectLoading, setDetectLoading] = React.useState<boolean>(false)
  const [detectError, setDetectError] = React.useState<string | null>(null)
  const [switchingBackendId, setSwitchingBackendId] = React.useState<string | null>(null)

  const [checksLoading, setChecksLoading] = React.useState<boolean>(false)
  const [checksRunning, setChecksRunning] = React.useState<boolean>(false)
  const [checksError, setChecksError] = React.useState<string | null>(null)
  const [assisting, setAssisting] = React.useState<boolean>(false)

  const activeCwdRef = React.useRef<string>(activeCwd)
  activeCwdRef.current = activeCwd
  const detectSeqRef = React.useRef<number>(0)
  const checksSeqRef = React.useRef<number>(0)
  const mountedRef = React.useRef<boolean>(true)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadDetect = React.useCallback(
    async (force: boolean): Promise<void> => {
      if (!activeCwd) return
      const reqCwd = activeCwd
      const seq = ++detectSeqRef.current
      const epoch = api.getSwitchEpoch()
      setDetectLoading(true)
      setDetectError(null)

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
        return
      }
      setDetectState({ cwd: reqCwd, data: res.data })
    },
    [activeCwd, api],
  )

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
  }, [activeCwd, api, locale, store])

  React.useEffect(() => {
    setDetectState({ cwd: activeCwd, data: null })
    setDetectError(null)
    setChecksError(null)
    setSwitchingBackendId(null)
    if (!activeCwd) return
    void loadDetect(false)
    void loadChecksList()
  }, [activeCwd, loadChecksList, loadDetect])

  const handleSelectBackend = React.useCallback(
    async (backendId: string): Promise<void> => {
      if (!activeCwd || switchingBackendId !== null) return
      const reqCwd = activeCwd
      const epoch = api.getSwitchEpoch()
      setSwitchingBackendId(backendId)
      setDetectError(null)

      const res = await api.call(
        '/api/v1/workspace.selectBackend',
        { cwd: reqCwd, backendId },
        { epoch, workspaceScoped: true, domain: 'workspace-select-backend', abortPreviousInDomain: true },
      )

      if (!mountedRef.current || reqCwd !== activeCwdRef.current) return
      if (isStaleOrAborted(res)) {
        setSwitchingBackendId(null)
        return
      }
      if (!res.ok) {
        setSwitchingBackendId(null)
        setDetectError(res.error.message)
        flashToast(
          trSafe(tr, locale, 'switch.bindFail', '切换失败：{err}', 'Switch failed: {err}', {
            err: res.error.message,
          }),
        )
        return
      }

      try {
        await sync.refreshCurrent(true)
        if (!mountedRef.current || reqCwd !== activeCwdRef.current) return
        await Promise.all([loadDetect(false), loadChecksList()])
      } finally {
        if (mountedRef.current && reqCwd === activeCwdRef.current) {
          setSwitchingBackendId(null)
        }
      }

      if (!mountedRef.current || reqCwd !== activeCwdRef.current) return
      flashToast(
        trSafe(
          tr,
          locale,
          'switch.bindOk',
          '已切换到 {label}（旧数据已保留）',
          'Switched to {label} (previous data kept)',
          { label: formatBackendLabel(backendId, locale) },
        ),
      )
    },
    [activeCwd, api, flashToast, loadChecksList, loadDetect, locale, switchingBackendId, sync, tr],
  )

  const handleRecheck = React.useCallback(async (): Promise<void> => {
    if (!activeCwd || checksRunning) return
    const reqCwd = activeCwd
    const seq = ++checksSeqRef.current
    const epoch = api.getSwitchEpoch()
    setChecksRunning(true)
    setChecksError(null)

    const res = await api.call(
      '/api/v1/checks.run',
      { cwd: reqCwd, lang: locale, force: true },
      { epoch, workspaceScoped: true, domain: 'checks-run', abortPreviousInDomain: true },
    )

    if (!mountedRef.current || reqCwd !== activeCwdRef.current || seq !== checksSeqRef.current) return
    setChecksRunning(false)
    if (isStaleOrAborted(res)) return
    if (!res.ok) {
      setChecksError(res.error.message)
      flashToast(
        trSafe(tr, locale, 'env.failFull', '环境检查失败：{err}', 'Environment check failed: {err}', {
          err: res.error.message,
        }),
      )
      return
    }

    store.applyChecks(reqCwd, res.data)
    if (res.data.total > 0 && res.data.passed >= res.data.total) {
      flashToast(trSafe(tr, locale, 'env.chainDone', '✓ 链条已全部通过', '✓ All checks passed'))
    } else {
      flashToast(trSafe(tr, locale, 'env.partial', '部分就绪', 'Partial'))
    }
  }, [activeCwd, api, checksRunning, flashToast, locale, store, tr])

  const detectData = detectState.cwd === activeCwd ? detectState.data : null
  const activeBackendId = detectData?.backendId ?? bucket?.backendId ?? null
  const candidates = React.useMemo(
    () => buildCandidateViews(detectData, activeBackendId, locale),
    [activeBackendId, detectData, locale],
  )

  const checksSummary = bucket?.checks ?? null
  const steps = React.useMemo(
    () => normalizeCheckItems(checksSummary?.items ?? [], tr),
    [checksSummary?.items, tr],
  )
  const passed = checksSummary?.passed ?? 0
  const total = checksSummary?.total ?? steps.length

  const handleAssistFix = React.useCallback(async (): Promise<void> => {
    if (!activeCwd || assisting) return
    setAssisting(true)
    try {
      const promptText = buildRepairPrompt({
        cwd: activeCwd,
        backendId: activeBackendId,
        steps,
        passed,
        total,
        locale,
        tr,
        renderPrompt,
      })
      await deliverPrompt(promptText, {
        cwd: activeCwd,
        label: trSafe(tr, locale, 'panel.tabChecks', '环境检查', 'Checks'),
      })
    } finally {
      if (mountedRef.current) setAssisting(false)
    }
  }, [activeBackendId, activeCwd, assisting, deliverPrompt, locale, passed, renderPrompt, steps, total, tr])

  const handleCopyStep = React.useCallback(
    async (step: CheckStepView): Promise<void> => {
      const diagText = formatStepDiagnosticText({
        cwd: activeCwd,
        backendId: activeBackendId,
        step,
        locale,
      })
      let copied = false
      if (host.copyText) {
        copied = await host.copyText(diagText)
      } else if (
        typeof navigator !== 'undefined'
        && navigator.clipboard
        && typeof navigator.clipboard.writeText === 'function'
      ) {
        try {
          await navigator.clipboard.writeText(diagText)
          copied = true
        } catch {
          copied = false
        }
      }
      flashToast(
        copied
          ? trSafe(tr, locale, 'env.stepCopied', '已复制该项诊断信息', 'Step diagnostic copied')
          : trSafe(tr, locale, 'env.stepCopyFail', '复制失败，请检查剪贴板权限', 'Copy failed — check clipboard permissions'),
      )
    },
    [activeBackendId, activeCwd, flashToast, host, locale, tr],
  )

  const handleAssistStepFix = React.useCallback(
    async (step: CheckStepView): Promise<void> => {
      if (!activeCwd || assisting) return
      setAssisting(true)
      try {
        const promptText = buildSingleStepRepairPrompt({
          cwd: activeCwd,
          backendId: activeBackendId,
          step,
          locale,
          tr,
          renderPrompt,
        })
        await deliverPrompt(promptText, {
          cwd: activeCwd,
          label: `${trSafe(tr, locale, 'panel.tabChecks', '环境检查', 'Checks')} · ${step.title}`,
        })
      } finally {
        if (mountedRef.current) setAssisting(false)
      }
    },
    [activeBackendId, activeCwd, assisting, deliverPrompt, locale, renderPrompt, tr],
  )

  return (
    <section className="ms-checks-tab" data-feature-tab="checks">
      <BackendSelectorSection
        locale={locale}
        tr={tr}
        activeBackendId={activeBackendId}
        detectSource={detectData?.source ?? null}
        candidates={candidates}
        detecting={detectLoading}
        switchingBackendId={switchingBackendId}
        detectError={detectError}
        onRedetect={() => void loadDetect(true)}
        onSelectBackend={(id) => void handleSelectBackend(id)}
      />

      <CheckChainSection
        locale={locale}
        tr={tr}
        activeBackendId={activeBackendId}
        steps={steps}
        passed={passed}
        total={total}
        loading={checksLoading}
        running={checksRunning}
        assisting={assisting}
        error={checksError}
        onRecheck={() => void handleRecheck()}
        onAssistFix={() => void handleAssistFix()}
        onCopyStep={(step) => void handleCopyStep(step)}
        onAssistStepFix={(step) => void handleAssistStepFix(step)}
      />
    </section>
  )
}

export default ChecksFeature
