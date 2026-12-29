/**
 * src/web/shared/safe-markdown-blocks.ts —— 通用安全 Markdown 块级结构解析辅助模块
 *
 * 负责围栏代码块开闭匹配（支持 ``` 与 ~~~ 及长度配对）、缩进嵌套列表与任务清单解析、
 * 以及支持转义竖线与行内代码的 GFM 表格解析，供 `safe-markdown.ts` 同源复用。
 */

export interface FenceMarker {
  readonly char: '`' | '~'
  readonly length: number
  readonly lang: string
}

export interface FlatListItem {
  readonly indent: number
  readonly ordered: boolean
  readonly task: string | null
  readonly text: string
}

export interface ListNode {
  readonly task: string | null
  readonly text: string
  kids: ListBlock[] | null
}

export interface ListBlock {
  readonly ordered: boolean
  readonly items: ListNode[]
}

export type TableAlignment = 'left' | 'center' | 'right' | null

export interface ParsedTableBlock {
  readonly headers: ReadonlyArray<string>
  readonly alignments: ReadonlyArray<TableAlignment>
  readonly rows: ReadonlyArray<ReadonlyArray<string>>
  readonly nextIndex: number
}

// 仅放行字母、数字、下划线、加号与连字符（上限 32 字符），防止畸形语言标识引发属性注入或撑破徽章头栏。
const CODE_LANG_RE = /^[a-zA-Z0-9_+-]{1,32}$/
const TABLE_SEP_CELL_RE = /^:?-{1,}:?$/

/**
 * 解析围栏代码块起始行（3 个及以上连续反引号或波浪号），并安全清洗可选语言标识。
 */
export function matchFenceOpen(trimmedLine: string): FenceMarker | null {
  const match = /^(`{3,}|~{3,})(.*)$/.exec(trimmedLine)
  if (!match) return null
  const marker = match[1]
  const char = marker[0] as '`' | '~'
  const info = match[2].trim()
  if (char === '`' && info.includes('`')) return null
  const rawLang = info.split(/\s+/)[0] ?? ''
  const lang = CODE_LANG_RE.test(rawLang) ? rawLang : ''
  return { char, length: marker.length, lang }
}

/**
 * 判定当前行是否闭合给定的围栏代码块（字符必须相同，数量不少于开围栏，且行尾仅允许空白）。
 */
export function isFenceClose(trimmedLine: string, fence: FenceMarker): boolean {
  if (!trimmedLine) return false
  let count = 0
  while (count < trimmedLine.length && trimmedLine[count] === fence.char) count += 1
  if (count < fence.length) return false
  return trimmedLine.slice(count).trim() === ''
}

/**
 * 将列表行解析为扁平项；支持空格与制表符缩进，以及带或不带正文的任务清单（`- [x]` / `- [ ]`）。
 */
export function matchListLine(line: string): FlatListItem | null {
  const indentMatch = /^([ \t]*)/.exec(line)
  const rawIndent = indentMatch ? indentMatch[1] : ''
  const indent = rawIndent.replace(/\t/g, '  ').length
  const rest = line.slice(rawIndent.length)

  const taskMatch = /^[-*+]\s+\[([ xX])\](?:\s+(.*))?$/.exec(rest)
  if (taskMatch) {
    return { indent, ordered: false, task: taskMatch[1], text: taskMatch[2] ?? '' }
  }

  const orderedMatch = /^(\d+)\.\s+(.+)$/.exec(rest)
  if (orderedMatch) {
    return { indent, ordered: true, task: null, text: orderedMatch[2] }
  }

  const bulletMatch = /^[-*+]\s+(.+)$/.exec(rest)
  if (bulletMatch) {
    return { indent, ordered: false, task: null, text: bulletMatch[1] }
  }

  return null
}

function buildNestedLists(
  flat: ReadonlyArray<FlatListItem>,
  startPos: number,
  baseIndent: number,
): { lists: ListBlock[]; next: number } {
  const lists: ListBlock[] = []
  let currentBlock: ListBlock | null = null
  let i = startPos

  while (i < flat.length && flat[i].indent >= baseIndent) {
    const item = flat[i]
    if (item.indent > baseIndent) {
      if (currentBlock && currentBlock.items.length > 0) {
        const sub = buildNestedLists(flat, i, item.indent)
        currentBlock.items[currentBlock.items.length - 1].kids = sub.lists
        i = sub.next
      } else {
        i += 1
      }
      continue
    }

    if (!currentBlock || currentBlock.ordered !== item.ordered) {
      currentBlock = { ordered: item.ordered, items: [] }
      lists.push(currentBlock)
    }
    currentBlock.items.push({ task: item.task, text: item.text, kids: null })
    i += 1
  }

  return { lists, next: i }
}

/**
 * 将连续扁平列表项构造成嵌套列表树；即使首行带缩进、后续回退到更浅层级，也不会丢项。
 */
export function buildTopLevelLists(flat: ReadonlyArray<FlatListItem>): ListBlock[] {
  if (flat.length === 0) return []
  const result: ListBlock[] = []
  let cursor = 0
  while (cursor < flat.length) {
    const sub = buildNestedLists(flat, cursor, flat[cursor].indent)
    result.push(...sub.lists)
    cursor = sub.next > cursor ? sub.next : cursor + 1
  }
  return result
}

function splitTableRow(rawLine: string): string[] {
  let line = rawLine.trim()
  if (line.startsWith('|')) line = line.slice(1)
  if (line.endsWith('|') && !line.endsWith('\\|')) line = line.slice(0, -1)

  const cells: string[] = []
  let current = ''
  let inCode = false
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch === '\\' && line[i + 1] === '|') {
      current += '|'
      i += 2
      continue
    }
    if (ch === '`') {
      inCode = !inCode
      current += ch
      i += 1
      continue
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim())
      current = ''
      i += 1
      continue
    }
    current += ch
    i += 1
  }
  cells.push(current.trim())
  return cells
}

