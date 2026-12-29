// src/server/services/log-export-guard.ts —— 诊断日志批量字段脱敏与导出文件大小上限守卫。
// 约定：导出与入站批量日志都必须经过字节上限保护与可重放凭证脱敏，避免超大日志文件拖爆内存或令牌落盘。

import * as fsp from 'node:fs/promises'
import * as path from 'node:path'

import { redactReplayableSecrets } from './error-sanitize.js'

/** 单次导出的总字节上限（5 MiB），超过时仅截取最新尾部并附加截断说明。 */
export const MAX_LOG_EXPORT_BYTES = 5 * 1024 * 1024

/** 读取单份现有导出/日志文件的安全字节上限（2 MiB），避免整文件读入堆内存引发 OOM。 */
export const MAX_SINGLE_LOG_FILE_BYTES = 2 * 1024 * 1024

/** 单次日志批量写入允许的最大条目数。 */
export const MAX_LOG_BATCH_ENTRIES = 500

const ALLOWED_LOG_LEVELS = new Set(['debug', 'info', 'warn', 'error'])
const SENSITIVE_KEY_RE = /(?:token|secret|password|passwd|authorization|cookie|credential|api[-_]?key|private[-_]?key|csrf)/i

export interface SanitizedBatchEntry {
  level: string
  event: string
  fields: Record<string, unknown>
}

/** 校验并脱敏前端上报的批量日志条目，超过单批上限时返回额外丢弃数。 */
export function sanitizeLogBatchEntries(
  rawEntries: unknown[],
): { ok: true; entries: SanitizedBatchEntry[]; overflowDropped: number } | { ok: false; message: string } {
  const capped = rawEntries.slice(0, MAX_LOG_BATCH_ENTRIES)
  const overflowDropped = Math.max(0, rawEntries.length - capped.length)
  const entries: SanitizedBatchEntry[] = []

  for (const item of capped) {
    if (!isPlainObj(item) || typeof item.event !== 'string' || item.event.trim().length === 0) {
      return { ok: false, message: 'entries 中每条日志必须包含非空字符串 event' }
    }
    const rawLevel = typeof item.level === 'string' ? item.level.trim().toLowerCase() : 'info'
    const level = ALLOWED_LOG_LEVELS.has(rawLevel) ? rawLevel : 'info'
    entries.push({
      level,
      event: redactReplayableSecrets(item.event.trim()).slice(0, 128),
      fields: sanitizeLogFields(item.fields),
    })
  }

  return { ok: true, entries, overflowDropped }
}

function isPlainObj(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** 递归脱敏单条日志字段值，限制嵌套深度、数组长度与字符串长度。 */
export function sanitizeLogScalar(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'boolean' || typeof value === 'number') {
    return typeof value === 'number' && !Number.isFinite(value) ? null : value
  }
  if (typeof value === 'string') {
    const redacted = redactReplayableSecrets(value)
    return redacted.length > 512 ? `${redacted.slice(0, 512)}…` : redacted
  }
  if (depth >= 2) return '[Object]'
  if (Array.isArray(value)) {
    return value.slice(0, 32).map((item) => sanitizeLogScalar(item, depth + 1))
  }
  if (isPlainObj(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]'
      } else {
        out[k] = sanitizeLogScalar(v, depth + 1)
      }
    }
    return out
  }
  return redactReplayableSecrets(String(value)).slice(0, 256)
}

/** 脱敏日志条目附带的 fields 对象，确保任何敏感键名或内嵌令牌均被遮蔽。 */
export function sanitizeLogFields(rawFields: unknown): Record<string, unknown> {
  if (!isPlainObj(rawFields)) return {}
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(rawFields)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]'
    } else {
      out[k] = sanitizeLogScalar(v, 0)
    }
  }
  return out
}

/**
 * 仅从文件尾部读取至多 maxBytes 字节，杜绝超大单文件整份读入内存导致 OOM。
 * 返回值中的 truncated 表示原始文件是否超出上限并已丢弃更早内容。
 */
