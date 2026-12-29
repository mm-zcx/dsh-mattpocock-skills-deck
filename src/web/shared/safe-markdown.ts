/**
 * src/web/shared/safe-markdown.ts —— 跨页签通用 Markdown 解析与安全 React 元素渲染内核
 *
 * 设计契约与安全防线：
 *   1. 纯 TypeScript + `React.createElement` 实现，不依赖任何 feature 目录或 `node:*`，
 *      可被任务板详情/评论、探索地图 V2 详情/评论与双语技能阅读器同源复用；
 *   2. 严禁 `dangerouslySetInnerHTML` 或原生 HTML 拼接；
 *   3. 行内解析与协议防护收口在 `safe-markdown-inline.ts`（拦截 `javascript:`/`data:`/`vbscript:` 等危险协议），
 *      块级结构收口在 `safe-markdown-blocks.ts`（围栏代码块、嵌套列表、任务清单与 GFM 表格）；
 *   4. 通过可选 `inlineHooks` 供双语技能阅读器注入 `/<skill-name>` 交叉引用解析，避免解析逻辑分叉。
 */

import * as React from 'react'

import {
  buildTopLevelLists,
  isFenceClose,
  matchFenceOpen,
  matchListLine,
  parseTableBlock,
  type FlatListItem,
  type ListBlock,
  type TableAlignment,
} from './safe-markdown-blocks.js'
import {
  renderMarkdownInline,
  sanitizeMarkdownUrl,
  type SafeMarkdownInlineHooks,
} from './safe-markdown-inline.js'

export { sanitizeMarkdownUrl, type SafeMarkdownInlineHooks }

export interface MarkdownHeading {
  readonly level: 2 | 3
  readonly text: string
  readonly id: string
  readonly index: number
}

export interface RenderSafeMarkdownOptions {
  readonly md: string
  readonly className?: string
  readonly testId?: string
  readonly dataLang?: string
  readonly headingIdPrefix?: string
  readonly onOpenExternalUrl?: (url: string) => void
  readonly inlineHooks?: SafeMarkdownInlineHooks
}

export interface SafeMarkdownProps {
  readonly md: string
  readonly className?: string
  readonly testId?: string
  readonly dataLang?: string
  readonly headingIdPrefix?: string
  readonly onOpenExternalUrl?: (url: string) => void
  readonly inlineHooks?: SafeMarkdownInlineHooks
}

const TABLE_WRAP_STYLE: React.CSSProperties = {
  maxWidth: '100%',
  overflowX: 'auto',
}

const TABLE_STYLE: React.CSSProperties = {
  borderCollapse: 'collapse',
  width: '100%',
  fontSize: 'var(--ms-text-xs)',
}

const TABLE_CELL_BASE_STYLE: React.CSSProperties = {
  border: '1px solid var(--ms-border)',
  padding: 'var(--ms-space-4) var(--ms-space-6)',
  verticalAlign: 'top',
}

const TABLE_HEADER_CELL_BASE_STYLE: React.CSSProperties = {
  ...TABLE_CELL_BASE_STYLE,
  background: 'var(--ms-muted)',
  fontWeight: 600,
}

function getTableCellStyle(base: React.CSSProperties, align: TableAlignment): React.CSSProperties {
  return align ? { ...base, textAlign: align } : { ...base, textAlign: 'left' }
}

