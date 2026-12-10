/**
 * src/web/shared/safe-markdown.ts —— 跨页签通用 Markdown 解析与安全 React 元素渲染内核
 *
 * 设计契约与安全防线：
 *   1. 纯 TypeScript + `React.createElement` 实现，不依赖任何 feature 目录或 `node:*`，
 *      可被任务板详情/评论、探索地图 V2 详情/评论与双语技能阅读器同源复用；
 *   2. 严禁 `dangerouslySetInnerHTML` 或原生 HTML 拼接；
 *   3. 外链严格白名单 `/^https?:/i`（传入 `onOpenExternalUrl` 时拦截点击交由宿主 `openExternal` 打开），
 *      图片仅允许 `/^https:/i`，其它协议回落纯文本防 XSS；
 *   4. 支持连续 `>` 引用块（维护者原话）、窄栏横向滚动代码块（`.ms-md-pre`）、
 *      缩进嵌套有序/无序列表与只读任务清单（`- [ ]` / `- [x]`）；
 *   5. 通过可选 `inlineHooks` 供双语技能阅读器注入 `/<skill-name>` 交叉引用解析，避免解析逻辑分叉。
 */

import * as React from 'react'

export interface MarkdownHeading {
  readonly level: 2 | 3
  readonly text: string
  readonly id: string
  readonly index: number
}