export async function readBoundedUtf8Tail(
  filePath: string,
  maxBytes: number,
): Promise<{ text: string; originalBytes: number; truncated: boolean }> {
  const safeMax = Math.max(1024, Math.floor(maxBytes))
  const handle = await fsp.open(filePath, 'r')
  try {
    const stat = await handle.stat()
    const originalBytes = stat.size
    if (originalBytes <= safeMax) {
      const buf = Buffer.alloc(originalBytes)
      if (originalBytes > 0) {
        await handle.read(buf, 0, originalBytes, 0)
      }
      return { text: buf.toString('utf8'), originalBytes, truncated: false }
    }

    const startOffset = originalBytes - safeMax
    const buf = Buffer.alloc(safeMax)
    const { bytesRead } = await handle.read(buf, 0, safeMax, startOffset)
    const slice = buf.subarray(0, bytesRead)
    let rawText = slice.toString('utf8')
    // 从文件中间起读时丢弃第一截不完整行，避免产出半个 JSON 或残缺多字节字符。
    const firstNewline = rawText.indexOf('\n')
    if (firstNewline >= 0 && firstNewline < rawText.length - 1) {
      rawText = rawText.slice(firstNewline + 1)
    }
    return { text: rawText, originalBytes, truncated: true }
  } finally {
    await handle.close()
  }
}

/** 对导出文本执行字节上限截断与逐行凭证脱敏，确保产物安全可分享。 */
export function sanitizeExportPayload(
  rawText: string,
  opts: { maxBytes?: number; sourceBytes?: number; alreadyTruncated?: boolean } = {},
): { text: string; truncated: boolean; sizeBytes: number } {
  const maxBytes = Math.max(1024, Math.floor(opts.maxBytes ?? MAX_LOG_EXPORT_BYTES))
  const sourceBytes = opts.sourceBytes ?? Buffer.byteLength(rawText, 'utf8')
  let truncated = opts.alreadyTruncated === true
  let working = rawText

  if (Buffer.byteLength(working, 'utf8') > maxBytes) {
    truncated = true
    const buf = Buffer.from(working, 'utf8')
    const tail = buf.subarray(Math.max(0, buf.length - maxBytes))
    let sliced = tail.toString('utf8')
    const firstNl = sliced.indexOf('\n')
    if (firstNl >= 0 && firstNl < sliced.length - 1) {
      sliced = sliced.slice(firstNl + 1)
    }
    working = sliced
  }

  const sanitizedLines = working
    .split(/\r?\n/)
    .map((line) => redactReplayableSecrets(line))
  let body = sanitizedLines.join('\n')

  if (truncated) {
    const notice = `# [注意] 原始诊断日志共 ${sourceBytes} 字节，超出单次导出上限（${maxBytes} 字节），已仅保留最新尾部内容并完成凭据脱敏。\n`
    body = `${notice}${body}`
  }

  return {
    text: body,
    truncated,
    sizeBytes: Buffer.byteLength(body, 'utf8'),
  }
}

/**
 * 校验并清洗上游 handleLogExport 已落盘的导出文件：
 * 若文件超限或包含可重放凭据，立即写出脱敏且截断后的安全副本，绝不将超限原文直接交给用户。
 */
export async function finalizeExportedLogFile(
  exportedPath: string,
  logDir: string,
  opts: { maxBytes?: number; singleFileMaxBytes?: number } = {},
): Promise<{ exportPath: string; sizeBytes: number }> {
  const maxBytes = opts.maxBytes ?? MAX_LOG_EXPORT_BYTES
  const singleFileMaxBytes = opts.singleFileMaxBytes ?? MAX_SINGLE_LOG_FILE_BYTES
  const effectiveMax = Math.min(maxBytes, singleFileMaxBytes)
  const bounded = await readBoundedUtf8Tail(exportedPath, effectiveMax)
  const sanitized = sanitizeExportPayload(bounded.text, {
    maxBytes: effectiveMax,
    sourceBytes: bounded.originalBytes,
    alreadyTruncated: bounded.truncated,
  })

  if (bounded.truncated || sanitized.text !== bounded.text) {
    await fsp.mkdir(logDir, { recursive: true })
    const safePath = path.join(logDir, `sidecar-diagnostic-export-${Date.now()}.txt`)
    await fsp.writeFile(safePath, sanitized.text, 'utf8')
    const stat = await fsp.stat(safePath)
    return { exportPath: safePath, sizeBytes: stat.size }
  }

  return { exportPath: exportedPath, sizeBytes: bounded.originalBytes }
}
