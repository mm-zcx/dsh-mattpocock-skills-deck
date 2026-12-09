/**
 * src/tracker/rooms/gitea/model/description-markers.ts —— 票面正文文件头标记的纯函数读写。
 *
 * Gitea 自身没有「父子票」原生字段，且部分仓库或实例可能关闭议题依赖功能，因此：
 *   1. 父子归属统一通过正文文件头的隐藏 HTML 注释 `<!-- DSH-PARENT: <父票号> -->` 表达
 *      （过渡期仍兼容读取文件头旧式 `Part of #<父票号>`，但写入时一律清理并改写为隐藏注释）；
 *   2. 阻塞关系在原生 `/dependencies` 接口不可用时回退正文成对标记：
 *      可见行 `Blocked by: #12, #13`（给人读）与隐藏机器表 `<!-- DSH-BLOCKED-BY: 12, 13 -->`（给程序读），
 *      读取时隐藏表优先于可见行。
 *
 * 口径与全仓保持一致：隐藏标记只认「第一个 Markdown 标题之前（无标题时前 10 行）」，
 * 防止正文中举例引用某段注释时被误判为真实关系。
 */

const HIDDEN_PARENT_RE = /^<!--\s*DSH-PARENT\s*:\s*(\d+)\s*-->$/
const LEGACY_PART_OF_RE = /^Part of #(\d+)\s*$/
const ANCHOR_LINE_RE = /^\s*<!--\s*DSH-IDEMPOTENCY-KEY\s*:/
const HIDDEN_BLOCKED_RE = /^<!--\s*DSH-BLOCKED-BY\s*:\s*(.*?)\s*-->$/
const VISIBLE_BLOCKED_ANY_RE = /^Blocked by:\s*.+$/m

/** 取正文的“文件头”：第一个 `#` 标题之前那一段；没有标题时只看前 10 行。 */
function headerOf(body: string): string {
  const h = /^#+\s+/m.exec(body)
  if (h && typeof h.index === 'number') return body.slice(0, h.index)
  return body.split('\n').slice(0, 10).join('\n')
}

/** 读取文件头隐藏归属标记 `<!-- DSH-PARENT: N -->`；不存在返回 `null`。 */
export function parseHiddenParent(body: unknown): string | null {
  if (typeof body !== 'string' || !body) return null
  const lines = headerOf(body).split('\n')
  for (const line of lines) {
    const m = HIDDEN_PARENT_RE.exec(line.trim())
    if (m) return m[1] as string
  }
  return null
}

/** 过渡期回退读取文件头旧式 `Part of #N` 行；不存在返回 `null`。 */
export function parseLegacyPartOf(body: unknown): string | null {
  if (typeof body !== 'string' || !body) return null
  const lines = headerOf(body).split('\n')
  for (const line of lines) {
    const m = LEGACY_PART_OF_RE.exec(line.trim())
    if (m) return m[1] as string
  }
  return null
}

function buildHiddenParentLine(mapKey: string): string {
  return `<!-- DSH-PARENT: ${mapKey} -->`
}

/**
 * 幂等重写正文的隐藏父票标记：
 *   - 传 `mapKey` 时，清理所有旧父票标记后，将新标记插入幂等锚之后、正文之前；
 *   - 传 `null` 时，删除所有父票标记行，保留其余正文不动。
 */
export function rewriteDescriptionWithHiddenParent(oldBody: string | null | undefined, mapKey: string | null): string {
  const lines = String(oldBody || '').split('\n')
  const kept: string[] = []
  for (const line of lines) {
    const t = line.trim()
    if (HIDDEN_PARENT_RE.test(t)) continue
    if (LEGACY_PART_OF_RE.test(t)) continue
    kept.push(line)
  }
  while (kept.length > 0 && kept[0].trim() === '') kept.shift()
  if (mapKey === null) return kept.join('\n')
  const line = buildHiddenParentLine(String(mapKey))
  let at = 0
  while (at < kept.length && ANCHOR_LINE_RE.test(kept[at])) at++
  kept.splice(at, 0, line)
  return kept.join('\n')
}

