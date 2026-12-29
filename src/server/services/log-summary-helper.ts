// src/server/services/log-summary-helper.ts —— 当日诊断日志有界脱敏健康摘要读取器。
// 约定：仅通过尾部有界读取解析 level / event / ts 三项，绝不读取或回传任何正文、路径或可重放凭据原文。

import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import type { LogHealthSummary } from '../../shared/api-contract/index.js'
import { redactReplayableSecrets } from './error-sanitize.js'
import { readBoundedUtf8Tail } from './log-export-guard.js'
import { assertPathInsideRoot } from './shared.js'

/** 健康摘要单次读取的尾部字节上限（256 KiB），避免大日志文件拖慢 logs.status 或升高内存占用。 */
export const MAX_LOG_SUMMARY_TAIL_BYTES = 256 * 1024

/** 健康摘要最多返回的事件排行条数。 */
export const MAX_LOG_SUMMARY_TOP_EVENTS = 5

const SAFE_EVENT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/

export function formatLocalLogDate(now: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** 白名单清洗事件名：阻断路径分隔符、控制字符与任何可重放令牌特征，不合格直接跳过计数。 */
function sanitizeEventName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || !SAFE_EVENT_NAME_RE.test(trimmed)) return null
  if (trimmed.includes('..')) return null
  if (redactReplayableSecrets(trimmed) !== trimmed) return null
  return trimmed
}

function parseLogTimestamp(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw.trim())
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return null
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 解析有界 JSONL 文本生成脱敏健康摘要。
 * 损坏行或非对象行直接跳过；仅读取 level / event / ts，不触碰 fields / message 等正文与潜在敏感字段。
 */
export function summarizeLogJsonlText(
  text: string,
  date: string,
  opts: { truncated?: boolean; topLimit?: number } = {},
): LogHealthSummary {
  const topLimit = Math.max(1, Math.min(20, Math.floor(opts.topLimit ?? MAX_LOG_SUMMARY_TOP_EVENTS)))
  const counts = { info: 0, warn: 0, error: 0 }
  const eventCounts = new Map<string, number>()
  let totalLines = 0
  let latestWarnTs: number | undefined
  let latestErrorTs: number | undefined

  const lines = text.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line[0] !== '{') continue

    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (!isPlainRecord(parsed)) continue

    totalLines += 1
    const rawLevel = typeof parsed.level === 'string' ? parsed.level.trim().toLowerCase() : ''
    const ts = parseLogTimestamp(parsed.ts)

    if (rawLevel === 'info') {
      counts.info += 1
    } else if (rawLevel === 'warn') {
      counts.warn += 1
      if (ts !== null && (latestWarnTs === undefined || ts > latestWarnTs)) {
        latestWarnTs = ts
      }
    } else if (rawLevel === 'error') {
      counts.error += 1
      if (ts !== null && (latestErrorTs === undefined || ts > latestErrorTs)) {
        latestErrorTs = ts
      }
    }

    const eventName = sanitizeEventName(parsed.event)
    if (eventName) {
      eventCounts.set(eventName, (eventCounts.get(eventName) ?? 0) + 1)
    }
  }

  const topEvents = Array.from(eventCounts.entries())
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, topLimit)
    .map(([event, count]) => ({ event, count }))

  const summary: LogHealthSummary = {
    date,
    totalLines,
    counts,
    topEvents,
  }
  if (latestWarnTs !== undefined) summary.latestWarnTs = latestWarnTs
  if (latestErrorTs !== undefined) summary.latestErrorTs = latestErrorTs
  if (opts.truncated === true) summary.truncated = true
  return summary
}

/**
 * 读取缓存目录下当日（YYYY-MM-DD.log）诊断日志的有界脱敏摘要。
 * 优先探测 dsh-log 实际落盘目录 <cacheDir>/logs-wf，缺失时回落到 <cacheDir>/logs。
 * 文件不存在、路径越界或读取异常时静默返回 undefined，绝不阻断 logs.status。
 */
export async function readTodayLogHealthSummary(
  cacheDir: string,
  opts: { date?: string; maxBytes?: number; topLimit?: number } = {},
): Promise<LogHealthSummary | undefined> {
  try {
    const dateKey = opts.date && DATE_KEY_RE.test(opts.date) ? opts.date : formatLocalLogDate()
    const maxBytes = opts.maxBytes ?? MAX_LOG_SUMMARY_TAIL_BYTES
    const fileName = `${dateKey}.log`
    const candidates = [
      path.join(cacheDir, 'logs-wf', fileName),
      path.join(cacheDir, 'logs', fileName),
    ]

    for (const candidate of candidates) {
      const safe = assertPathInsideRoot(cacheDir, candidate)
      if (!safe.ok) continue
      try {
        const stat = await fsp.stat(safe.resolved)
        if (!stat.isFile()) continue
        const bounded = await readBoundedUtf8Tail(safe.resolved, maxBytes)
        return summarizeLogJsonlText(bounded.text, dateKey, {
          truncated: bounded.truncated,
          ...(opts.topLimit !== undefined ? { topLimit: opts.topLimit } : {}),
        })
      } catch {
        continue
      }
    }
    return undefined
  } catch {
    return undefined
  }
}
