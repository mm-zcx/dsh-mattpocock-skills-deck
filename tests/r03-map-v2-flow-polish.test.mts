/**
 * tests/r03-map-v2-flow-polish.test.mts
 *
 * R03 探索地图 V2 操作动线与卡片墙体验优化验收单测：
 *   1. 静态门禁：map-v2.css / pixel-cards.css 零裸色值、零 JS 测量循环、零跨层引用、窄侧栏（280px–360px）防溢出规则完整；
 *   2. 控制器纯函数：createDrawerSubmitGuard、resolveDrawerErrorMessage、shouldCloseDrawerOnKey、resolveCardFocusFallbackSelector；
 *   3. 组件渲染与交互：
 *      - MapContainerSelector 空态互相引导提示、title 全文与 data-container-kind；
 *      - MapProfileHeader progressbar 无障碍语义、closed/total 与百分比对齐；
 *      - TicketCardWall / MapTicketCard 双向阻塞芯片点击定位、高亮、无障碍焦点、aria-live 播报、重复点击不误熄灭、长标题/标签 title；
 *      - MapTicketDetailDrawer 编辑/关票/评论同步防重提交、失败保留草稿（标签与评论）与就近错误提示、Escape 关闭（忽略输入法与修饰键）；
 *      - MapV2Feature 打开详情后按 Escape 关闭并将焦点恢复至触发卡片按钮。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import { registerHooks } from 'node:module'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAP_V2_DIR = path.join(REPO_ROOT, 'src', 'web', 'features', 'map-v2')

// 注册测试内 .tsx 即时转译钩子，使 Node 24 可直接加载 React 19 TSX 组件。
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.endsWith('.js')
      && (specifier.startsWith('./') || specifier.startsWith('../'))
      && context.parentURL
    ) {
      try {
        const parentDir = path.dirname(fileURLToPath(context.parentURL))
        const tsxCandidate = path.resolve(parentDir, specifier.slice(0, -3) + '.tsx')
        if (fsSync.existsSync(tsxCandidate)) {
          return { url: pathToFileURL(tsxCandidate).href, shortCircuit: true }
        }
      } catch {
        // 忽略非 file: 上下文。
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.tsx')) {
      const source = fsSync.readFileSync(fileURLToPath(url), 'utf8')
      const transformed = esbuild.transformSync(source, {
        loader: 'tsx',
        jsx: 'automatic',
        format: 'esm',
        target: 'es2020',
        sourcefile: fileURLToPath(url),
      })
      return { format: 'module', source: transformed.code, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

function countEffectiveLines(content: string): number {
  const lines = content.split(/\r?\n/)
  let inBlock = false
  let count = 0
  for (const raw of lines) {
    const t = raw.trim()
    if (!t) continue
    if (inBlock) {
      if (t.includes('*/')) inBlock = false
      continue
    }
    if (t.startsWith('/*')) {
      if (!t.includes('*/')) inBlock = true
      continue
    }
    if (t.startsWith('//')) continue
    count += 1
  }
  return count
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

function listAllSourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fsSync.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listAllSourceFiles(abs))
    else if (/\.(ts|tsx|mts)$/.test(entry.name)) out.push(abs)
  }
  return out
}

// ---------------------------------------------------------------------------
// 轻量零依赖 DOM 夹具（支持 focus / scrollIntoView 追踪与键盘事件分发）
// ---------------------------------------------------------------------------

class MiniStyle {
  private readonly props = new Map<string, string>()
  setProperty(name: string, value: string | null): void {
    const k = String(name).trim().toLowerCase()
    const v = value == null ? '' : String(value).trim()
    if (!v) this.props.delete(k)
    else this.props.set(k, v)
  }
  getPropertyValue(name: string): string {
    return this.props.get(String(name).trim().toLowerCase()) ?? ''
  }
  removeProperty(name: string): string {
    const k = String(name).trim().toLowerCase()
    const prev = this.props.get(k) ?? ''
    this.props.delete(k)
    return prev
  }
  get cssText(): string {
    return Array.from(this.props.entries()).map(([k, v]) => `${k}: ${v};`).join(' ')
  }
  set cssText(val: string) {
    this.props.clear()
    for (const part of String(val || '').split(';')) {
      const idx = part.indexOf(':')
      if (idx > 0) this.setProperty(part.slice(0, idx), part.slice(idx + 1))
    }
  }
}

class MiniEvent {
  readonly type: string
  readonly bubbles: boolean
  readonly cancelable: boolean
  target: unknown = null
  currentTarget: unknown = null
  defaultPrevented = false
  propagationStopped = false
  immediateStopped = false

  constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean } = {}) {
    this.type = type
    this.bubbles = Boolean(init.bubbles)
    this.cancelable = init.cancelable !== false
  }
  preventDefault(): void { if (this.cancelable) this.defaultPrevented = true }
  stopPropagation(): void { this.propagationStopped = true }
  stopImmediatePropagation(): void { this.propagationStopped = true; this.immediateStopped = true }
}

class MiniKeyboardEvent extends MiniEvent {
  readonly key: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
  readonly isComposing: boolean

  constructor(type: string, init: Record<string, unknown> = {}) {
    super(type, { bubbles: init.bubbles !== false, cancelable: init.cancelable !== false })
    this.key = String(init.key ?? '')
    this.ctrlKey = Boolean(init.ctrlKey)
    this.metaKey = Boolean(init.metaKey)
    this.altKey = Boolean(init.altKey)
    this.shiftKey = Boolean(init.shiftKey)
    this.isComposing = Boolean(init.isComposing)
  }
}

