/**
 * src/web/shared/safe-markdown-inline.ts —— 通用安全 Markdown 行内解析与协议防护内核
 *
 * 设计契约与安全防线：
 *   1. 纯 TypeScript + `React.createElement`，不依赖任何 feature 目录或 `node:*`；
 *   2. 严格拦截 `javascript:` / `vbscript:` / `data:` / `file:` / `blob:` 等危险协议，
 *      包含大小写混淆、前导空白、控制字符、HTML 实体编码与缺少 `//` 的畸形写法；
 *   3. 支持带平衡括号的长 URL、可选链接标题、尖括号自动链接与裸 `https?://` 长 URL 换行；
 *   4. 先剥离输入中的 `\u0002` 哨兵字符，防止恶意正文伪造内部原子占位符复制元素。
 */

import * as React from 'react'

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

export interface RenderInlineOptions {
  readonly text: string
  readonly inLink: boolean
  readonly nextKey: () => string
  readonly onOpenExternalUrl?: (url: string) => void
  readonly inlineHooks?: SafeMarkdownInlineHooks
  readonly sharedAtoms?: React.ReactNode[]
  readonly sharedAtomTexts?: string[]
}

const DANGEROUS_SCHEME_RE = /^(?:javascript|vbscript|data|blob|file|about|filesystem|livescript|mocha)\s*:/i
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const SENTINEL_RE = /\u0002/g
const ENTITY_SCHEME_CHECK_RE = /&#(?:x[0-9a-f]+|\d+);?/i
const LINK_WRAP_STYLE: React.CSSProperties = { overflowWrap: 'anywhere', wordBreak: 'break-word' }

function decodeSimpleEntitiesForCheck(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);?/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&colon;/gi, ':').replace(/&tab;/gi, '\t').replace(/&newline;/gi, '\n')
}

/**
 * 校验并归一化 Markdown 中的链接或图片 URL。
 * - 外链仅允许 `http://` 或 `https://` 且必须包含有效主机名；
 * - 图片仅允许 `https://` 且必须包含有效主机名；
 * - 任何危险协议、控制字符、实体混淆或反斜杠协议混淆均返回 `null`。
 */
