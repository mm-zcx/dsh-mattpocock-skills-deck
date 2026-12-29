/**
 * src/web/features/checks/checks-diagnostics-summary.ts —— 检查页健康条比例、快照读数芯片与完整诊断摘要构建
 *
 * 约定：
 *   1. 严格运行在浏览器侧，零 Node 内置模块、零服务端/领域实现导入；
 *   2. 仅使用可剥离的 TypeScript 语法（不使用 enum 或构造函数参数属性）；
 *   3. 诊断摘要与错误详情统一经过 redactCredentialPreview 脱敏，严防凭证原文进入剪贴板。
 */

import type { ChecksSnapshotStats } from '../../../shared/api-contract/index.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import {
  formatBackendLabel,
  redactCredentialPreview,
  type CheckStepView,
} from './checks-model.js'

export interface SnapshotStatChip {
  readonly testId: string
  readonly text: string
  readonly toneClass?: string
}

export interface ChecksHealthBreakdown {
  readonly pass: number
  readonly warn: number
  readonly fail: number
  readonly total: number
  readonly passPct: number
  readonly warnPct: number
  readonly failPct: number
}

const STORAGE_LABELS: Readonly<Record<string, readonly [string, string]>> = {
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

/** 将本地快照库读数格式化为可读双语状态芯片，缺省或非法字段自动省略。 */
export function buildSnapshotStatChips(
  stats: ChecksSnapshotStats | null,
  locale: LocaleCode,
): ReadonlyArray<SnapshotStatChip> {
  if (!stats) return []
  const isZh = locale === 'zh'
  const chips: SnapshotStatChip[] = []
  if (typeof stats.bytes === 'number' && Number.isFinite(stats.bytes) && stats.bytes >= 0) {
    const b = Math.floor(stats.bytes)
    const size = b < 1024
      ? (isZh ? `${b} 字节` : `${b} B`)
      : b < 1048576
        ? `${(b / 1024).toFixed(1)} KB`
        : `${(b / 1048576).toFixed(2)} MB`
    chips.push({ testId: 'snapshot-stat-bytes', text: isZh ? `大小：${size}` : `Size: ${size}` })
  }
  if (typeof stats.issueRows === 'number' && Number.isFinite(stats.issueRows) && stats.issueRows >= 0) {
    chips.push({
      testId: 'snapshot-stat-rows',
      text: isZh ? `任务数：${Math.floor(stats.issueRows)} 条` : `Tasks: ${Math.floor(stats.issueRows)}`,
    })
  }
  if (stats.mode === 'writable' || stats.mode === 'readonly') {
    const ro = stats.mode === 'readonly'
    chips.push({
      testId: 'snapshot-stat-mode',
      text: isZh ? `读写模式：${ro ? '只读' : '可读写'}` : `Mode: ${ro ? 'Read-only' : 'Read-write'}`,
      toneClass: ro ? 'is-triage' : 'is-ready',
    })
  }
  if (typeof stats.storageKind === 'string' && stats.storageKind.trim() && stats.storageKind !== 'unknown') {
    const pair = STORAGE_LABELS[stats.storageKind.trim().toLowerCase()] ?? ['其他存储', 'Other storage']
    chips.push({
      testId: 'snapshot-stat-storage',
      text: isZh ? `存储类型：${pair[0]}` : `Storage: ${pair[1]}`,
    })
  }
  return chips
}

function roundPct(part: number, total: number): number {
  return Math.max(0, Math.min(100, Math.round((part / total) * 10000) / 100))
}

/** 汇总检查步骤的通过 / 警告（待处理）/ 失败计数与精确合计 100% 的百分比宽度。 */
export function computeChecksHealthBreakdown(
  steps: ReadonlyArray<CheckStepView>,
): ChecksHealthBreakdown {
  let pass = 0
  let warn = 0
  let fail = 0
  for (const step of steps) {
    if (step.tone === 'pass') pass += 1
    else if (step.tone === 'fail') fail += 1
    else warn += 1
  }
  const total = pass + warn + fail
  if (total === 0) {
    return { pass: 0, warn: 0, fail: 0, total: 0, passPct: 0, warnPct: 0, failPct: 0 }
  }
  let passPct = pass > 0 ? roundPct(pass, total) : 0
  let warnPct = warn > 0 ? roundPct(warn, total) : 0
  let failPct = fail > 0 ? roundPct(fail, total) : 0
  // 将四舍五入残差归入最后一个非零分段，避免比例条出现 100.01% 溢出或留白。
  const residual = Math.round((100 - (passPct + warnPct + failPct)) * 100) / 100
  if (residual !== 0) {
    if (fail > 0) failPct = Math.max(0, Math.round((failPct + residual) * 100) / 100)
    else if (warn > 0) warnPct = Math.max(0, Math.round((warnPct + residual) * 100) / 100)
    else passPct = Math.max(0, Math.round((passPct + residual) * 100) / 100)
  }
  return { pass, warn, fail, total, passPct, warnPct, failPct }
}

/** 构建已脱敏凭据的完整 Markdown 诊断摘要，供一键复制与排障分享。 */
export function buildFullDiagnosticReport(opts: {
  readonly cwd: string
  readonly backendId: string | null
  readonly steps: ReadonlyArray<CheckStepView>
  readonly snapshotStats: ChecksSnapshotStats | null
  readonly locale: LocaleCode
}): string {
  const { cwd, backendId, steps, snapshotStats, locale } = opts
  const isZh = locale === 'zh'
  const breakdown = computeChecksHealthBreakdown(steps)
  const safeCwd = redactCredentialPreview(cwd)
  const backendText = backendId
    ? `${formatBackendLabel(backendId, locale)} (${backendId})`
    : (isZh ? '未配置' : 'Not configured')

  const issueSteps = [
    ...steps.filter((s) => s.tone === 'fail'),
    ...steps.filter((s) => s.tone === 'pending'),
  ]
  const issueLines = issueSteps.map((step) => {
    const tag = step.tone === 'fail' ? (isZh ? '失败' : 'fail') : (isZh ? '警告' : 'warn')
    const safeTitle = redactCredentialPreview(step.title)
    const parts = [`- [${tag}] ${safeTitle} (${step.id})`]
    if (step.detail) parts.push(`${isZh ? '详情' : 'detail'}: ${redactCredentialPreview(step.detail)}`)
    if (step.hint) parts.push(`${isZh ? '建议' : 'hint'}: ${redactCredentialPreview(step.hint)}`)
    return parts.join(' — ')
  })

  const snapshotChips = buildSnapshotStatChips(snapshotStats, locale)
  const snapshotLines = snapshotChips.length > 0
    ? snapshotChips.map((chip) => `- ${redactCredentialPreview(chip.text)}`)
    : [isZh ? '- 暂无本地快照读数' : '- No local snapshot stats available']

  if (isZh) {
    return [
      '## 环境检查诊断摘要',
      `- 工作区：${safeCwd || '未指定'}`,
      `- 当前激活后端：${backendText}`,
      `- 检查统计：总计 ${breakdown.total} 项（通过 ${breakdown.pass} / 警告 ${breakdown.warn} / 失败 ${breakdown.fail}）`,
      '',
      '### 失败与警告步骤',
      ...(issueLines.length > 0 ? issueLines : ['- 无失败或警告项']),
      '',
      '### 本地快照库状态',
      ...snapshotLines,
    ].join('\n')
  }

  return [
    '## Environment Check Diagnostic Summary',
    `- Workspace: ${safeCwd || 'Unspecified'}`,
    `- Active backend: ${backendText}`,
    `- Counts: ${breakdown.total} total (${breakdown.pass} pass / ${breakdown.warn} warn / ${breakdown.fail} fail)`,
    '',
    '### Failing and Warning Steps',
    ...(issueLines.length > 0 ? issueLines : ['- No failing or warning steps']),
    '',
    '### Local Snapshot Status',
    ...snapshotLines,
  ].join('\n')
}