function parseAlignment(cell: string): TableAlignment {
  const left = cell.startsWith(':')
  const right = cell.endsWith(':')
  if (left && right) return 'center'
  if (right) return 'right'
  if (left) return 'left'
  return null
}

/**
 * 尝试从指定行开始解析 GFM 表格（表头 + 分隔行 + 可选数据行）。
 * 若不符合表格语法则返回 `null`，交给普通段落处理。
 */
export function parseTableBlock(
  lines: ReadonlyArray<string>,
  startIndex: number,
): ParsedTableBlock | null {
  if (startIndex + 1 >= lines.length) return null
  const headerLine = lines[startIndex].trim()
  const sepLine = lines[startIndex + 1].trim()
  if (!headerLine.includes('|') || !sepLine.includes('|')) return null

  const headers = splitTableRow(headerLine)
  const sepCells = splitTableRow(sepLine)
  if (headers.length === 0 || sepCells.length !== headers.length) return null
  if (!sepCells.every((cell) => TABLE_SEP_CELL_RE.test(cell))) return null

  const alignments = sepCells.map(parseAlignment)
  const rows: string[][] = []
  let i = startIndex + 2

  while (i < lines.length) {
    const cur = lines[i]
    const curTrim = cur.trim()
    if (
      curTrim === ''
      || !curTrim.includes('|')
      || matchFenceOpen(curTrim) !== null
      || /^(#{1,6})\s+/.test(curTrim)
      || /^>\s?/.test(curTrim)
      || /^---+$/.test(curTrim)
      || /^\*\*\*+$/.test(curTrim)
      || matchListLine(cur) !== null
    ) {
      break
    }
    const rawCells = splitTableRow(curTrim)
    const normalized = Array.from({ length: headers.length }, (_v, idx) => rawCells[idx] ?? '')
    rows.push(normalized)
    i += 1
  }

  return { headers, alignments, rows, nextIndex: i }
}