class MiniNode {
  readonly nodeType: number
  readonly nodeName: string
  ownerDocument: MiniDocument | null
  parentNode: MiniNode | null = null
  childNodes: MiniNode[] = []
  private listeners = new Map<string, Array<{ fn: (e: MiniEvent) => void; capture: boolean }>>()

  constructor(nodeType: number, nodeName: string, doc: MiniDocument | null) {
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.ownerDocument = doc
  }

  get parentElement(): MiniElement | null {
    return this.parentNode && this.parentNode.nodeType === 1 ? (this.parentNode as MiniElement) : null
  }
  get firstChild(): MiniNode | null { return this.childNodes[0] ?? null }
  get lastChild(): MiniNode | null { return this.childNodes[this.childNodes.length - 1] ?? null }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return i >= 0 && i + 1 < this.parentNode.childNodes.length ? this.parentNode.childNodes[i + 1] : null
  }
  get isConnected(): boolean {
    let cur: MiniNode | null = this
    while (cur) {
      if (cur.nodeType === 9) return true
      cur = cur.parentNode
    }
    return false
  }
  appendChild<T extends MiniNode>(child: T): T { return this.insertBefore(child, null) }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.nodeType === 11) {
      for (const item of [...child.childNodes]) this.insertBefore(item, ref)
      return child
    }
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    if (ref) {
      const i = this.childNodes.indexOf(ref)
      if (i >= 0) this.childNodes.splice(i, 0, child)
      else this.childNodes.push(child)
    } else {
      this.childNodes.push(child)
    }
    return child
  }
  removeChild<T extends MiniNode>(child: T): T {
    const i = this.childNodes.indexOf(child)
    if (i >= 0) {
      this.childNodes.splice(i, 1)
      child.parentNode = null
    }
    return child
  }
  get textContent(): string {
    if (this.nodeType === 3 || this.nodeType === 8) return (this as unknown as { data: string }).data
    return this.childNodes.map((c) => c.textContent).join('')
  }
  set textContent(val: string) {
    for (const c of [...this.childNodes]) this.removeChild(c)
    if (val && this.ownerDocument) this.appendChild(this.ownerDocument.createTextNode(String(val)))
  }
  addEventListener(type: string, fn: (e: MiniEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const list = this.listeners.get(type) ?? []
    list.push({ fn, capture })
    this.listeners.set(type, list)
  }
  removeEventListener(type: string, fn: (e: MiniEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const list = this.listeners.get(type)
    if (!list) return
    this.listeners.set(type, list.filter((x) => !(x.fn === fn && x.capture === capture)))
  }
  dispatchEvent(event: MiniEvent): boolean {
    event.target = this
    const chain: MiniNode[] = []
    let cur: MiniNode | null = this
    while (cur) { chain.push(cur); cur = cur.parentNode }
    for (let i = chain.length - 1; i >= 0; i--) {
      if (event.propagationStopped) break
      const node = chain[i]
      event.currentTarget = node
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (entry.capture) { entry.fn.call(node, event); if (event.immediateStopped) break }
      }
    }
    for (let i = 0; i < chain.length; i++) {
      if (event.propagationStopped) break
      if (i > 0 && !event.bubbles) break
      const node = chain[i]
      event.currentTarget = node
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (!entry.capture) { entry.fn.call(node, event); if (event.immediateStopped) break }
      }
    }
    return !event.defaultPrevented
  }
}

class MiniText extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) { super(3, '#text', doc); this.data = String(data) }
  get nodeValue(): string { return this.data }
  set nodeValue(v: string) { this.data = String(v) }
}

class MiniComment extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) { super(8, '#comment', doc); this.data = String(data) }
}

function matchesSimple(el: MiniElement, part: string): boolean {
  let rest = part
  const tag = rest.match(/^[a-zA-Z0-9_-]+/)
  if (tag) {
    if (el.tagName.toLowerCase() !== tag[0].toLowerCase()) return false
    rest = rest.slice(tag[0].length)
  }
  while (rest.length > 0) {
    if (rest.startsWith('#')) {
      const m = rest.slice(1).match(/^[a-zA-Z0-9_-]+/)
      if (!m || el.id !== m[0]) return false
      rest = rest.slice(1 + m[0].length)
    } else if (rest.startsWith('.')) {
      const m = rest.slice(1).match(/^[a-zA-Z0-9_-]+/)
      if (!m || !el.classList.contains(m[0])) return false
      rest = rest.slice(1 + m[0].length)
    } else if (rest.startsWith('[')) {
      const end = rest.indexOf(']')
      if (end < 0) return false
      const expr = rest.slice(1, end)
      const eq = expr.indexOf('=')
      if (eq < 0) {
        if (!el.hasAttribute(expr.trim())) return false
      } else {
        const attr = expr.slice(0, eq).trim()
        const val = expr.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
        if (el.getAttribute(attr) !== val) return false
      }
      rest = rest.slice(end + 1)
    } else {
      return false
    }
  }
  return true
}

function matchesSelector(el: MiniElement, selector: string): boolean {
  const parts = selector.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0 || !matchesSimple(el, parts[parts.length - 1])) return false
  let cur: MiniElement | null = el.parentElement
  for (let i = parts.length - 2; i >= 0; i--) {
    while (cur && !matchesSimple(cur, parts[i])) cur = cur.parentElement
    if (!cur) return false
    cur = cur.parentElement
  }
  return true
}