/** 读取文件头阻塞机器表 `<!-- DSH-BLOCKED-BY: ... -->`；无此行返回 `null`，空表返回 `[]`。 */
export function parseHiddenBlockedBy(body: unknown): string[] | null {
  if (typeof body !== 'string' || !body) return null
  const lines = headerOf(body).split('\n')
  for (const rawLine of lines) {
    const m = HIDDEN_BLOCKED_RE.exec(rawLine.trim())
    if (!m) continue
    const inner = (m[1] as string).trim()
    if (!inner) return []
    const out: string[] = []
    const seen = new Set<string>()
    for (const part of inner.split(/[\s,]+/)) {
      const key = part.replace(/^#/, '').trim()
      if (!/^\d+$/.test(key) || seen.has(key)) continue
      seen.add(key)
      out.push(key)
    }
    return out
  }
  return null
}

function buildHiddenBlockedLine(keys: string[]): string {
  return `<!-- DSH-BLOCKED-BY:${keys.length > 0 ? ' ' + keys.join(', ') : ''} -->`
}

/**
 * 成对重写正文中的阻塞标记（可见 `Blocked by:` 行 + 隐藏 `<!-- DSH-BLOCKED-BY: ... -->`）。
 * 传入空数组时清掉两处标记。
 */
export function rewriteDescriptionWithBlockedPair(oldBody: string | null | undefined, keys: string[]): string {
  const wanted: string[] = [...new Set((Array.isArray(keys) ? keys : []).map(String).filter(Boolean))]
  const body = String(oldBody || '')
  const cleared = body.split('\n').filter((line) => !HIDDEN_BLOCKED_RE.test(line.trim())).join('\n')
  if (wanted.length === 0) {
    if (!VISIBLE_BLOCKED_ANY_RE.test(cleared)) return cleared
    return cleared.replace(VISIBLE_BLOCKED_ANY_RE, '').replace(/^\n+/, '')
  }
  const visible = `Blocked by: ${wanted.map((k) => '#' + k).join(', ')}`
  const hidden = buildHiddenBlockedLine(wanted)
  if (VISIBLE_BLOCKED_ANY_RE.test(cleared)) {
    return cleared.replace(VISIBLE_BLOCKED_ANY_RE, visible + '\n' + hidden)
  }
  const lines = cleared.split('\n')
  while (lines.length > 0 && lines[0].trim() === '') lines.shift()
  let at = 0
  while (at < lines.length && (ANCHOR_LINE_RE.test(lines[at]) || HIDDEN_PARENT_RE.test(lines[at].trim()))) at++
  lines.splice(at, 0, visible, hidden)
  return lines.join('\n')
}

/** 可见 `Blocked by:` 行解析出的一条原始引用片段。 */
export interface VisibleBlockedRef {
  key: string
  title: string
}

/**
 * 读取正文第一处可见 `Blocked by:` 行；支持 `#12`、`owner/repo#12`、`https://.../issues/12` 或 `url#12`。
 * 无该行返回 `null`，空行返回 `[]`。
 */
export function parseVisibleBlockedBy(body: unknown): VisibleBlockedRef[] | null {
  if (typeof body !== 'string' || !body) return null
  const m = body.match(/^Blocked by:\s*(.+)$/m)
  if (!m) return null
  const line = (m[1] as string).trim()
  if (!line) return []
  const parts = line.split(',').map((s) => s.trim()).filter(Boolean)
  const out: VisibleBlockedRef[] = []
  const seen = new Set<string>()
  for (const p of parts) {
    const hashMatch = p.match(/#(\d+)\s*$/)
    const urlMatch = !hashMatch ? p.match(/\/issues\/(\d+)\s*$/) : null
    const key = hashMatch ? (hashMatch[1] as string) : urlMatch ? (urlMatch[1] as string) : p.replace(/^#/, '').trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push({ key: String(key), title: p })
  }
  return out
}

/** 正文阻塞回退统一入口：隐藏机器表优先，缺失时回退可见行。 */
export function parseBlockedByFallback(body: unknown): string[] | null {
  const table = parseHiddenBlockedBy(body)
  if (table !== null) return table
  const parsed = parseVisibleBlockedBy(body)
  if (parsed !== null) return parsed.map((r) => r.key)
  return null
}