function stripHeadingFormatting(raw: string): string {
  return raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/(\*\*|__|~~|\*|_|`)/g, '')
    .trim()
}

function makeHeadingId(prefix: string, index: number, text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return slug ? `${prefix}-${index}-${slug}` : `${prefix}-${index}`
}

/**
 * 纯函数提取 Markdown 正文中的 H2 / H3 目录大纲（跳过 ``` 与 ~~~ 围栏代码块）。
 */
export function extractMarkdownHeadings(
  md: string | null | undefined,
  idPrefix = 'ms-md-h',
): MarkdownHeading[] {
  const lines = String(md ?? '').split(/\r?\n/)
  const out: MarkdownHeading[] = []
  let activeFence: ReturnType<typeof matchFenceOpen> = null

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (activeFence) {
      if (isFenceClose(trimmed, activeFence)) activeFence = null
      continue
    }
    const opened = matchFenceOpen(trimmed)
    if (opened) {
      activeFence = opened
      continue
    }

    const match = /^(#{2,3})\s+(.+)$/.exec(trimmed)
    if (!match) continue
    const level = match[1].length as 2 | 3
    const text = stripHeadingFormatting(match[2])
    if (!text) continue
    const index = out.length
    out.push({
      level,
      text,
      id: makeHeadingId(idPrefix, index, text),
      index,
    })
  }

  return out
}

/**
 * 将通用 Markdown 安全渲染为纯 React 元素树（严禁 `dangerouslySetInnerHTML`）。
 */
export function renderSafeMarkdown({
  md,
  className,
  testId,
  dataLang,
  headingIdPrefix = 'ms-md-h',
  onOpenExternalUrl,
  inlineHooks,
}: RenderSafeMarkdownOptions): React.ReactElement {
  const h = React.createElement
  let keySeq = 0
  const nextKey = (): string => {
    keySeq += 1
    return `msd-md-${keySeq}`
  }

  const renderInline = (text: string): React.ReactNode[] =>
    renderMarkdownInline({ text, inLink: false, nextKey, onOpenExternalUrl, inlineHooks })

  const renderListSequence = (seq: ReadonlyArray<ListBlock>): React.ReactElement[] =>
    seq.map((block) => {
      const tag = block.ordered ? 'ol' : 'ul'
      return h(
        tag,
        { key: nextKey(), className: block.ordered ? 'ms-md-ol' : 'ms-md-ul' },
        block.items.map((item, idx) => {
          const kids = item.kids && item.kids.length > 0 ? renderListSequence(item.kids) : null
          if (item.task !== null) {
            const checked = item.task === 'x' || item.task === 'X'
            // 嵌套子列表置于 <label> 外侧，保持合法 HTML 结构并避免行内 flex 横向挤压。
            return h('li', { key: idx, className: 'ms-md-task-li' }, [
              h('label', { key: 'lbl', className: 'ms-md-task' }, [
                h('input', {
                  key: 'cb',
                  type: 'checkbox',
                  checked,
                  readOnly: true,
                  disabled: true,
                  'data-task-checked': checked ? 'true' : 'false',
                }),
                h('span', { key: 'tx' }, renderInline(item.text)),
              ]),
              ...(kids ?? []),
            ])
          }
          return h('li', { key: idx }, [
            h('span', { key: 'tx' }, renderInline(item.text)),
            ...(kids ?? []),
          ])
        }),
      )
    })

  const headings = extractMarkdownHeadings(md, headingIdPrefix)
  let headingCursor = 0

  const lines = String(md ?? '').split(/\r?\n/)
  const blocks: React.ReactElement[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()

    // 围栏代码块（支持 ``` 与 ~~~，且严格匹配闭合字符与长度）
    const fence = matchFenceOpen(trimmed)
    if (fence) {
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !isFenceClose(lines[i].trim(), fence)) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      const preKey = nextKey()
      const preProps: Record<string, unknown> = { className: 'ms-md-pre' }
      const codeProps: Record<string, unknown> = {}
      if (fence.lang) {
        preProps['data-code-lang'] = fence.lang
        codeProps.className = `language-${fence.lang}`
        codeProps['data-lang'] = fence.lang
        blocks.push(
          h(
            'div',
            { key: preKey, className: 'ms-md-code-wrap', 'data-lang': fence.lang },
            [
              h(
                'div',
                { key: 'head', className: 'ms-md-code-head' },
                h('span', { className: 'ms-md-code-lang' }, fence.lang),
              ),
              h('pre', { key: 'pre', ...preProps }, h('code', codeProps, codeLines.join('\n'))),
            ],
          ),
        )
      } else {
        blocks.push(h('pre', { key: preKey, ...preProps }, h('code', codeProps, codeLines.join('\n'))))
      }
      continue
    }

    // 标题（H1–H6，其中 H2/H3 绑定与 extractMarkdownHeadings 一致的 id 与 data-heading-idx）
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const rawLevel = headingMatch[1].length
      const level = Math.min(rawLevel, 3) as 1 | 2 | 3
      const tag = `h${level}` as 'h1' | 'h2' | 'h3'
      const props: Record<string, unknown> = { key: nextKey(), className: `ms-md-h${level}` }
      if (rawLevel === 2 || rawLevel === 3) {
        const meta = headings[headingCursor]
        if (meta) {
          props.id = meta.id
          props['data-heading-idx'] = meta.index
          headingCursor += 1
        }
      }
      blocks.push(h(tag, props, renderInline(headingMatch[2])))
      i += 1
      continue
    }

    // 分割线
    if (/^---+$/.test(trimmed) || /^\*\*\*+$/.test(trimmed)) {
      blocks.push(h('hr', { key: nextKey(), className: 'ms-md-hr' }))
      i += 1
      continue
    }

    // 连续引用块（含维护者原话多行引用）
    if (/^>\s?/.test(trimmed)) {
      const quoteNodes: React.ReactNode[] = []
      while (i < lines.length) {
        const qm = /^>\s?(.*)$/.exec(lines[i].trim())
        if (!qm) break
        if (quoteNodes.length > 0) quoteNodes.push(h('br', { key: nextKey() }))
        quoteNodes.push(...renderInline(qm[1]))
        i += 1
      }
      blocks.push(h('blockquote', { key: nextKey(), className: 'ms-md-quote' }, quoteNodes))
      continue
    }

    // GFM 表格（窄侧栏下外层容器横向滚动，不撑破正文）
    const table = parseTableBlock(lines, i)
    if (table) {
      blocks.push(
        h(
          'div',
          { key: nextKey(), className: 'ms-md-table-wrap', style: TABLE_WRAP_STYLE },
          h('table', { className: 'ms-md-table', style: TABLE_STYLE }, [
            h(
              'thead',
              { key: 'thead' },
              h(
                'tr',
                null,
                table.headers.map((cell, colIdx) =>
                  h(
                    'th',
                    {
                      key: colIdx,
                      style: getTableCellStyle(TABLE_HEADER_CELL_BASE_STYLE, table.alignments[colIdx] ?? null),
                    },
                    renderInline(cell),
                  ),
                ),
              ),
            ),
            table.rows.length > 0
              ? h(
                'tbody',
                { key: 'tbody' },
                table.rows.map((row, rowIdx) =>
                  h(
                    'tr',
                    { key: rowIdx },
                    row.map((cell, colIdx) =>
                      h(
                        'td',
                        {
                          key: colIdx,
                          style: getTableCellStyle(TABLE_CELL_BASE_STYLE, table.alignments[colIdx] ?? null),
                        },
                        renderInline(cell),
                      ),
                    ),
                  ),
                ),
              )
              : null,
          ]),
        ),
      )
      i = table.nextIndex
      continue
    }

    // 列表（含缩进嵌套与只读任务清单）
    if (matchListLine(line)) {
      const flat: FlatListItem[] = []
      while (i < lines.length) {
        const parsed = matchListLine(lines[i])
        if (!parsed) break
        flat.push(parsed)
        i += 1
      }
      blocks.push(...renderListSequence(buildTopLevelLists(flat)))
      continue
    }

    if (trimmed === '') {
      i += 1
      continue
    }

    // 普通段落（合并连续非空普通文本行；遇到表格起始行立即断开）
    const paraLines: string[] = []
    while (i < lines.length) {
      const cur = lines[i]
      const curTrim = cur.trim()
      if (
        curTrim === ''
        || matchFenceOpen(curTrim) !== null
        || /^(#{1,6})\s+/.test(curTrim)
        || /^---+$/.test(curTrim)
        || /^\*\*\*+$/.test(curTrim)
        || /^>\s?/.test(curTrim)
        || matchListLine(cur) !== null
        || parseTableBlock(lines, i) !== null
      ) {
        break
      }
      paraLines.push(cur)
      i += 1
    }
    blocks.push(h('p', { key: nextKey(), className: 'ms-md-p' }, renderInline(paraLines.join(' '))))
  }

  const rootProps: Record<string, unknown> = {
    className: className ? `ms-md ${className}` : 'ms-md',
  }
  if (testId) rootProps['data-testid'] = testId
  if (dataLang) rootProps['data-lang'] = dataLang

  return h('div', rootProps, blocks)
}

/**
 * 声明式安全 Markdown 渲染组件，供工单详情、评论区与技能阅读器复用。
 */
export function SafeMarkdown(props: SafeMarkdownProps): React.ReactElement {
  return React.useMemo(
    () => renderSafeMarkdown(props),
    [
      props.md,
      props.className,
      props.testId,
      props.dataLang,
      props.headingIdPrefix,
      props.onOpenExternalUrl,
      props.inlineHooks,
    ],
  )
}
