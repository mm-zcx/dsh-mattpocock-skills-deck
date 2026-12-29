/**
 * src/web/features/checks/checks-guidance.ts —— 环境检查引导步骤、反馈结构与复制脱敏纯计算
 *
 * 约定：
 *   1. 严格运行在浏览器侧，零 Node 内置模块、零服务端/领域实现导入；
 *   2. 仅使用可剥离的 TypeScript 语法（不使用 enum 或构造函数参数属性）；
 *   3. 面向用户展示的所有文字一律使用平实大白话，避免暴露内部字段名或裸英文状态枚举。
 */

import type { ChecksData } from '../../../shared/api-contract/index.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'
import {
  normalizeCheckItems,
  redactCredentialPreview,
  trSafe,
  type BackendCandidateView,
  type CheckStepView,
} from './checks-model.js'

export { redactCredentialPreview }

export type GuideStepState = 'done' | 'current' | 'todo'

export interface OnboardingGuideStep {
  readonly stepNo: number
  readonly title: string
  readonly detail: string
  readonly state: GuideStepState
}

export interface ChecksFeedbackMessage {
  readonly tone: 'info' | 'pass' | 'fail'
  readonly text: string
}

export interface StepCopyFeedback {
  readonly stepId: string
  readonly kind: 'diag' | 'raw'
  readonly ok: boolean
}

function backendDisplayName(backendId: string, locale: LocaleCode): string {
  const id = backendId.trim().toLowerCase()
  if (id === 'github') return 'GitHub'
  if (id === 'gitlab') return 'GitLab'
  if (id === 'gitea') return 'Gitea'
  if (id === 'markdown') return locale === 'zh' ? '本地 Markdown' : 'Local Markdown'
  return id || (locale === 'zh' ? '未选择' : 'Unselected')
}

/**
 * 生成未绑定后端或工作区尚未完成初始化时的一步步操作引导。
 * 只有当工作区尚未选定记录方式，或检查链明确提示「尚未初始化」时才返回步骤列表。
 */
export function buildOnboardingGuideSteps(opts: {
  readonly activeBackendId: string | null
  readonly candidates: ReadonlyArray<BackendCandidateView>
  readonly steps: ReadonlyArray<CheckStepView>
  readonly locale: LocaleCode
}): OnboardingGuideStep[] {
  const { activeBackendId, candidates, steps, locale } = opts
  const availableCount = candidates.filter((c) => c.available).length
  const initStep = steps.find((s) => s.id === 'tracker:initialized') ?? null
  const initDone = initStep?.tone === 'pass'
  const initMissing = initStep !== null && initStep.tone !== 'pass'
  const hasOtherFails = steps.some((s) => s.id !== 'tracker:initialized' && s.tone === 'fail')

  if (activeBackendId && !initMissing) return []

  const isZh = locale === 'zh'
  const activeLabel = activeBackendId ? backendDisplayName(activeBackendId, locale) : ''

  if (!activeBackendId) {
    return [
      {
        stepNo: 1,
        title: isZh ? '选择一种可用的记录方式' : 'Pick an available tracking option',
        detail: availableCount > 0
          ? (isZh
              ? `下方已检测到 ${availableCount} 个可用选项，点击卡片即可切换并保留原有数据。`
              : `${availableCount} option(s) are ready below. Click a card to switch while keeping existing data.`)
          : (isZh
              ? '暂未检测到可用的远端仓库或本地工单目录，可先准备好目录或远端后再点「重试探测」。'
              : 'No remote repository or local ticket folder was found yet. Prepare the folder or remote, then retry detection.'),
        state: 'current',
      },
      {
        stepNo: 2,
        title: isZh ? '完成工作区初始化' : 'Initialize this workspace',
        detail: isZh
          ? '选定记录方式后，若检查项提示尚未初始化，点「让智能体协助修复」按引导完成。'
          : 'After choosing an option, click "Ask Agent to Fix" if initialization is still pending.',
        state: 'todo',
      },
      {
        stepNo: 3,
        title: isZh ? '重新检查确认就绪' : 'Re-check to verify readiness',
        detail: isZh
          ? '初始化完成后点击下方「重新检查」，全部通过即可正常管理任务与地图。'
          : 'Click "Re-check" once setup finishes. When all items pass, tasks and maps are ready.',
        state: 'todo',
      },
    ]
  }

  return [
    {
      stepNo: 1,
      title: isZh ? `已选定「${activeLabel}」` : `Selected "${activeLabel}"`,
      detail: isZh
        ? '当前工作区已绑定记录方式；如需更换，可直接点击下方其他可用卡片。'
        : 'A tracking option is bound. You can still pick another available card below.',
      state: 'done',
    },
    {
      stepNo: 2,
      title: hasOtherFails
        ? (isZh ? '先处理前面的未通过检查项' : 'Resolve earlier failing checks first')
        : (isZh ? '完成工作区初始化' : 'Initialize this workspace'),
      detail: hasOtherFails
        ? (isZh
            ? '下面还有其他未通过项，先按每项提示修复或点「修复此项」，再完成初始化。'
            : 'Other checks are failing below. Fix them or click "Fix this" before initializing.')
        : (isZh
            ? '点击下方「让智能体协助修复」，会自动带上当前工作区信息协助完成初始化。'
            : 'Click "Ask Agent to Fix" below to complete setup with your workspace context.'),
      state: initDone ? 'done' : 'current',
    },
    {
      stepNo: 3,
      title: isZh ? '重新检查确认全部通过' : 'Re-check until all items pass',
      detail: isZh
        ? '操作完成后点「重新检查」，进度条满格后即可安心使用。'
        : 'Click "Re-check" afterward to confirm every check passes.',
      state: initDone ? 'done' : 'todo',
    },
  ]
}