export interface SafeMarkdownInlineHooks {
  /** 行内反引号代码段命中业务扩展时返回自定义元素；返回 null 则走默认行内代码渲染。 */
  readonly resolveCodeAtom?: (code: string, inLink: boolean, nextKey: () => string) => React.ReactNode | null
  /** 在外链解析完成之后、强调语法解析之前，对非链接内文本做额外原子替换（例如技能交叉引用）。 */
  readonly transformAfterLinks?: (
    text: string,
    mark: (node: React.ReactNode) => string,
    nextKey: () => string,
  ) => string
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

interface FlatListItem {
  readonly indent: number
  readonly ordered: boolean
  readonly task: string | null
  readonly text: string
}

interface ListNode {
  readonly task: string | null
  readonly text: string
  kids: ListBlock[] | null
}

interface ListBlock {
  readonly ordered: boolean
  readonly items: ListNode[]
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
 * 纯函数提取 Markdown 正文中的 H2 / H3 目录大纲（跳过 ``` 围栏代码块）。
 */
export function extractMarkdownHeadings(
  md: string | null | undefined,
  idPrefix = 'ms-md-h',
): MarkdownHeading[] {
  const lines = String(md ?? '').split(/\r?\n/)
  const out: MarkdownHeading[] = []
  let inFence = false

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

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

function matchListLine(line: string): FlatListItem | null {
  const indentMatch = /^( *)/.exec(line)
  const indent = indentMatch ? indentMatch[1].length : 0
  const rest = line.slice(indent)

  const taskMatch = /^[-*+]\s+\[([ xX])\]\s+(.+)$/.exec(rest)
  if (taskMatch) {
    return { indent, ordered: false, task: taskMatch[1], text: taskMatch[2] }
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

  const renderInline = (text: string, inLink: boolean, sharedAtoms?: React.ReactNode[]): React.ReactNode[] => {
    const atoms: React.ReactNode[] = sharedAtoms ?? []
    const mark = (node: React.ReactNode): string => {
      atoms.push(node)
      return `\u0002A${atoms.length - 1}\u0002`
    }

    const expandAtoms = (nodes: React.ReactNode[]): React.ReactNode[] => {
      const out: React.ReactNode[] = []
      for (const node of nodes) {
        if (typeof node !== 'string') {
          out.push(node)
          continue
        }
        const tokenRe = /\u0002A(\d+)\u0002/g
        let last = 0
        let m: RegExpExecArray | null
        while ((m = tokenRe.exec(node)) !== null) {
          if (m.index > last) out.push(node.slice(last, m.index))
          const atom = atoms[parseInt(m[1], 10)]
          if (atom !== undefined) out.push(atom)
          last = m.index + m[0].length
        }
        if (last < node.length) out.push(node.slice(last))
      }
      return out
    }

    const findClosingDelimiter = (src: string, ch: string, from: number, need: number): number => {
      let i = from
      while (i < src.length) {
        if (src[i] !== ch) {
          i += 1
          continue
        }
        let run = 1
        while (i + run < src.length && src[i + run] === ch) run += 1
        const fits = need === 1 ? run === 1 : run >= need
        if (fits) {
          if (ch === '_') {
            const after = i + run < src.length ? src[i + run] : ' '
            if (/[A-Za-z0-9]/.test(after)) {
              i += run
              continue
            }
          }
          return i
        }
        i += run
      }
      return -1
    }

    const parseEmphasis = (src: string): React.ReactNode[] => {
      const out: React.ReactNode[] = []
      let i = 0
      while (i < src.length) {
        const ch = src[i]
        if (ch !== '*' && ch !== '_' && ch !== '~') {
          let j = i
          while (j < src.length && src[j] !== '*' && src[j] !== '_' && src[j] !== '~') j += 1
          out.push(src.slice(i, j))
          i = j
          continue
        }

        let run = 1
        while (i + run < src.length && src[i + run] === ch) run += 1
        const need = ch === '~' ? 2 : run >= 2 ? 2 : 1
        if (ch === '~' && run < 2) {
          out.push(src.slice(i, i + run))
          i += run
          continue
        }
        if (ch === '_') {
          const prev = i > 0 ? src[i - 1] : ' '
          if (/[A-Za-z0-9]/.test(prev)) {
            out.push(src.slice(i, i + 1))
            i += 1
            continue
          }
        }

        const openEnd = i + need
        const closeAt = findClosingDelimiter(src, ch, openEnd, need)
        if (closeAt < 0) {
          out.push(src.slice(i, openEnd))
          i = openEnd
          continue
        }

        const kids = expandAtoms(parseEmphasis(src.slice(openEnd, closeAt)))
        if (ch === '~') {
          out.push(h('del', { key: nextKey() }, kids))
        } else if (need === 2) {
          out.push(h('strong', { key: nextKey() }, kids))
        } else {
          out.push(h('em', { key: nextKey() }, kids))
        }
        i = closeAt + need
      }
      return out
    }

    let rest = String(text ?? '')

    // 1. 行内代码跨度优先抽成原子，避免星号与路径被误拆
    rest = rest.replace(/`([^`]+)`/g, (_all, code: string) => {
      if (inlineHooks?.resolveCodeAtom) {
        const custom = inlineHooks.resolveCodeAtom(code, inLink, nextKey)
        if (custom !== null) return mark(custom)
      }
      return mark(h('code', { key: nextKey(), className: 'ms-md-inline-code' }, code))
    })

    // 2. 反斜杠转义字符
    rest = rest.replace(/\\([*_`~\[\]()#!>\\])/g, (_all, ch: string) => mark(ch))

    // 3. 安全图片（仅允许 https://）
    rest = rest.replace(
      /!\[([^\]]*)\]\(\s*([^\s)]+)(?:\s+["']([^"']*)["'])?\s*\)/g,
      (_all, alt: string, url: string) => {
        if (!/^https:/i.test(url)) return alt || ''
        return mark(
          h('img', {
            key: nextKey(),
            src: url,
            alt: alt || 'Image',
            loading: 'lazy',
            className: 'ms-md-img',
          }),
        )
      },
    )

    // 4. 外链（仅允许 http:// 或 https://；其它协议回落纯文本标签防 XSS）
    rest = rest.replace(/\[([^\]]+)\]\(([^\s)]+)\)/g, (_all, label: string, url: string) => {
      if (!/^https?:/i.test(url)) return label
      const linkProps: Record<string, unknown> = {
        key: nextKey(),
        href: url,
        target: '_blank',
        rel: 'noreferrer',
        className: 'ms-md-ext-link',
      }
      if (typeof onOpenExternalUrl === 'function') {
        linkProps.onClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
          e.preventDefault()
          onOpenExternalUrl(url)
        }
      }
      return mark(h('a', linkProps, renderInline(label, true, atoms)))
    })

    // 5. 可选业务行内扩展（例如双语技能交叉引用）
    if (!inLink && inlineHooks?.transformAfterLinks) {
      rest = inlineHooks.transformAfterLinks(rest, mark, nextKey)
    }

    return expandAtoms(parseEmphasis(rest))
  }

  const renderListSequence = (seq: ReadonlyArray<ListBlock>): React.ReactElement[] =>
    seq.map((block) => {
      const tag = block.ordered ? 'ol' : 'ul'
      return h(
        tag,
        { key: nextKey(), className: block.ordered ? 'ms-md-ol' : 'ms-md-ul' },
        block.items.map((item, idx) => {
          const kids = item.kids && item.kids.length > 0 ? renderListSequence(item.kids) : null
          if (item.task !== null) {
            return h(
              'li',
              { key: idx, className: 'ms-md-task-li' },
              h('label', { className: 'ms-md-task' }, [
                h('input', {
                  key: 'cb',
                  type: 'checkbox',
                  checked: item.task === 'x' || item.task === 'X',
                  readOnly: true,
                  disabled: true,
                }),
                h('span', { key: 'tx' }, renderInline(item.text, false)),
                kids ? h('span', { key: 'kd' }, kids) : null,
              ]),
            )
          }
          return h('li', { key: idx }, [
            h('span', { key: 'tx' }, renderInline(item.text, false)),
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

    // 围栏代码块（窄栏横向滚动不撑破容器）
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push(
        h(
          'pre',
          { key: nextKey(), className: 'ms-md-pre' },
          h('code', null, codeLines.join('\n')),
        ),
      )
      continue
    }

    // 标题（H1–H6，其中 H2/H3 绑定与 extractMarkdownHeadings 一致的 id 与 data-heading-idx）
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const rawLevel = headingMatch[1].length
      const level = Math.min(rawLevel, 3) as 1 | 2 | 3
      const tag = `h${level}` as 'h1' | 'h2' | 'h3'
      const props: Record<string, unknown> = {
        key: nextKey(),
        className: `ms-md-h${level}`,
      }
      if (rawLevel === 2 || rawLevel === 3) {
        const meta = headings[headingCursor]
        if (meta) {
          props.id = meta.id
          props['data-heading-idx'] = meta.index
          headingCursor += 1
        }
      }
      blocks.push(h(tag, props, renderInline(headingMatch[2], false)))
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
        quoteNodes.push(...renderInline(qm[1], false))
        i += 1
      }
      blocks.push(h('blockquote', { key: nextKey(), className: 'ms-md-quote' }, quoteNodes))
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
      const { lists } = buildNestedLists(flat, 0, flat[0].indent)
      blocks.push(...renderListSequence(lists))
      continue
    }

    if (trimmed === '') {
      i += 1
      continue
    }

    // 普通段落（合并连续非空普通文本行）
    const paraLines: string[] = []
    while (i < lines.length) {
      const cur = lines[i]
      const curTrim = cur.trim()
      if (
        curTrim === ''
        || curTrim.startsWith('```')
        || /^(#{1,6})\s+/.test(curTrim)
        || /^---+$/.test(curTrim)
        || /^\*\*\*+$/.test(curTrim)
        || /^>\s?/.test(curTrim)
        || matchListLine(cur) !== null
      ) {
        break
      }
      paraLines.push(cur)
      i += 1
    }
    blocks.push(
      h('p', { key: nextKey(), className: 'ms-md-p' }, renderInline(paraLines.join(' '), false)),
    )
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
