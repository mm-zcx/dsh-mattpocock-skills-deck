// src/server/services/error-sanitize.ts —— 服务端面向前端的凭证脱敏、路径剥离与中文人话错误映射。
// 约定：仅用于收敛对外错误文案与诊断输出，保留契约层机器可读的稳定 error.code，不吞掉内部原因分类。

const CJK_RE = /[\u4e00-\u9fff]/
const BARE_CODE_RE = /^[a-zA-Z0-9_.:-]+$/
const JS_ERROR_PREFIX_RE = /^(?:(?:Type|Reference|Range|Syntax|URI|Eval|Aggregate|System)?Error|DOMException|AssertionError)\s*:/i
const STACK_FRAME_RE = /(?:\r?\n\s*at\s+|\s+at\s+(?:async\s+)?[\w.$<>[\]]+\s*\([^)]*:\d+:\d+\))/

const HEADER_SECRET_RE = /((?:authorization|proxy-authorization|x-antigravity-csrf-token|x-sidecar-token|cookie|set-cookie)\s*[:=]\s*)(?:(?:Bearer|Basic|Token)\s+)?[^\s"',;\r\n]+/gi
const STANDALONE_AUTH_RE = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi
const KNOWN_TOKEN_PREFIX_RE = /\b(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[baprs]|sk)[-_][A-Za-z0-9_-]{8,}/gi
const KV_SECRET_RE = /(["']?(?:access[-_]?token|refresh[-_]?token|csrf[-_]?token|auth[-_]?token|api[-_]?key|x-api-key|private[-_]?key|client[-_]?secret|secret|password|passwd|credential|authorization|cookie|token)["']?\s*[:=]\s*["']?)([^"',;\s&}\]]+)/gi
const URL_BASIC_AUTH_RE = /(https?:\/\/[^/\s:@]+:)[^/\s@]+(@)/gi
const HEX_64_TOKEN_RE = /\b[0-9a-f]{64}\b/gi
const CTRL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/g

const WIN_DRIVE_PATH_RE = /[A-Za-z]:[\\/][^\s"'`,;)[\]\r\n<>|]+/g
const UNC_PATH_RE = /\\\\[A-Za-z0-9_.-]+\\[^\s"'`,;)[\]\r\n<>|]+/g
const UNIX_ABS_PATH_RE = /(^|[\s(:="'\[])(\/(?:Users|home|tmp|var|etc|opt|usr|root|mnt|Volumes|private)\/[^\s"'`,;)[\]\r\n<>|]+)/g

const HUMAN_ERROR_RULES: ReadonlyArray<{ readonly pattern: RegExp; readonly message: string }> = [
  { pattern: /\bENOENT\b|no such file or directory/i, message: '未找到所需的文件或目录' },
  { pattern: /\b(?:EACCES|EPERM)\b|permission denied/i, message: '当前没有足够的权限访问目标资源' },
  { pattern: /\b(?:EBUSY|SQLITE_BUSY)\b|database is locked/i, message: '目标文件或本地数据正被占用，请稍后重试' },
  { pattern: /\bENOSPC\b|no space left/i, message: '磁盘空间不足，无法完成写入' },
  { pattern: /\bEISDIR\b/i, message: '目标位置是目录而非文件' },
  { pattern: /\bENOTDIR\b/i, message: '目标路径的父级不是目录' },
  { pattern: /\bSQLITE_CORRUPT\b|database disk image is malformed/i, message: '本地快照库文件可能已损坏，请检查诊断信息' },
  { pattern: /node:sqlite|\bERR_MODULE_NOT_FOUND\b/i, message: '当前运行环境缺少内置组件，请确认 Node.js 或宿主版本' },
  { pattern: /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH)\b|fetch failed/i, message: '连接目标服务失败，请检查网络或服务状态后重试' },
  { pattern: /\bETIMEDOUT\b|AbortError|timed?\s*out|backend-timeout|^timeout$/i, message: '操作超时，请稍后重试' },
  { pattern: /Unexpected token|JSON\.parse|not valid JSON/i, message: '返回的数据格式异常，无法解析' },
  { pattern: /^(?:no-backend|backend_unselected|not-picked|no-record-for-none)$/i, message: '当前工作区尚未选定工单后端' },
  { pattern: /^(?:unknown-backend)$/i, message: '所选工单后端不可用或未注册' },
  { pattern: /^(?:no-picker)$/i, message: '当前运行环境不支持系统目录选择器' },
  { pattern: /^(?:write-session-failed)$/i, message: '无法建立可写后端会话，请检查登录状态与权限' },
  { pattern: /^(?:library-corrupt|library_corrupt)$/i, message: '本地快照库暂时无法读取，请稍后重试' },
  { pattern: /^(?:library-not-wired|library_not_wired)$/i, message: '本地快照库尚未就绪，请稍后重试' },
  { pattern: /^(?:unsupported|backend-unsupported|backend_unsupported)$/i, message: '当前后端不支持此操作' },
  { pattern: /^(?:rate-limit|rate_limited|gate-defer|ai-tool-refused)$/i, message: '请求过于频繁或触发限流，请稍后重试' },
  { pattern: /^(?:auth|auth_required|no-permit|permission|unauthorized|forbidden)$/i, message: '鉴权失败或缺少访问权限，请检查授权状态' },
  { pattern: /^(?:conflict|multi-match|version-newer)$/i, message: '数据存在冲突或版本已过期，请刷新后重试' },
  { pattern: /^(?:readonly)$/i, message: '当前工作区处于只读模式，无法执行写操作' },
  { pattern: /^(?:not-found|no-dir|absent|missing)$/i, message: '未找到目标数据或目录' },
  { pattern: /^(?:invalid|bad-args|bad-arg|bad-shape|parse|invalid_input)$/i, message: '请求参数格式不正确，请检查后重试' },
  { pattern: /^(?:runtime-sqlite-unavailable|runtime_unavailable)$/i, message: '当前运行环境暂不可用，请稍后重试' },
]

/**
 * 遮蔽文本中可能出现的可重放凭据（Authorization 头、Bearer/Basic、常见平台令牌前缀、
 * 键值形式敏感字段、URL 基础认证口令与 64 位十六进制内部 IPC 令牌）。
 */
export function redactReplayableSecrets(raw: string, extraSecret?: string): string {
  if (!raw) return ''
  let text = extraSecret ? raw.split(extraSecret).join('[REDACTED]') : raw
  text = text.replace(URL_BASIC_AUTH_RE, '$1[REDACTED]$2')
  text = text.replace(HEADER_SECRET_RE, '$1[REDACTED]')
  text = text.replace(STANDALONE_AUTH_RE, '[REDACTED]')
  text = text.replace(KNOWN_TOKEN_PREFIX_RE, '[REDACTED]')
  text = text.replace(KV_SECRET_RE, '$1[REDACTED]')
  text = text.replace(HEX_64_TOKEN_RE, '[REDACTED]')
  return text
}

/** 剥离文本中的本机绝对路径与 UNC 路径，防止泄露用户目录与磁盘拓扑。 */
export function stripSensitivePaths(raw: string): string {
  if (!raw) return ''
  return raw
    .replace(UNC_PATH_RE, '[本地路径]')
    .replace(WIN_DRIVE_PATH_RE, '[本地路径]')
    .replace(UNIX_ABS_PATH_RE, '$1[本地路径]')
}

/** 截断多行或内联堆栈片段，仅保留首段摘要。 */
export function stripStackTrace(raw: string): string {
  if (!raw) return ''
  const idx = raw.search(STACK_FRAME_RE)
  const head = idx >= 0 ? raw.slice(0, idx) : raw
  return head.split(/\r?\n/)[0]?.trim() ?? ''
}

/**
 * 将原始宿主/底层错误文本归一为可直接展示给用户的中文人话。
 * 反例防护：不透出英文堆栈、本机绝对路径、裸错误码（如 ENOENT / no-backend）或任何凭证原文。
 */
export function humanizeErrorMessage(
  raw: unknown,
  fallbackMessage: string,
  extraSecret?: string,
): string {
  const safeFallback = fallbackMessage.trim() || '操作未能完成，请稍后重试'
  const rawStr = typeof raw === 'string'
    ? raw
    : (raw instanceof Error ? raw.message : '')
  if (!rawStr || !rawStr.trim()) return safeFallback

  const redacted = redactReplayableSecrets(rawStr, extraSecret)
  const firstLine = stripStackTrace(redacted)
  if (!firstLine) return safeFallback

  for (const rule of HUMAN_ERROR_RULES) {
    if (rule.pattern.test(firstLine)) {
      return rule.message
    }
  }

  const noPaths = stripSensitivePaths(firstLine).trim()
  if (!noPaths) return safeFallback

  // 检查是否包含原始中文语义时必须剔除占位符“[本地路径]”，避免纯英文路径异常被占位符误判为中文。
  const textWithoutPlaceholders = noPaths.replaceAll('[本地路径]', '').replaceAll('[REDACTED]', '')
  if (!CJK_RE.test(textWithoutPlaceholders)) {
    if (BARE_CODE_RE.test(noPaths) || JS_ERROR_PREFIX_RE.test(noPaths)) {
      return safeFallback
    }
    return safeFallback
  }

  const cleaned = noPaths.replace(CTRL_CHAR_RE, '').replace(/\s+/g, ' ').trim()
  return cleaned.length > 240 ? `${cleaned.slice(0, 240)}…` : cleaned
}

/** 诊断详情专用：仅遮蔽凭证、剥离控制字符与截断堆栈，适合在日志记录时保留排查线索。 */
export function sanitizeDiagnosticErrorLine(raw: unknown, extraSecret?: string): string {
  const rawStr = typeof raw === 'string'
    ? raw
    : (raw instanceof Error ? raw.message : String(raw ?? ''))
  const firstLine = stripStackTrace(redactReplayableSecrets(rawStr, extraSecret))
    .replace(CTRL_CHAR_RE, '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
  return firstLine.length > 240 ? `${firstLine.slice(0, 240)}…` : firstLine
}