class MiniElement extends MiniNode {
  readonly tagName: string
  readonly attributes = new Map<string, string>()
  readonly style = new MiniStyle()
  scrollTop = 0
  focusCalls = 0
  scrollIntoViewCalls = 0

  constructor(tagName: string, doc: MiniDocument) {
    super(1, tagName.toUpperCase(), doc)
    this.tagName = tagName.toUpperCase()
  }
  get id(): string { return this.attributes.get('id') ?? '' }
  set id(v: string) { this.setAttribute('id', v) }
  get className(): string { return this.attributes.get('class') ?? '' }
  set className(v: string) { this.setAttribute('class', v) }
  get disabled(): boolean { return this.hasAttribute('disabled') }
  set disabled(v: boolean) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled') }
  get tabIndex(): number { return Number(this.attributes.get('tabindex') ?? -1) }
  set tabIndex(v: number) { this.setAttribute('tabindex', String(v)) }
  get classList() {
    const read = () => this.className.split(/\s+/).filter(Boolean)
    return {
      contains: (c: string) => read().includes(c),
      add: (...cs: string[]) => {
        const s = new Set(read())
        for (const c of cs) if (c) s.add(c)
        this.className = Array.from(s).join(' ')
      },
      remove: (...cs: string[]) => {
        const rm = new Set(cs)
        this.className = read().filter((c) => !rm.has(c)).join(' ')
      },
    }
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(String(name).toLowerCase(), String(value))
  }
  getAttribute(name: string): string | null { return this.attributes.get(String(name).toLowerCase()) ?? null }
  hasAttribute(name: string): boolean { return this.attributes.has(String(name).toLowerCase()) }
  removeAttribute(name: string): void { this.attributes.delete(String(name).toLowerCase()) }
  closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this
    while (cur) {
      if (matchesSelector(cur, selector)) return cur
      cur = cur.parentElement
    }
    return null
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = []
    const visit = (n: MiniNode): void => {
      for (const c of n.childNodes) {
        if (c instanceof MiniElement) {
          if (matchesSelector(c, selector)) out.push(c)
          visit(c)
        }
      }
    }
    visit(this)
    return out
  }
  querySelector(selector: string): MiniElement | null { return this.querySelectorAll(selector)[0] ?? null }
  click(): void {
    if (this.disabled) return
    this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }))
  }
  focus(): void {
    this.focusCalls += 1
    if (this.ownerDocument) this.ownerDocument.activeElement = this
  }
  scrollIntoView(): void {
    this.scrollIntoViewCalls += 1
  }
}

class MiniInputElement extends MiniElement {
  private _value = ''
  readOnly = false
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
  get type(): string { return this.getAttribute('type') || 'text' }
  set type(v: string) { this.setAttribute('type', v) }
}

class MiniTextAreaElement extends MiniElement {
  private _value = ''
  readOnly = false
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
}

class MiniSelectElement extends MiniElement {
  private _value = ''
  get options(): MiniElement[] { return this.querySelectorAll('option') }
  get value(): string {
    const sel = this.options.find((o) => o.hasAttribute('selected'))
    if (sel) return sel.getAttribute('value') ?? sel.textContent
    return this._value || (this.options[0]?.getAttribute('value') ?? '')
  }
  set value(v: string) {
    this._value = v == null ? '' : String(v)
    for (const o of this.options) {
      if ((o.getAttribute('value') ?? o.textContent) === this._value) o.setAttribute('selected', 'selected')
      else o.removeAttribute('selected')
    }
  }
}

class MiniOptionElement extends MiniElement {
  get value(): string { return this.getAttribute('value') ?? this.textContent }
  set value(v: string) { this.setAttribute('value', String(v)) }
  get selected(): boolean { return this.hasAttribute('selected') }
  set selected(v: boolean) { if (v) this.setAttribute('selected', 'selected'); else this.removeAttribute('selected') }
}

class MiniDocumentFragment extends MiniNode {
  constructor(doc: MiniDocument) { super(11, '#document-fragment', doc) }
}

class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement
  readonly head: MiniElement
  readonly body: MiniElement
  readonly defaultView: MiniWindow
  activeElement: MiniElement | null = null
  oninput: unknown = null
  onchange: unknown = null
  constructor(win: MiniWindow) {
    super(9, '#document', null)
    this.ownerDocument = this
    this.defaultView = win
    this.documentElement = new MiniElement('html', this)
    this.head = new MiniElement('head', this)
    this.body = new MiniElement('body', this)
    this.activeElement = this.body
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
  }
  createElement(tag: string): MiniElement {
    const lower = tag.toLowerCase()
    if (lower === 'input') return new MiniInputElement(lower, this)
    if (lower === 'textarea') return new MiniTextAreaElement(lower, this)
    if (lower === 'select') return new MiniSelectElement(lower, this)
    if (lower === 'option') return new MiniOptionElement(lower, this)
    return new MiniElement(lower, this)
  }
  createElementNS(_ns: string, tag: string): MiniElement { return this.createElement(tag) }
  createTextNode(d: string): MiniText { return new MiniText(d, this) }
  createComment(d: string): MiniComment { return new MiniComment(d, this) }
  createDocumentFragment(): MiniDocumentFragment { return new MiniDocumentFragment(this) }
  getElementById(id: string): MiniElement | null { return this.documentElement.querySelector(`#${id}`) }
  querySelector(s: string): MiniElement | null { return this.documentElement.querySelector(s) }
  querySelectorAll(s: string): MiniElement[] { return this.documentElement.querySelectorAll(s) }
}