export function sanitizeMarkdownUrl(rawUrl: string, allowHttp: boolean): string | null {
  let candidate = String(rawUrl ?? '').trim()
  if (!candidate) return null
  if (candidate.startsWith('<') && candidate.endsWith('>')) candidate = candidate.slice(1, -1).trim()
  if (!candidate || CONTROL_CHAR_RE.test(candidate)) return null

  const normalizedCheck = decodeSimpleEntitiesForCheck(candidate).replace(/[\s\u0000-\u001f\u007f]+/g, '')
  if (DANGEROUS_SCHEME_RE.test(normalizedCheck) || ENTITY_SCHEME_CHECK_RE.test(candidate)) return null
  if (!(allowHttp ? /^https?:\/\//i : /^https:\/\//i).test(candidate) || /^https?:\\+/i.test(candidate)) return null

  try {
    const parsed = new URL(candidate)
    const protocolOk = allowHttp
      ? parsed.protocol === 'http:' || parsed.protocol === 'https:'
      : parsed.protocol === 'https:'
    return protocolOk && parsed.hostname ? candidate : null
  } catch {
    return null
  }
}

function skipHorizontalSpaces(src: string, idx: number): number {
  while (idx < src.length && (src[idx] === ' ' || src[idx] === '\t')) idx += 1
  return idx
}

function parseBalancedDestination(src: string, openParenIdx: number): { url: string; endIndex: number } | null {
  let i = skipHorizontalSpaces(src, openParenIdx + 1)
  if (i >= src.length) return null

  let url = ''
  if (src[i] === '<') {
    const closeAngle = src.indexOf('>', i + 1)
    if (closeAngle < 0) return null
    url = src.slice(i + 1, closeAngle)
    i = closeAngle + 1
  } else {
    let depth = 0
    const start = i
    while (i < src.length) {
      const ch = src[i]
      if (ch === '\\' && i + 1 < src.length) { i += 2; continue }
      if (ch === '(') depth += 1
      else if (ch === ')') { if (depth === 0) break; depth -= 1 }
      else if ((ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') && depth === 0) break
      i += 1
    }
    url = src.slice(start, i)
  }
  if (!url) return null

  i = skipHorizontalSpaces(src, i)
  if (i < src.length && (src[i] === '"' || src[i] === "'")) {
    const quote = src[i++]
    while (i < src.length && src[i] !== quote) i += src[i] === '\\' && i + 1 < src.length ? 2 : 1
    if (i >= src.length) return null
    i = skipHorizontalSpaces(src, i + 1)
  }
  return i < src.length && src[i] === ')' ? { url: url.trim(), endIndex: i } : null
}

function findMatchingBracket(src: string, openIdx: number): number {
  let depth = 1
  for (let i = openIdx + 1; i < src.length; i += 1) {
    if (src[i] === '\\' && i + 1 < src.length) { i += 1; continue }
    if (src[i] === '[') depth += 1
    else if (src[i] === ']' && (depth -= 1) === 0) return i
  }
  return -1
}

function trimTrailingUrlPunctuation(raw: string): { url: string; trailing: string } {
  let url = raw
  let trailing = ''
  while (url.length > 0) {
    const last = url[url.length - 1]
    const isUnmatchedParen = last === ')' && (url.match(/\)/g) ?? []).length > (url.match(/\(/g) ?? []).length
    if (!/[.,;:!?'"，。；：！？]/.test(last) && !isUnmatchedParen) break
    trailing = last + trailing
    url = url.slice(0, -1)
  }
  return { url, trailing }
}

function findClosingDelimiter(src: string, ch: string, from: number, need: number): number {
  let i = from
  while (i < src.length) {
    if (src[i] !== ch) { i += 1; continue }
    let run = 1
    while (i + run < src.length && src[i + run] === ch) run += 1
    if (need === 1 ? run === 1 : run >= need) {
      if (ch === '_' && /[A-Za-z0-9]/.test(i + run < src.length ? src[i + run] : ' ')) {
        i += run
        continue
      }
      return i
    }
    i += run
  }
  return -1
}

function buildSafeLinkElement(
  url: string,
  children: React.ReactNode,
  nextKey: () => string,
  onOpenExternalUrl?: (url: string) => void,
): React.ReactElement {
  const linkProps: Record<string, unknown> = {
    key: nextKey(),
    href: url,
    target: '_blank',
    rel: 'noreferrer',
    className: 'ms-md-ext-link',
    style: LINK_WRAP_STYLE,
  }
  if (typeof onOpenExternalUrl === 'function') {
    linkProps.onClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
      e.preventDefault()
      onOpenExternalUrl(url)
    }
  }
  return React.createElement('a', linkProps, children)
}

/**
 * 将单行或段落中的 Markdown 行内语法安全渲染为 React 节点数组。
 */
export function renderMarkdownInline({
  text,
  inLink,
  nextKey,
  onOpenExternalUrl,
  inlineHooks,
  sharedAtoms,
  sharedAtomTexts,
}: RenderInlineOptions): React.ReactNode[] {
  const h = React.createElement
  const atoms: React.ReactNode[] = sharedAtoms ?? []
  const atomTexts: string[] = sharedAtomTexts ?? []
  const mark = (node: React.ReactNode, plainText = ''): string => {
    atoms.push(node)
    atomTexts.push(plainText)
    return `\u0002A${atoms.length - 1}\u0002`
  }

  const resolvePlainText = (raw: string): string =>
    raw
      .replace(/\u0002A(\d+)\u0002/g, (_m, idx: string) => atomTexts[parseInt(idx, 10)] ?? '')
      .replace(SENTINEL_RE, '')
      .trim()

  const expandAtoms = (nodes: React.ReactNode[]): React.ReactNode[] => {
    const out: React.ReactNode[] = []
    for (const node of nodes) {
      if (typeof node !== 'string') { out.push(node); continue }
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
      if (ch === '~' && run < 2) { out.push(src.slice(i, i + run)); i += run; continue }
      if (ch === '_' && /[A-Za-z0-9]/.test(i > 0 ? src[i - 1] : ' ')) { out.push(src[i]); i += 1; continue }

      const openEnd = i + need
      const closeAt = findClosingDelimiter(src, ch, openEnd, need)
      if (closeAt < 0) { out.push(src.slice(i, openEnd)); i = openEnd; continue }
      const kids = expandAtoms(parseEmphasis(src.slice(openEnd, closeAt)))
      const tag = ch === '~' ? 'del' : need === 2 ? 'strong' : 'em'
      out.push(h(tag, { key: nextKey() }, kids))
      i = closeAt + need
    }
    return out
  }

  const replaceBracketConstructs = (src: string): string => {
    let out = ''
    for (let i = 0; i < src.length; ) {
      const isImage = src[i] === '!' && src[i + 1] === '['
      const openBracket = isImage ? i + 1 : src[i] === '[' ? i : -1
      const closeBracket = openBracket >= 0 ? findMatchingBracket(src, openBracket) : -1
      const dest = closeBracket >= 0 && src[closeBracket + 1] === '('
        ? parseBalancedDestination(src, closeBracket + 1)
        : null
      if (!dest) { out += src[i++]; continue }

      const label = src.slice(openBracket + 1, closeBracket)
      if (isImage) {
        const safeImg = sanitizeMarkdownUrl(dest.url, false)
        const resolvedAlt = resolvePlainText(label) || '图片'
        out += safeImg
          ? mark(h('img', { key: nextKey(), src: safeImg, alt: resolvedAlt, loading: 'lazy', className: 'ms-md-img' }), resolvedAlt)
          : label
      } else if (inLink) {
        out += label
      } else {
        const safeHref = sanitizeMarkdownUrl(dest.url, true)
        out += safeHref
          ? mark(
            buildSafeLinkElement(
              safeHref,
              renderMarkdownInline({
                text: label,
                inLink: true,
                nextKey,
                onOpenExternalUrl,
                inlineHooks,
                sharedAtoms: atoms,
                sharedAtomTexts: atomTexts,
              }),
              nextKey,
              onOpenExternalUrl,
            ),
            resolvePlainText(label),
          )
          : label
      }
      i = dest.endIndex + 1
    }
    return out
  }

  // 仅顶层入口清除输入中的 \u0002 防止伪造占位符；递归渲染链接文案时保留外层合法占位符。
  let rest = sharedAtoms ? String(text ?? '') : String(text ?? '').replace(SENTINEL_RE, '')
  rest = rest.replace(/`([^`]+)`/g, (_all, code: string) => {
    const custom = inlineHooks?.resolveCodeAtom?.(code, inLink, nextKey) ?? null
    return mark(custom ?? h('code', { key: nextKey(), className: 'ms-md-inline-code' }, code), code)
  })
  rest = rest.replace(/\\([*_`~\[\]()#!>\\|])/g, (_all, ch: string) => mark(ch, ch))
  rest = replaceBracketConstructs(rest)

  if (!inLink) {
    // 尖括号自动链接：安全协议渲染外链，危险协议仅保留纯文本。
    rest = rest.replace(/<([A-Za-z][A-Za-z0-9+.-]*:[^<>\s]+)>/g, (_all, rawUrl: string) => {
      const safeHref = sanitizeMarkdownUrl(rawUrl, true)
      return safeHref ? mark(buildSafeLinkElement(safeHref, safeHref, nextKey, onOpenExternalUrl), safeHref) : rawUrl
    })
    // 裸长 URL 自动成链并启用断词换行，避免窄侧栏横向溢出。
    rest = rest.replace(/https?:\/\/[^\s<>\u0002]+/gi, (rawMatch: string) => {
      const { url, trailing } = trimTrailingUrlPunctuation(rawMatch)
      const safeHref = sanitizeMarkdownUrl(url, true)
      return safeHref ? `${mark(buildSafeLinkElement(safeHref, safeHref, nextKey, onOpenExternalUrl), safeHref)}${trailing}` : rawMatch
    })
    if (inlineHooks?.transformAfterLinks) {
      rest = inlineHooks.transformAfterLinks(rest, mark, nextKey)
    }
  }

  return expandAtoms(parseEmphasis(rest))
}
