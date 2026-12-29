/**
 * src/web/features/settings/LogHealthStrip.tsx —— 诊断日志有界脱敏健康摘要条
 *
 * 约定：
 *   - 仅消费服务端已脱敏的 LogHealthSummary 计数与白名单事件名，并在前端再次做结构与事件名校验；
 *   - 当 logSummary 缺省或结构无效时返回 null，不占空白、不抛异常、不泄露任何凭据或正文；
 *   - 复用既有 Design Token 语义类（ms-chip-row / ms-pixel-chip），零裸色值、零内联样式。
 */

import * as React from 'react'

import type { LogHealthSummary } from '../../../shared/api-contract/index.js'
import type { LocaleCode } from '../../inline/shared-prefs.js'
import type { TranslateFn } from '../../shell/i18n.js'

const SAFE_EVENT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const SECRET_LIKE_EVENT_RE = /(?:^|[_.-])(gh[pousr]_|github_pat_|glpat-|sk-|akia[0-9a-z]{12,})|^[0-9a-f]{32,}$/i
const MAX_VISIBLE_TOP_EVENTS = 5

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * 校验并归一化服务端返回的 logSummary：仅保留 date、totalLines、counts、清洗后 topEvents 与 truncated。
 * 任意关键字段缺失或类型非法时返回 null，确保界面优雅省略整条且绝不渲染异常或未清洗文本。
 */
export function normalizeLogHealthSummary(raw: unknown): LogHealthSummary | null {
  if (!isPlainRecord(raw)) return null
  if (typeof raw.date !== 'string' || raw.date.trim().length === 0) return null
  if (!isNonNegativeFinite(raw.totalLines)) return null
  if (!isPlainRecord(raw.counts)) return null
  const { info, warn, error } = raw.counts
  if (!isNonNegativeFinite(info) || !isNonNegativeFinite(warn) || !isNonNegativeFinite(error)) {
    return null
  }
  if (!Array.isArray(raw.topEvents)) return null

  const topEvents: Array<{ event: string; count: number }> = []
  for (const item of raw.topEvents) {
    if (topEvents.length >= MAX_VISIBLE_TOP_EVENTS) break
    if (!isPlainRecord(item)) continue
    if (typeof item.event !== 'string') continue
    const name = item.event.trim()
    // 前端二次执行白名单与凭据特征守卫，防止脏回包或令牌特征进入界面。
    if (!SAFE_EVENT_NAME_RE.test(name) || name.includes('..') || SECRET_LIKE_EVENT_RE.test(name)) continue
    if (typeof item.count !== 'number' || !Number.isFinite(item.count) || item.count <= 0) continue
    topEvents.push({ event: name, count: Math.floor(item.count) })
  }

  return {
    date: raw.date.trim(),
    totalLines: Math.floor(raw.totalLines),
    counts: {
      info: Math.floor(info),
      warn: Math.floor(warn),
      error: Math.floor(error),
    },
    topEvents,
    ...(raw.truncated === true ? { truncated: true } : {}),
  }
}

export interface LogHealthStripProps {
  readonly locale: LocaleCode
  readonly tr: TranslateFn
  readonly summary: LogHealthSummary | null | undefined
}

export function LogHealthStrip({ locale, tr, summary: rawSummary }: LogHealthStripProps) {
  const summary = normalizeLogHealthSummary(rawSummary)
  if (!summary) return null

  const isZh = locale === 'zh'
  const issueCount = summary.counts.warn + summary.counts.error
  const isClean = issueCount === 0
  const pillTone = isClean ? 'is-ready' : (summary.counts.error > 0 ? 'is-bug' : 'is-triage')
  const totalLabel = summary.truncated
    ? (isZh ? `${summary.totalLines} 行（仅最近片段）` : `${summary.totalLines} lines (tail only)`)
    : (isZh ? `${summary.totalLines} 行` : `${summary.totalLines} lines`)

  return (
    <div
      className="ms-log-health-strip ms-chip-row ms-settings-chips"
      role="region"
      aria-label={tr('logs.healthSummaryTitle')}
      data-testid="logs-health-strip"
      data-health-state={isClean ? 'clean' : 'warn'}
      data-truncated={summary.truncated ? 'true' : undefined}
    >
      <span
        className={`ms-log-health-pill ms-pixel-chip ${pillTone}`}
        data-testid="logs-health-pill"
      >
        {isClean
          ? tr('logs.healthClean')
          : tr('logs.healthWarnCount', { count: issueCount })}
      </span>
      <span
        className="ms-log-health-chip ms-pixel-chip"
        data-testid="logs-health-total"
      >
        {totalLabel}
      </span>
      {summary.topEvents.map((item) => (
        <span
          key={item.event}
          className="ms-log-health-chip ms-pixel-chip"
          data-testid={`logs-health-event-${item.event}`}
        >
          {item.event} ×{item.count}
        </span>
      ))}
    </div>
  )
}