class MiniHTMLIFrameElement extends MiniElement {}

class MiniWindow {
  readonly document: MiniDocument
  HTMLIFrameElement = MiniHTMLIFrameElement
  private readonly listeners = new Map<string, Array<(e: MiniEvent) => void>>()
  constructor() {
    this.document = new MiniDocument(this)
  }
  addEventListener(type: string, fn: (e: MiniEvent) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }
  removeEventListener(type: string, fn: (e: MiniEvent) => void): void {
    const list = this.listeners.get(type)
    if (!list) return
    this.listeners.set(type, list.filter((x) => x !== fn))
  }
  dispatchEvent(event: MiniEvent): boolean {
    event.target = event.target ?? this.document.body
    for (const fn of [...(this.listeners.get(event.type) ?? [])]) {
      fn(event)
      if (event.immediateStopped) break
    }
    return !event.defaultPrevented
  }
}

function installDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const keys = [
    'window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'HTMLIFrameElement',
    'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLOptionElement',
    'Event', 'KeyboardEvent', 'IS_REACT_ACT_ENVIRONMENT',
  ]
  const prev = new Map<string, PropertyDescriptor | undefined>()
  for (const k of keys) prev.set(k, Object.getOwnPropertyDescriptor(g, k))
  const set = (k: string, v: unknown) => Object.defineProperty(g, k, { configurable: true, writable: true, value: v })
  set('window', win)
  set('document', win.document)
  set('Node', MiniNode)
  set('Element', MiniElement)
  set('HTMLElement', MiniElement)
  set('SVGElement', MiniElement)
  set('HTMLIFrameElement', MiniHTMLIFrameElement)
  set('HTMLInputElement', MiniInputElement)
  set('HTMLTextAreaElement', MiniTextAreaElement)
  set('HTMLSelectElement', MiniSelectElement)
  set('HTMLOptionElement', MiniOptionElement)
  set('Event', MiniEvent)
  set('KeyboardEvent', MiniKeyboardEvent)
  set('IS_REACT_ACT_ENVIRONMENT', true)
  return () => {
    for (const [k, desc] of prev.entries()) {
      if (desc) Object.defineProperty(g, k, desc)
      else delete g[k]
    }
  }
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0))
}

async function setControlValue(
  el: MiniElement,
  nextVal: string,
  act: (cb: () => Promise<void> | void) => Promise<void>,
): Promise<void> {
  await act(async () => {
    const proto = el instanceof MiniTextAreaElement ? MiniTextAreaElement.prototype : MiniInputElement.prototype
    const desc = Object.getOwnPropertyDescriptor(proto, 'value')
    if (desc?.set) desc.set.call(el, nextVal)
    else (el as MiniInputElement).value = nextVal
    el.dispatchEvent(new MiniEvent('input', { bubbles: true }))
    el.dispatchEvent(new MiniEvent('change', { bubbles: true }))
  })
}

const restoreBoot = installDom(new MiniWindow())
const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
restoreBoot()

const webMod = await import('../src/web/index.js')
const ctrlMod = await import('../src/web/features/map-v2/map-v2-controller.js')
const { MapContainerSelector } = await import('../src/web/features/map-v2/MapContainerSelector.js')
const { MapProfileHeader } = await import('../src/web/features/map-v2/MapProfileHeader.js')
const { TicketCardWall } = await import('../src/web/features/map-v2/TicketCardWall.js')
const { MapTicketDetailDrawer } = await import('../src/web/features/map-v2/MapTicketDetailDrawer.js')
const { MapV2Feature } = await import('../src/web/features/map-v2/index.js')
const { mapDetailPageModelOf } = await import('../src/web/features/map-v2/model/index.js')

const zhTranslator = webMod.createTranslator('zh')