/** 构造全量或单条重检完成后的界面播报与 toast 文案，确保用户一眼看清结果。 */
export function buildChecksRunFeedback(opts: {
  readonly data: ChecksData
  readonly targetStep: CheckStepView | null
  readonly locale: LocaleCode
  readonly tr: TranslateFn
}): { readonly feedback: ChecksFeedbackMessage; readonly toast: string } {
  const { data, targetStep, locale, tr } = opts
  const isZh = locale === 'zh'
  if (targetStep) {
    const updated = normalizeCheckItems(data.items, tr).find((s) => s.id === targetStep.id)
    if (!updated || updated.tone === 'pass') {
      const msg = isZh ? `「${targetStep.title}」已通过检查。` : `"${targetStep.title}" now passes.`
      return { feedback: { tone: 'pass', text: msg }, toast: msg }
    }
    const safeDetail = updated.detail ? redactCredentialPreview(updated.detail) : ''
    const msg = isZh
      ? `「${targetStep.title}」仍未通过${safeDetail ? `：${safeDetail}` : '，请按提示处理。'}`
      : `"${targetStep.title}" is still failing${safeDetail ? `: ${safeDetail}` : '.'}`
    return { feedback: { tone: 'fail', text: msg }, toast: msg }
  }

  const allPassed = data.total > 0 && data.passed >= data.total
  const remaining = Math.max(0, data.total - data.passed)
  const doneMsg = allPassed
    ? (isZh ? `已完成检查：全部 ${data.total} 项已通过。` : `Check complete: all ${data.total} items passed.`)
    : (isZh
        ? `已完成检查：${data.passed}/${data.total} 项通过，还有 ${remaining} 项待处理。`
        : `Check complete: ${data.passed}/${data.total} passed, ${remaining} need attention.`)
  const toast = allPassed
    ? trSafe(tr, locale, 'env.chainDone', '✓ 链条已全部通过', '✓ All checks passed')
    : trSafe(tr, locale, 'env.partial', '部分就绪', 'Partial')
  return { feedback: { tone: allPassed ? 'pass' : 'info', text: doneMsg }, toast }
}

/** 复制文本至剪贴板：优先走宿主桥接能力，无桥接时回落浏览器剪贴板接口。 */
export async function copyTextSafely(
  copyText: ((text: string) => Promise<boolean>) | undefined,
  text: string,
): Promise<boolean> {
  if (copyText) {
    try {
      if (await copyText(text)) return true
    } catch {
      // 宿主桥接失败时继续尝试浏览器剪贴板兜底，避免点击复制毫无反馈。
    }
  }
  if (
    typeof navigator !== 'undefined'
    && navigator.clipboard
    && typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      return false
    }
  }
  return false
}
