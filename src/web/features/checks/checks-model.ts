/**
 * src/web/features/checks/checks-model.ts —— 环境检查与多后端选择页签的纯计算模型
 *
 * 约定：
 *   1. 严格运行在浏览器侧，零 Node 内置模块、零服务端/领域实现导入；
 *   2. 所有状态归一化、文案映射与修复提示词拼装均为纯函数，便于直接单测与窄侧栏渲染；
 *   3. 仅使用可剥离的 TypeScript 语法（不使用 enum 或构造函数参数属性）。
 */

import type { ApiResult, WorkspaceDetectData } from '../../../shared/api-contract/index.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { RenderPromptFn, TranslateFn } from '../../shell/i18n.js'

/** 脱敏明显可重放的令牌与口令原文，避免复制诊断或错误原文时泄露凭证。 */
export function redactCredentialPreview(raw: string): string {
  if (!raw) return ''
  return raw
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***')
    .replace(/\b(gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{16,}|glpat-[A-Za-z0-9_-]{12,})\b/g, '***')
    .replace(/((?:token|password|secret|api[_-]?key|authorization)\s*[:=]\s*["']?)[^\s"',;]{6,}/gi, '$1***')
}

/** 判定失败回包是否因切仓丢弃或请求中止产生（纯结构判断，避免多业务分包交叉引用 api/client 导致 esbuild 共享分片冲突）。 */
export function isStaleOrAborted<T>(res: ApiResult<T> | null | undefined): boolean {
  if (!res || res.ok) return false
  const detail = res.error?.detail
  return Boolean(detail && (detail.stale === true || detail.aborted === true))
}

export type CheckStepTone = 'pass' | 'pending' | 'fail'

export interface CheckStepView {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly tone: CheckStepTone
  readonly detail: string
  readonly hint: string
}

export interface BackendCandidateView {
  readonly id: string
  readonly label: string
  readonly available: boolean
  readonly active: boolean
  readonly reason: string
}

/** 固定展示顺序：与领域多房裁剪顺序（GitHub > Markdown > GitLab > Gitea）及常见认知保持一致。 */
const KNOWN_BACKEND_IDS: ReadonlyArray<string> = ['markdown', 'github', 'gitlab', 'gitea']

/**
 * 步骤 ID 到中央词表键（locale-data.ts `check.*`）的显式映射。
 * 为什么需要此映射：服务端 `/api/v1/checks.*` 在部分步骤未附带顶层 title 时会回退写入步骤 ID，
 * 前端在此按通过/未通过态还原为 YAML 真源的人读双语标题。
 */
const STEP_LOCALE_KEY_MAP: Readonly<Record<string, { readonly pass: string; readonly fail: string }>> = {
  'env:home': { pass: 'check.env.home.pass', fail: 'check.env.home.fail' },
  'selection:backendSelected': { pass: 'check.selection.pass', fail: 'check.selection.fail' },
  'backendSelected': { pass: 'check.selection.pass', fail: 'check.selection.fail' },
  'tracker:initialized': { pass: 'check.tracker.initialized.pass', fail: 'check.tracker.initialized.fail' },
  'skill:wayfinder': { pass: 'check.skill.wayfinder.pass', fail: 'check.skill.wayfinder.fail' },
  'skill:setup-matt-pocock-skills': {
    pass: 'check.skill.setup-matt-pocock-skills.pass',
    fail: 'check.skill.setup-matt-pocock-skills.fail',
  },
  'skill:ask-matt': { pass: 'check.skill.ask-matt.pass', fail: 'check.skill.ask-matt.fail' },
  'md:workspace': { pass: 'check.md:workspace.pass', fail: 'check.md:workspace.fail' },
  'md:scratchWritable': { pass: 'check.md:scratchWritable.pass', fail: 'check.md:scratchWritable.fail' },
  'md:containersReadable': { pass: 'check.md:containersReadable.pass', fail: 'check.md:containersReadable.fail' },
  'gh:remote': { pass: 'check.gh:remote.pass', fail: 'check.gh:remote.fail' },
  'gh:installed': { pass: 'check.gh:installed.pass', fail: 'check.gh:installed.fail' },
  'gh:authed': { pass: 'check.gh:authed.pass', fail: 'check.gh:authed.fail' },
  'gh:repoAccess': { pass: 'check.gh:repoAccess.pass', fail: 'check.gh:repoAccess.fail' },
  'glab:installed': { pass: 'check.glab:installed.pass', fail: 'check.glab:installed.fail' },
  'glab:authed': { pass: 'check.glab:authed.pass', fail: 'check.glab:authed.fail' },
  'glab:repoAccess': { pass: 'check.glab:repoAccess.pass', fail: 'check.glab:repoAccess.fail' },
  'tea:installed': { pass: 'check.tea:installed.pass', fail: 'check.tea:installed.fail' },
  'tea:authed': { pass: 'check.tea:authed.pass', fail: 'check.tea:authed.fail' },
  'tea:repoAccess': { pass: 'check.tea:repoAccess.pass', fail: 'check.tea:repoAccess.fail' },
}

/** 消费 YAML 词表并带清晰中/英兜底（防止未登记键名直接裸露给用户）。 */
export function trSafe(
  tr: TranslateFn,
  locale: LocaleCode,
  key: string,
  zhFallback: string,
  enFallback: string,
  vars?: Readonly<Record<string, string | number>>,
): string {
  const translated = tr(key, vars)
  if (translated && translated !== key) return translated
  return locale === 'zh' ? zhFallback : enFallback
}

export function formatBackendLabel(backendId: string | null | undefined, locale: LocaleCode): string {
  const id = String(backendId || '').trim().toLowerCase()
  if (id === 'github') return 'GitHub'
  if (id === 'gitlab') return 'GitLab'
  if (id === 'gitea') return 'Gitea'
  if (id === 'markdown') return locale === 'zh' ? '本地 Markdown' : 'Local Markdown'
  return id || (locale === 'zh' ? '未选择' : 'Unselected')
}

export function formatDetectSource(
  source: string | null | undefined,
  tr: TranslateFn,
  locale: LocaleCode,
): string {
  const norm = String(source || '').trim().toLowerCase()
  if (norm === 'explicit' || norm === 'workspace-file' || norm === 'user') {
    return trSafe(tr, locale, 'switch.srcExplicit', '显式绑定', 'Explicit')
  }
  if (norm === 'matches' || norm === 'autodetect' || norm === 'auto' || norm === 'declaration') {
    return trSafe(tr, locale, 'switch.srcMatches', '自动匹配', 'Auto-matched')
  }
  if (norm === 'fallback' || norm === 'default') {
    return trSafe(tr, locale, 'switch.srcFallback', '回退', 'Fallback')
  }
  if (!norm || norm === 'unknown' || norm === 'unset' || norm === 'none') {
    return trSafe(tr, locale, 'cfg.wsSrcUnset', '未指定', 'Unset')
  }
  return locale === 'zh' ? '其他来源' : 'Other source'
}

function defaultUnavailableReason(id: string, locale: LocaleCode): string {
  const norm = id.trim().toLowerCase()
  if (norm === 'markdown') {
    return locale === 'zh'
      ? '当前工作区未检测到本地 .scratch 目录或 Markdown 工单文件'
      : 'No local .scratch directory or Markdown tickets detected'
  }
  return locale === 'zh'
    ? `当前仓库未匹配到 ${formatBackendLabel(norm, locale)} 远端配置`
    : `No matching ${formatBackendLabel(norm, locale)} repository configuration detected`
}

export function buildCandidateViews(
  detect: WorkspaceDetectData | null,
  activeBackendId: string | null,
  locale: LocaleCode,
): BackendCandidateView[] {
  const rawMap = new Map<string, { available: boolean; reason?: string }>()
  for (const cand of detect?.candidates ?? []) {
    const id = String(cand.id || '').trim().toLowerCase()
    if (!id) continue
    rawMap.set(id, { available: Boolean(cand.available), reason: cand.reason })
  }

  const orderedIds: string[] = [...KNOWN_BACKEND_IDS]
  for (const id of rawMap.keys()) {
    if (!orderedIds.includes(id)) orderedIds.push(id)
  }

  const currentId = String(detect?.backendId ?? activeBackendId ?? '').trim().toLowerCase()
  return orderedIds.map((id) => {
    const entry = rawMap.get(id)
    const active = Boolean(currentId && currentId === id)
    const available = active || Boolean(entry?.available)
    const reason = available
      ? ''
      : (entry?.reason && entry.reason.trim()) ? entry.reason.trim() : defaultUnavailableReason(id, locale)
    return {
      id,
      label: formatBackendLabel(id, locale),
      available,
      active,
      reason,
    }
  })
}

export function classifyStepTone(status: string): CheckStepTone {
  const norm = String(status || '').trim().toLowerCase()
  if (norm === 'done' || norm === 'pass' || norm === 'ok') return 'pass'
  if (norm === 'fail' || norm === 'failed' || norm === 'error' || norm === 'missing' || norm === 'current') {
    return 'fail'
  }
  return 'pending'
}

export function normalizeCheckItems(
  rawItems: ReadonlyArray<Record<string, unknown>>,
  tr: TranslateFn,
): CheckStepView[] {
  const out: CheckStepView[] = []
  for (let i = 0; i < rawItems.length; i += 1) {
    const rec = rawItems[i]
    if (!rec || typeof rec !== 'object') continue
    const id = String(rec.id ?? `step-${i}`)
    const status = String(rec.status ?? 'pending')
    const tone = classifyStepTone(status)
    const rawTitle = typeof rec.title === 'string' ? rec.title.trim() : ''

    let title = rawTitle
    const mapping = STEP_LOCALE_KEY_MAP[id]
    if ((!title || title === id) && mapping) {
      const key = tone === 'pass' ? mapping.pass : mapping.fail
      const translated = tr(key)
      if (translated && translated !== key) title = translated
    }
    if (!title) title = id

    const detail = typeof rec.detail === 'string' ? rec.detail.trim() : ''
    const hint = typeof rec.hint === 'string' ? rec.hint.trim() : ''
    out.push({ id, title, status, tone, detail, hint })
  }
  return out
}

export function buildRepairPrompt(opts: {
  readonly cwd: string
  readonly backendId: string | null
  readonly steps: ReadonlyArray<CheckStepView>
  readonly passed: number
  readonly total: number
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly renderPrompt: RenderPromptFn
}): string {
  const { cwd, backendId, steps, passed, total, locale, tr, renderPrompt } = opts
  const unpassed = steps.filter((s) => s.tone !== 'pass')

  // 若已选定后端且唯一未通过项为工作区初始化，优先附带中央 setupRun 模板上下文。
  const onlyInitPending = Boolean(
    backendId
    && unpassed.length > 0
    && unpassed.every((s) => s.id === 'tracker:initialized'),
  )
  if (onlyInitPending) {
    const setupKey = backendId === 'markdown' || backendId === 'github' || backendId === 'gitlab' || backendId === 'gitea'
      ? backendId
      : 'default'
    const rendered = renderPrompt('setupRun', {
      trackerLine: tr(`setup.${setupKey}.trackerLine`),
      trackerChoice: tr(`setup.${setupKey}.trackerChoice`),
      backendNote: tr(`setup.${setupKey}.backendNote`),
      labelReqs: tr(`setup.${setupKey}.labelReqs`),
      contextLayout: '',
    })
    if (rendered.trim()) return rendered.trim()
  }

  const backendText = backendId
    ? `${formatBackendLabel(backendId, locale)} (${backendId})`
    : (locale === 'zh' ? '未配置' : 'Not configured')

  const issueLines = unpassed.map((step, idx) => {
    const parts = [`${idx + 1}. [${step.status}] ${step.title} (${step.id})`]
    if (step.detail) parts.push(`detail: ${step.detail}`)
    if (step.hint) parts.push(`hint: ${step.hint}`)
    return parts.join(' — ')
  })

  if (locale === 'zh') {
    return [
      '请协助诊断并修复当前工作区的环境检查未通过项：',
      `- 工作区：${cwd}`,
      `- 当前后端：${backendText}`,
      `- 检查汇总：${passed}/${total}`,
      ...(issueLines.length > 0
        ? ['- 未通过 / 待处理项：', ...issueLines]
        : ['- 当前未绑定后端或检查链尚未生成步骤，请先协助检查并绑定合适后端。']),
    ].join('\n')
  }

  return [
    'Please diagnose and fix the environment check issues for the current workspace:',
    `- Workspace: ${cwd}`,
    `- Active backend: ${backendText}`,
    `- Summary: ${passed}/${total}`,
    ...(issueLines.length > 0
      ? ['- Unpassed / pending items:', ...issueLines]
      : ['- No backend bound or no check steps reported yet; please inspect and configure a suitable backend.']),
  ].join('\n')
}

/** 汇总单条检查步骤的排障信息，便于用户一键复制到剪贴板。 */
export function formatStepDiagnosticText(opts: {
  readonly cwd: string
  readonly backendId: string | null
  readonly step: CheckStepView
  readonly locale: LocaleCode
}): string {
  const { cwd, backendId, step, locale } = opts
  const backendText = backendId
    ? `${formatBackendLabel(backendId, locale)} (${backendId})`
    : (locale === 'zh' ? '未配置' : 'Not configured')

  if (locale === 'zh') {
    const lines = [
      `工作区：${cwd}`,
      `当前后端：${backendText}`,
      `检查项：${step.title} (${step.id})`,
      `状态：${step.status}`,
    ]
    if (step.detail) lines.push(`详情：${redactCredentialPreview(step.detail)}`)
    if (step.hint) lines.push(`提示：${redactCredentialPreview(step.hint)}`)
    return lines.join('\n')
  }

  const lines = [
    `Workspace: ${cwd}`,
    `Backend: ${backendText}`,
    `Check: ${step.title} (${step.id})`,
    `Status: ${step.status}`,
  ]
  if (step.detail) lines.push(`Detail: ${redactCredentialPreview(step.detail)}`)
  if (step.hint) lines.push(`Hint: ${redactCredentialPreview(step.hint)}`)
  return lines.join('\n')
}

/** 针对单条未通过检查步骤构造聚焦的智能体修复指令。 */
export function buildSingleStepRepairPrompt(opts: {
  readonly cwd: string
  readonly backendId: string | null
  readonly step: CheckStepView
  readonly locale: LocaleCode
  readonly tr?: TranslateFn
  readonly renderPrompt?: RenderPromptFn
}): string {
  const { cwd, backendId, step, locale } = opts
  const backendText = backendId
    ? `${formatBackendLabel(backendId, locale)} (${backendId})`
    : (locale === 'zh' ? '未配置' : 'Not configured')

  if (locale === 'zh') {
    const lines = [
      `请聚焦诊断并修复这一项环境检查异常：${step.title} (${step.id})`,
      `- 工作区：${cwd}`,
      `- 当前后端：${backendText}`,
      `- 当前状态：${step.status}`,
    ]
    if (step.detail) lines.push(`- 异常详情：${step.detail}`)
    if (step.hint) lines.push(`- 修复建议：${step.hint}`)
    lines.push('请先核对原因，再直接执行或给出最小化的修复步骤。')
    return lines.join('\n')
  }

  const lines = [
    `Please diagnose and fix this specific environment check issue: ${step.title} (${step.id})`,
    `- Workspace: ${cwd}`,
    `- Active backend: ${backendText}`,
    `- Status: ${step.status}`,
  ]
  if (step.detail) lines.push(`- Detail: ${step.detail}`)
  if (step.hint) lines.push(`- Hint: ${step.hint}`)
  lines.push('Please verify the root cause and apply or provide the minimal fix.')
  return lines.join('\n')
}