describe('R03 探索地图 V2 操作动线与卡片墙体验优化', () => {
  it('静态门禁：样式零裸色值、零 JS 测量循环、窄侧栏防溢出规则与组件行数预算', () => {
    const mapCss = fsSync.readFileSync(path.join(REPO_ROOT, 'src', 'web', 'styles', 'map-v2.css'), 'utf8')
    const cardCss = fsSync.readFileSync(path.join(REPO_ROOT, 'src', 'web', 'styles', 'pixel-cards.css'), 'utf8')

    for (const [label, raw] of [['map-v2.css', mapCss], ['pixel-cards.css', cardCss]] as const) {
      const codeOnly = stripComments(raw)
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(codeOnly), false, `${label} 不得包含裸十六进制色值`)
      assert.equal(/\brgba?\s*\(/i.test(codeOnly), false, `${label} 不得包含裸 rgb/rgba 色值`)
      assert.equal(/\bhsla?\s*\(/i.test(codeOnly), false, `${label} 不得包含裸 hsl/hsla 色值`)
      assert.ok(countEffectiveLines(raw) <= 350, `${label} 有效行数应 ≤ 350`)
    }

    assert.equal(mapCss.includes('overflow-x: clip'), true, 'map-v2.css 应声明 overflow-x: clip 避免水平溢出')
    assert.equal(mapCss.includes('max-width: 360px'), true, 'map-v2.css 应覆盖 ≤360px 窄侧栏容器查询')
    assert.equal(mapCss.includes('-webkit-line-clamp: 2'), true, '卡片长标题应合理两行截断')
    assert.equal(mapCss.includes('prefers-reduced-motion: reduce'), true, '过渡动画应尊重减少动态效果偏好')

    for (const rel of ['MapContainerSelector.tsx', 'MapProfileHeader.tsx', 'MapTicketCard.tsx', 'TicketCardWall.tsx']) {
      const eff = countEffectiveLines(fsSync.readFileSync(path.join(MAP_V2_DIR, rel), 'utf8'))
      assert.ok(eff <= 350, `${rel} 有效行数应 ≤ 350，实得 ${eff}`)
    }

    for (const abs of listAllSourceFiles(MAP_V2_DIR)) {
      const codeOnly = stripComments(fsSync.readFileSync(abs, 'utf8'))
      assert.equal(/\bgetBoundingClientRect\b|\boffsetHeight\b|\boffsetWidth\b|\bclientWidth\b|\bclientHeight\b/.test(codeOnly), false)
      assert.equal(/from\s+['"]node:|src\/server\/|src\/client\//.test(codeOnly), false)
    }
  })

  it('控制器纯函数：同步防重锁、失败提示兜底、Escape 判据与焦点兜底选择器', () => {
    const guard = ctrlMod.createDrawerSubmitGuard()
    assert.equal(guard.tryEnter('patch'), true)
    assert.equal(guard.tryEnter('patch'), false, '同一操作在未释放前不得二次进入')
    assert.equal(guard.isBusy('patch'), true)
    assert.equal(guard.tryEnter('comment'), true, '不同类型操作锁应彼此隔离')
    guard.leave('patch')
    assert.equal(guard.tryEnter('patch'), true)
    guard.reset()
    assert.equal(guard.isBusy('comment'), false)

    assert.equal(ctrlMod.resolveDrawerErrorMessage('网络超时', 'comment', 'zh'), '网络超时')
    assert.equal(ctrlMod.resolveDrawerErrorMessage('', 'comment', 'zh').includes('草稿'), true)
    assert.equal(ctrlMod.resolveDrawerErrorMessage('', 'label', 'zh').includes('输入'), true)
    assert.equal(ctrlMod.resolveDrawerErrorMessage('', 'patch', 'en').length > 0, true)

    assert.equal(ctrlMod.shouldCloseDrawerOnKey({ key: 'Escape' }), true)
    assert.equal(ctrlMod.shouldCloseDrawerOnKey({ key: 'Escape', isComposing: true }), false)
    assert.equal(ctrlMod.shouldCloseDrawerOnKey({ key: 'Escape', ctrlKey: true }), false)
    assert.equal(ctrlMod.shouldCloseDrawerOnKey({ key: 'Escape', defaultPrevented: true }), false)
    assert.equal(ctrlMod.shouldCloseDrawerOnKey({ key: 'Enter' }), false)

    assert.equal(ctrlMod.resolveCardFocusFallbackSelector('42', false), '[data-testid="map-v2-card-open-42"]')
    assert.equal(ctrlMod.resolveCardFocusFallbackSelector('42', true), '[data-testid="map-v2-container-archive-btn"]')
  })

  it('MapContainerSelector 与 MapProfileHeader：空态引导文案、选中 title 与进度读数对齐', async () => {
    const win = new MiniWindow()
    const restore = installDom(win)
    const rootEl = win.document.createElement('div')
    win.document.body.appendChild(rootEl)
    const root = ReactDOMClient.createRoot(rootEl as unknown as HTMLElement)
    try {
      await React.act(async () => {
        root.render(React.createElement(MapContainerSelector, {
          containers: [],
          activeCount: 0,
          archivedCount: 3,
          archiveMode: 'active',
          selectedId: null,
          locale: 'zh',
          tr: zhTranslator.tr,
          refreshing: false,
          onChangeArchiveMode: () => {},
          onSelectContainer: () => {},
          onRefresh: () => {},
        }))
      })
      const selEmpty = rootEl.querySelector('[data-testid="map-v2-selector"]') as MiniSelectElement
      assert.equal(selEmpty.disabled, true)
      assert.equal(selEmpty.options[0]?.textContent.includes('3 个已归档'), true)
      assert.equal(rootEl.querySelector('[data-testid="map-v2-selector-bar"]')?.getAttribute('data-has-selection'), '0')

      const sampleModel = mapDetailPageModelOf({
        map: { type: 'map', key: '1', number: 1, title: '超长探索地图标题'.repeat(10), destination: '交付清晰动线' },
        bucket: {
          mode: 'real',
          items: [
            { key: '11', number: 11, title: '已关闭票', state: 'CLOSED' },
            { key: '12', number: 12, title: '开放票', state: 'OPEN', labels: ['wayfinder:task'] },
          ],
        },
        cardIdPrefix: 'r03',
        effortId: 'demo',
        actionOf: (r) => ctrlMod.sourceActionOfRow(r),
        textOf: (k, p) => zhTranslator.tr(k, p),
      })

      await React.act(async () => {
        root.render(React.createElement(MapProfileHeader, {
          profile: sampleModel.profile,
          counts: sampleModel.counts,
          feed: sampleModel.feed,
          locale: 'zh',
          tr: zhTranslator.tr,
          liveSyncing: false,
          feedErrorMessage: '',
          feedPartial: false,
          feedSource: 'live',
          containerActionLabel: '推进地图',
          hasSourceUrl: false,
          onRetry: () => {},
          onOpenContainerArchive: () => {},
          onOpenContainerSource: () => {},
          onTriggerContainerAction: () => {},
        }))
      })
      const bar = rootEl.querySelector('[data-testid="map-v2-progress-track"]')
      assert.equal(bar?.getAttribute('role'), 'progressbar')
      assert.equal(bar?.getAttribute('aria-valuenow'), '50')
      assert.equal(rootEl.querySelector('[data-testid="map-v2-progress-ratio"]')?.textContent, '1/2')
      assert.equal(rootEl.querySelector('[data-testid="map-v2-progress-percent"]')?.textContent, '50%')
      assert.equal(rootEl.querySelector('[data-testid="map-v2-profile-title"]')?.getAttribute('title'), sampleModel.profile.title)
    } finally {
      await React.act(async () => { root.unmount() })
      restore()
    }
  })

  it('TicketCardWall 与 MapTicketCard：双向阻塞芯片定位、高亮、无障碍焦点、重复点击与长标题 title', async () => {
    const win = new MiniWindow()
    const restore = installDom(win)
    const rootEl = win.document.createElement('div')
    win.document.body.appendChild(rootEl)
    const root = ReactDOMClient.createRoot(rootEl as unknown as HTMLElement)
    try {
      const longTitle1 = '阻塞源超级无敌长标题用于验证窄侧栏下的两行截断与 title 可读性'.repeat(2)
      const longTitle2 = '被阻塞工单超级无敌长标题用于验证双向芯片点击跳转定位反馈'.repeat(2)
      const model = mapDetailPageModelOf({
        map: { type: 'map', key: '9', number: 9, title: '依赖测试图', destination: '' },
        bucket: {
          mode: 'real',
          items: [
            { key: '1', number: 1, title: longTitle1, state: 'OPEN', labels: ['wayfinder:research'] },
            { key: '2', number: 2, title: longTitle2, state: 'OPEN', labels: ['wayfinder:task'], blockedBy: [1] },
            {
              key: '3',
              number: 3,
              title: '跨容器阻塞票',
              state: 'OPEN',
              labels: ['wayfinder:task'],
              blockedBy: [999],
              blockedByRefs: [{ key: 999, title: '外部阻塞票', state: 'OPEN' }],
            },
          ],
        },
        cardIdPrefix: 'r03-wall',
        effortId: 'demo',
        actionOf: (r) => ctrlMod.sourceActionOfRow(r),
        textOf: (k, p) => zhTranslator.tr(k, p),
      })

      await React.act(async () => {
        root.render(React.createElement(TicketCardWall, { model, locale: 'zh', tr: zhTranslator.tr }))
      })

      const card1 = rootEl.querySelector('[data-testid="map-v2-card-1"]') as MiniElement
      const card2 = rootEl.querySelector('[data-testid="map-v2-card-2"]') as MiniElement
      assert.equal(card1.getAttribute('tabindex'), '-1')
      assert.equal(rootEl.querySelector('[data-testid="map-v2-card-open-1"]')?.getAttribute('title'), longTitle1)

      // 跨容器阻塞芯片不可跳转时应明确置灰并给出说明 title
      const externalBlockedBtn = rootEl.querySelector('[data-testid="map-v2-card-blocked-3"]') as MiniElement
      assert.equal(externalBlockedBtn.disabled, true)
      assert.equal(externalBlockedBtn.getAttribute('title')?.includes('不在当前列表'), true)

      // 点击被阻塞卡片的封条 → 跳转定位、高亮并赋予无障碍焦点
      const blockedBtn2 = rootEl.querySelector('[data-testid="map-v2-card-blocked-2"]') as MiniElement
      await React.act(async () => {
        blockedBtn2.click()
        await flushMicrotasks(2)
      })
      assert.equal(card1.getAttribute('data-lit'), '1')
      assert.equal(card1.scrollIntoViewCalls, 1)
      assert.equal(card1.focusCalls, 1)
      assert.equal(rootEl.querySelector('[data-testid="map-v2-wall-live-notice"]')?.textContent.includes('#1'), true)

      // 重复点击同一封条仍保持高亮、交替相位重播动画并重新定位，不会误熄灭
      assert.equal(card1.getAttribute('data-lit-phase'), 'a')
      await React.act(async () => {
        blockedBtn2.click()
        await flushMicrotasks(2)
      })
      assert.equal(card1.getAttribute('data-lit'), '1')
      assert.equal(card1.getAttribute('data-lit-phase'), 'b')
      assert.equal(card1.focusCalls, 2)

      // 点击阻塞源卡片的 blocksChip 按钮 → 反向定位到被阻塞卡片 #2
      const blocksBtn1 = rootEl.querySelector('[data-testid="map-v2-card-blocks-1"]') as MiniElement
      assert.equal(blocksBtn1.tagName, 'BUTTON')
      await React.act(async () => {
        blocksBtn1.click()
        await flushMicrotasks(2)
      })
      assert.equal(card2.getAttribute('data-lit'), '1')
      assert.equal(card1.getAttribute('data-lit'), '0')
      assert.equal(card2.scrollIntoViewCalls, 1)
      assert.equal(card2.focusCalls, 1)

      // 非当前高亮卡片的 animationend 不应误清卡片 #2 的高亮
      await React.act(async () => {
        card1.dispatchEvent(new MiniEvent('animationend', { bubbles: true }))
        await flushMicrotasks(2)
      })
      assert.equal(card2.getAttribute('data-lit'), '1')

      // 当前高亮卡片自身 animationend 完成后清除高亮状态（零 JS 定时器）
      await React.act(async () => {
        card2.dispatchEvent(new MiniEvent('animationend', { bubbles: true }))
        await flushMicrotasks(2)
      })
      assert.equal(card2.getAttribute('data-lit'), '0')
    } finally {
      await React.act(async () => { root.unmount() })
      restore()
    }
  })

  it('MapTicketDetailDrawer：防重提交、失败保留评论与标签草稿并明确反馈、Escape 关闭', async () => {
    const win = new MiniWindow()
    const restore = installDom(win)
    const rootEl = win.document.createElement('div')
    win.document.body.appendChild(rootEl)
    const root = ReactDOMClient.createRoot(rootEl as unknown as HTMLElement)

    let patchCalls = 0
    let commentCalls = 0
    let releasePatch!: () => void
    let releaseComment!: () => void
    let patchShouldFail = true
    let commentShouldFail = true
    let closedCount = 0
    const toasts: string[] = []

    const fakeApi = {
      getSwitchEpoch: () => 1,
      call: async (route: string) => {
        if (route === '/api/v1/tickets.detail') {
          return {
            ok: true,
            data: {
              ticket: {
                key: '7',
                title: '抽屉交互测试票',
                state: 'OPEN',
                body: '正文内容',
                labels: [{ name: 'wayfinder:task', color: '2563eb' }],
                comments: [],
              },
            },
          }
        }
        if (route === '/api/v1/tickets.patch') {
          patchCalls += 1
          await new Promise<void>((r) => { releasePatch = r })
          if (patchShouldFail) return { ok: false, error: { code: 'internal', message: '标签写入被拒绝' } }
          return { ok: true, data: { ticket: { key: '7', state: 'OPEN', labels: [{ name: 'wayfinder:task' }, { name: 'ux-ok' }] } } }
        }
        if (route === '/api/v1/tickets.comments') {
          commentCalls += 1
          await new Promise<void>((r) => { releaseComment = r })
          if (commentShouldFail) return { ok: false, error: { code: 'internal', message: '评论服务暂时不可用' } }
          return { ok: true, data: { comments: [{ author: 'tester', body: '已保留并重试成功', createdAt: '2026-12-29T00:00:00Z' }] } }
        }
        return { ok: true, data: {} }
      },
    }

    const fakeSync = { applyWriteRev: async () => {} }
    const fakeHost = { openExternal: () => {}, openFile: () => {} }

    try {
      await React.act(async () => {
        root.render(React.createElement(MapTicketDetailDrawer, {
          activeCwd: '/repo',
          ticketKey: '7',
          fallbackTitle: '抽屉交互测试票',
          fallbackUrl: '',
          scope: { effort: 'demo' },
          containerKind: 'map',
          api: fakeApi as never,
          sync: fakeSync as never,
          host: fakeHost as never,
          locale: 'zh',
          tr: zhTranslator.tr,
          promptText: 'run',
          actionLabel: '执行',
          actionDisabled: false,
          onClose: () => { closedCount += 1 },
          onDeliverPrompt: async () => ({ ok: true, via: 'message' }),
          flashToast: (m) => toasts.push(m),
        }))
        await flushMicrotasks(4)
      })

      // 初始焦点应落入抽屉标题
      const titleEl = rootEl.querySelector('[data-testid="map-v2-detail-title"]') as MiniElement
      assert.ok(titleEl.focusCalls >= 1)

      // 标签添加：同帧双击防重 + 失败保留草稿 + 显示就近错误提示
      const labelInput = rootEl.querySelector('[data-testid="map-v2-detail-add-label-input"]') as MiniInputElement
      const labelBtn = rootEl.querySelector('[data-testid="map-v2-detail-add-label-btn"]') as MiniElement
      await setControlValue(labelInput, 'ux-ok', React.act)
      assert.equal(labelBtn.disabled, false, `输入标签后添加按钮应可用 (input.value=${labelInput.value})`)
      await React.act(async () => {
        labelBtn.click()
        labelBtn.click()
        await flushMicrotasks(2)
      })
      assert.equal(patchCalls, 1, '标签按钮同帧双击必须被同步防重锁拦截')
      await React.act(async () => {
        releasePatch()
        await flushMicrotasks(4)
      })
      assert.equal(labelInput.value, 'ux-ok', '标签保存失败后不得清空输入框草稿')
      assert.equal(rootEl.querySelector('[data-testid="map-v2-detail-label-error"]')?.textContent.includes('标签写入被拒绝'), true)

      // 重试成功后再清空标签草稿
      patchShouldFail = false
      await React.act(async () => {
        labelBtn.click()
        await flushMicrotasks(2)
        releasePatch()
        await flushMicrotasks(4)
      })
      assert.equal(labelInput.value, '', '标签保存成功后应清空输入框')

      // 评论提交：同帧双击防重 + 失败保留草稿 + 就近错误提示 + 重试成功清空
      const cmtInput = rootEl.querySelector('[data-testid="map-v2-detail-comment-input"]') as MiniTextAreaElement
      const cmtForm = rootEl.querySelector('.ms-comment-form') as MiniElement
      assert.ok(cmtForm)
      await setControlValue(cmtInput, '已保留并重试成功', React.act)
      await React.act(async () => {
        cmtForm.dispatchEvent(new MiniEvent('submit', { bubbles: true, cancelable: true }))
        cmtForm.dispatchEvent(new MiniEvent('submit', { bubbles: true, cancelable: true }))
        await flushMicrotasks(2)
      })
      assert.equal(commentCalls, 1, '评论提交同帧双击必须被同步防重锁拦截')
      await React.act(async () => {
        releaseComment()
        await flushMicrotasks(4)
      })
      assert.equal(cmtInput.value, '已保留并重试成功', '评论失败后必须保留草稿')
      assert.equal(rootEl.querySelector('[data-testid="map-v2-detail-comment-error"]')?.textContent.includes('评论服务暂时不可用'), true)

      commentShouldFail = false
      await React.act(async () => {
        cmtForm.dispatchEvent(new MiniEvent('submit', { bubbles: true, cancelable: true }))
        await flushMicrotasks(2)
        releaseComment()
        await flushMicrotasks(4)
      })
      assert.equal(cmtInput.value, '', '评论重试成功后应清空草稿')
      assert.ok(toasts.some((t) => t.includes('评论服务暂时不可用')))

      // Escape 键盘关闭：忽略组合键与输入法组合态，仅纯 Escape 触发关闭
      await React.act(async () => {
        win.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Escape', isComposing: true }))
        win.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Escape', ctrlKey: true }))
        await flushMicrotasks(2)
      })
      assert.equal(closedCount, 0)
      await React.act(async () => {
        win.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Escape' }))
        await flushMicrotasks(2)
      })
      assert.equal(closedCount, 1)
    } finally {
      await React.act(async () => { root.unmount() })
      restore()
    }
  })

  it('MapV2Feature：Escape 关闭详情抽屉后将焦点恢复至触发卡片按钮', async () => {
    const win = new MiniWindow()
    const restore = installDom(win)
    const rootEl = win.document.createElement('div')
    win.document.body.appendChild(rootEl)
    const root = ReactDOMClient.createRoot(rootEl as unknown as HTMLElement)

    const cwd = '/ws-focus'
    const store = webMod.createClientStore({ initialTab: 'map-v2' })
    store.applySnapshotRead(cwd, {
      cwd,
      rev: 1,
      etag: 'e1',
      backendId: 'markdown',
      snapshot: {
        maps: [{
          key: '10',
          number: 10,
          type: 'map',
          effortId: 'focus-demo',
          title: '焦点恢复地图',
          state: 'OPEN',
          tickets: [{ key: '101', number: 101, title: '第一张卡片', state: 'OPEN', labels: ['wayfinder:task'] }],
        }],
        issues: [],
      },
    } as never)

    const fakeApi = {
      getSwitchEpoch: () => 1,
      abortDomain: () => {},
      call: async (route: string) => {
        if (route === '/api/v1/tickets.mapDetail') {
          return {
            ok: true,
            data: {
              map: { key: '10', number: 10, type: 'map', title: '焦点恢复地图', state: 'OPEN' },
              children: [{ key: '101', number: 101, title: '第一张卡片', state: 'OPEN', labels: ['wayfinder:task'] }],
              feedMeta: { source: 'live', totalCount: 1, partial: false, truncated: false },
            },
          }
        }
        if (route === '/api/v1/tickets.detail') {
          return { ok: true, data: { ticket: { key: '101', title: '第一张卡片', state: 'OPEN', body: '详情正文', comments: [] } } }
        }
        return { ok: true, data: {} }
      },
    }
    const fakeSync = { refreshCurrent: async () => {}, applyWriteRev: async () => {} }
    const fakeHost = { openExternal: () => {}, openFile: () => {} }

    try {
      await React.act(async () => {
        root.render(React.createElement(MapV2Feature, {
          store,
          api: fakeApi as never,
          host: fakeHost as never,
          sync: fakeSync as never,
          locale: 'zh',
          tr: zhTranslator.tr,
          renderPrompt: zhTranslator.renderPrompt,
          activeCwd: cwd,
          flashToast: () => {},
          deliverPrompt: async () => ({ ok: true, via: 'message' }),
          navigateTab: () => {},
        }))
        await flushMicrotasks(6)
      })

      const triggerBtn = rootEl.querySelector('[data-testid="map-v2-card-open-101"]') as MiniElement
      assert.ok(triggerBtn)
      triggerBtn.focus()
      const focusBeforeOpen = triggerBtn.focusCalls

      await React.act(async () => {
        triggerBtn.click()
        await flushMicrotasks(6)
      })
      assert.ok(rootEl.querySelector('[data-testid="map-v2-detail-drawer"]'), '点击卡片应打开详情抽屉')

      await React.act(async () => {
        win.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Escape' }))
        await flushMicrotasks(4)
      })
      assert.equal(rootEl.querySelector('[data-testid="map-v2-detail-drawer"]'), null, 'Escape 应关闭详情抽屉')
      assert.equal(triggerBtn.focusCalls, focusBeforeOpen + 1, '关闭抽屉后应将焦点恢复到原触发卡片按钮')
    } finally {
      await React.act(async () => { root.unmount() })
      restore()
    }
  })
})
