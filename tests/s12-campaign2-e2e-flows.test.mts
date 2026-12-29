/**
 * tests/s12-campaign2-e2e-flows.test.mts
 *
 * 第二期 Wave C S12 端到端流程回归套件（覆盖 Wave A–B：S01–S08，基于 main 44dfbf67）。
 *
 * 覆盖三大链路：
 *   1. 日志遥测、持久化与有界摘要（S01 / S02）：
 *      - createDeckExec 失败分类（notfound/timeout/validation/missing-dep/throw）与零敏感泄露；
 *      - runPreflightCoalesced 抛错零 unhandledRejection、refId 规范化与 probeChainEnv 缓存键对齐；
 *      - store.snapshotStats 跨页签保留、缺省不覆写与跨仓隔离；
 *      - sync-controller 跨代次切仓、同代次重连旧读与乱序列表回包守卫；
 *      - logSummary 缺文件静默省略、有界尾读、危险事件名过滤与零凭据泄露（隔离临时目录 finally 清理）。
 *   2. 主壳与共享原语（S03 / S04）：
 *      - ms-tabbar WAI-ARIA role="tablist"/aria-controls/roving tabIndex 与方向键/Home/End 漫游；
 *      - CardMoreMenu 方向键跳过禁用项、组词态保护与 Tab/Shift+Tab 平滑收起；
 *      - safe-markdown 代码块语言徽章安全过滤与零 XSS/裸色值；
 *      - Wave A 新增 11 条双语文案键存在性、占位符对齐、生成物一致性与译文插值。
 *   3. 四项核心交互流（S05–S08）：
 *      - 任务板 `/` 与 `n` 快捷键（跳过编辑态/组词态/修饰键/对话框）、筛选计数摘要重置与单点 role="alert"；
 *      - 探索地图 V2 三段进度条、卡片方向键导航与抽屉单点错误播报；
 *      - 双语技能页匹配计数（aria-live）、安全 `<mark>` 转义、列表键盘导航与 TOC aria-current="location"；
 *      - 内联双组件优先级进度条钳制、Home/End 导航、长工作区名 title 提示与打包产物契约。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import { registerHooks } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 注册一次 .tsx 解析与 esbuild 即时转译钩子，让 Node 24 可直接运行真实 React 19 组件。
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.endsWith('.js')
      && (specifier.startsWith('./') || specifier.startsWith('../'))
      && context.parentURL
    ) {
      try {
        const tsxPath = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier.slice(0, -3) + '.tsx')
        if (fsSync.existsSync(tsxPath)) {
          return { url: pathToFileURL(tsxPath).href, shortCircuit: true }
        }
      } catch {
        // 忽略非 file: URL 上下文，交回默认解析器。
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

// ---------------------------------------------------------------------------
// 统一轻量 DOM 夹具（支撑 AppShell / CardMoreMenu / Board / Map V2 / Skills 真实挂载）
// ---------------------------------------------------------------------------

const camelToKebab = (s: string): string => (s.startsWith('--') ? s : s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`))

interface ListenerEntry {
  fn: (ev: MiniEvent) => void
  capture: boolean
}

class MiniStyle {
  private readonly props = new Map<string, string>()

  constructor() {
    return new Proxy(this, {
      get: (target, prop) => {
        if (typeof prop === 'symbol' || prop in target) {
          const val = Reflect.get(target, prop)
          return typeof val === 'function' ? val.bind(target) : val
        }
        return target.getPropertyValue(camelToKebab(String(prop)))
      },
      set: (target, prop, value) => {
        if (typeof prop === 'symbol' || prop in target) {
          return Reflect.set(target, prop, value)
        }
        target.setProperty(camelToKebab(String(prop)), value == null ? '' : String(value))
        return true
      },
    })
  }

  getPropertyValue(name: string): string {
    return this.props.get(camelToKebab(String(name).trim())) ?? ''
  }

  setProperty(name: string, value: string | null): void {
    const key = camelToKebab(String(name).trim())
    const clean = value == null ? '' : String(value).trim()
    if (!clean) this.props.delete(key)
    else this.props.set(key, clean)
  }

  removeProperty(name: string): string {
    const key = camelToKebab(String(name).trim())
    const prev = this.props.get(key) ?? ''
    this.props.delete(key)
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
  key = ''
  code = ''
  keyCode = 0
  ctrlKey = false
  metaKey = false
  shiftKey = false
  altKey = false
  isComposing = false

  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type
    this.bubbles = Boolean(init.bubbles)
    this.cancelable = init.cancelable !== false
    this.key = typeof init.key === 'string' ? init.key : ''
    this.code = typeof init.code === 'string' ? init.code : ''
    this.keyCode = typeof init.keyCode === 'number' ? init.keyCode : 0
    this.ctrlKey = Boolean(init.ctrlKey)
    this.metaKey = Boolean(init.metaKey)
    this.shiftKey = Boolean(init.shiftKey)
    this.altKey = Boolean(init.altKey)
    this.isComposing = Boolean(init.isComposing)
  }

  getModifierState(): boolean { return false }
  composedPath(): unknown[] { return this.target ? [this.target] : [] }
  preventDefault(): void { if (this.cancelable) this.defaultPrevented = true }
  stopPropagation(): void { this.propagationStopped = true }
  stopImmediatePropagation(): void { this.propagationStopped = true; this.immediateStopped = true }
}

class MiniKeyboardEvent extends MiniEvent {
  constructor(type: string, init: Record<string, unknown> = {}) {
    super(type, { bubbles: true, cancelable: true, ...init })
  }
}

function matchSimple(el: MiniElement, sel: string): boolean {
  let rest = sel.trim()
  if (!rest) return false
  const tag = rest.match(/^[a-zA-Z0-9_-]+/)
  if (tag) {
    if (el.tagName !== tag[0].toUpperCase()) return false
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
      const expr = rest.slice(1, end).trim()
      const eq = expr.indexOf('=')
      if (eq < 0) {
        if (!el.hasAttribute(expr)) return false
      } else {
        const op = expr[eq - 1]
        const hasOp = op === '^' || op === '$' || op === '*'
        const attr = (hasOp ? expr.slice(0, eq - 1) : expr.slice(0, eq)).trim()
        const want = expr.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
        const got = el.getAttribute(attr)
        if (got === null) return false
        if (op === '^') { if (!got.startsWith(want)) return false }
        else if (op === '$') { if (!got.endsWith(want)) return false }
        else if (op === '*') { if (!got.includes(want)) return false }
        else if (got !== want) return false
      }
      rest = rest.slice(end + 1)
    } else {
      return false
    }
  }
  return true
}

function matchSelector(el: MiniElement, selector: string): boolean {
  for (const branch of selector.split(',')) {
    const parts = branch.trim().split(/\s+/).filter(Boolean)
    if (parts.length === 0 || !matchSimple(el, parts[parts.length - 1])) continue
    let cur: MiniNode | null = el.parentNode
    let ok = true
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      let found = false
      while (cur) {
        if (cur.nodeType === 1 && matchSimple(cur as MiniElement, parts[i])) {
          found = true
          cur = cur.parentNode
          break
        }
        cur = cur.parentNode
      }
      if (!found) { ok = false; break }
    }
    if (ok) return true
  }
  return false
}

class MiniNode {
  nodeType: number
  nodeName: string
  ownerDocument: MiniDocument
  parentNode: MiniNode | null = null
  childNodes: MiniNode[] = []
  readonly _listeners = new Map<string, ListenerEntry[]>()

  constructor(nodeType: number, nodeName: string, doc: MiniDocument) {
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
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return i > 0 ? (this.parentNode.childNodes[i - 1] ?? null) : null
  }
  get isConnected(): boolean {
    let cur: MiniNode | null = this
    while (cur) {
      if (cur.nodeType === 9) return true
      cur = cur.parentNode
    }
    return false
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('')
  }
  set textContent(val: string) {
    for (const c of this.childNodes) c.parentNode = null
    this.childNodes = []
    if (val !== '' && val != null) this.appendChild(new MiniText(String(val), this.ownerDocument))
  }

  contains(target: MiniNode | null): boolean {
    let cur: MiniNode | null = target
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
  }

  appendChild<T extends MiniNode>(child: T): T {
    return this.insertBefore(child, null)
  }

  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.nodeType === 11) {
      for (const item of [...child.childNodes]) this.insertBefore(item, ref)
      return child
    }
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    if (!ref) {
      this.childNodes.push(child)
    } else {
      const idx = this.childNodes.indexOf(ref)
      if (idx < 0) this.childNodes.push(child)
      else this.childNodes.splice(idx, 0, child)
    }
    return child
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child)
    if (idx >= 0) {
      this.childNodes.splice(idx, 1)
      child.parentNode = null
    }
    return child
  }

  remove(): void {
    this.parentNode?.removeChild(this)
  }

  addEventListener(type: string, fn: (ev: MiniEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const list = this._listeners.get(type) ?? []
    list.push({ fn, capture })
    this._listeners.set(type, list)
  }

  removeEventListener(type: string, fn: (ev: MiniEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const list = this._listeners.get(type)
    if (!list) return
    this._listeners.set(type, list.filter((e) => !(e.fn === fn && e.capture === capture)))
  }

  dispatchEvent(ev: MiniEvent): boolean {
    if (!ev.target) ev.target = this
    const chain: Array<MiniNode | MiniWindow> = []
    let cur: MiniNode | null = this
    while (cur) {
      chain.push(cur)
      cur = cur.parentNode
    }
    const doc = this.ownerDocument
    if (doc && chain[chain.length - 1] !== doc) chain.push(doc)
    if (doc?.defaultView) chain.push(doc.defaultView)

    for (let i = chain.length - 1; i >= 0 && !ev.propagationStopped; i -= 1) {
      ev.currentTarget = chain[i]
      for (const item of [...(chain[i]._listeners.get(ev.type) ?? [])]) {
        if (!item.capture) continue
        item.fn.call(chain[i], ev)
        if (ev.immediateStopped) return !ev.defaultPrevented
      }
    }
    for (let i = 0; i < chain.length && !ev.propagationStopped; i += 1) {
      if (i > 0 && !ev.bubbles) break
      ev.currentTarget = chain[i]
      for (const item of [...(chain[i]._listeners.get(ev.type) ?? [])]) {
        if (item.capture) continue
        item.fn.call(chain[i], ev)
        if (ev.immediateStopped) return !ev.defaultPrevented
      }
    }
    return !ev.defaultPrevented
  }
}

class MiniText extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) {
    super(3, '#text', doc)
    this.data = String(data)
  }
  get nodeValue(): string { return this.data }
  set nodeValue(v: string) { this.data = String(v ?? '') }
  override get textContent(): string { return this.data }
  override set textContent(v: string) { this.data = String(v ?? '') }
}

class MiniComment extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) {
    super(8, '#comment', doc)
    this.data = String(data)
  }
  override get textContent(): string { return '' }
}

class MiniElement extends MiniNode {
  readonly tagName: string
  readonly namespaceURI = 'http://www.w3.org/1999/xhtml'
  readonly attrs = new Map<string, string>()
  readonly style = new MiniStyle()
  scrollTop = 0
  scrollHeight = 900
  clientHeight = 300
  offsetTop = 64
  private _disabled = false
  private _hidden = false
  readonly classList: {
    contains: (c: string) => boolean
    add: (...names: string[]) => void
    remove: (...names: string[]) => void
  }

  constructor(tagName: string, doc: MiniDocument) {
    super(1, tagName.toUpperCase(), doc)
    this.tagName = tagName.toUpperCase()
    this.classList = {
      contains: (c) => (this.getAttribute('class') ?? '').split(/\s+/).includes(c),
      add: (...names) => {
        const set = new Set((this.getAttribute('class') ?? '').split(/\s+/).filter(Boolean))
        for (const n of names) if (n) set.add(n)
        this.setAttribute('class', Array.from(set).join(' '))
      },
      remove: (...names) => {
        const rm = new Set(names)
        const next = (this.getAttribute('class') ?? '').split(/\s+/).filter((c) => c && !rm.has(c))
        this.setAttribute('class', next.join(' '))
      },
    }
  }

  get id(): string { return this.attrs.get('id') ?? '' }
  set id(v: string) { this.setAttribute('id', v) }
  get className(): string { return this.attrs.get('class') ?? '' }
  set className(v: string) { this.setAttribute('class', v) }
  get title(): string { return this.attrs.get('title') ?? '' }
  set title(v: string) { this.setAttribute('title', v) }
  get type(): string { return this.attrs.get('type') ?? (this.tagName === 'TEXTAREA' ? 'textarea' : '') }
  set type(v: string) { this.setAttribute('type', v) }
  get open(): boolean { return this.hasAttribute('open') }
  set open(val: boolean) {
    if (val) this.setAttribute('open', '')
    else this.removeAttribute('open')
  }
  get disabled(): boolean { return this._disabled }
  set disabled(v: boolean) {
    this._disabled = Boolean(v)
    if (v) this.attrs.set('disabled', '')
    else this.attrs.delete('disabled')
  }
  get hidden(): boolean { return this._hidden }
  set hidden(v: boolean) {
    this._hidden = Boolean(v)
    if (v) this.attrs.set('hidden', '')
    else this.attrs.delete('hidden')
  }
  get tabIndex(): number {
    const raw = this.getAttribute('tabindex')
    return raw !== null ? Number(raw) : -1
  }
  set tabIndex(v: number) { this.setAttribute('tabindex', String(v)) }

  setAttribute(name: string, value: string): void {
    const k = String(name).toLowerCase()
    this.attrs.set(k, String(value))
    if (k === 'disabled') this._disabled = true
    if (k === 'hidden') this._hidden = true
  }
  getAttribute(name: string): string | null { return this.attrs.get(String(name).toLowerCase()) ?? null }
  hasAttribute(name: string): boolean { return this.attrs.has(String(name).toLowerCase()) }
  removeAttribute(name: string): void {
    const k = String(name).toLowerCase()
    this.attrs.delete(k)
    if (k === 'disabled') this._disabled = false
    if (k === 'hidden') this._hidden = false
  }
  focus(): void { this.ownerDocument.activeElement = this }
  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body
  }
  click(): void {
    if (this._disabled) return
    this.focus()
    this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }))
  }
  scrollIntoView(): void {}
  closest(selector: string): MiniElement | null {
    let cur: MiniNode | null = this
    while (cur) {
      if (cur.nodeType === 1 && matchSelector(cur as MiniElement, selector)) return cur as MiniElement
      cur = cur.parentNode
    }
    return null
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = []
    const walk = (n: MiniNode): void => {
      for (const c of n.childNodes) {
        if (c instanceof MiniElement) {
          if (matchSelector(c, selector)) out.push(c)
          walk(c)
        }
      }
    }
    walk(this)
    return out
  }
  querySelector(selector: string): MiniElement | null { return this.querySelectorAll(selector)[0] ?? null }
}

class MiniInputElement extends MiniElement {
  private _value = ''
  readOnly = false
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
  override setAttribute(name: string, value: string): void {
    super.setAttribute(name, value)
    if (String(name).toLowerCase() === 'value') this._value = String(value)
  }
}

class MiniTextAreaElement extends MiniElement {
  private _value = ''
  readOnly = false
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
}

class MiniSelectElement extends MiniElement {
  value = ''
  get options(): MiniOptionElement[] { return this.querySelectorAll('option') as MiniOptionElement[] }
  get selectedOptions(): MiniOptionElement[] { return this.options.filter((o) => o.hasAttribute('selected')) }
}

class MiniOptionElement extends MiniElement {
  value = ''
  selected = false
  defaultSelected = false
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
  onkeydown: unknown = null

  constructor(win: MiniWindow) {
    super(9, '#document', null as unknown as MiniDocument)
    this.ownerDocument = this
    this.defaultView = win
    this.documentElement = new MiniElement('html', this)
    this.head = new MiniElement('head', this)
    this.body = new MiniElement('body', this)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
    this.appendChild(this.documentElement)
    this.activeElement = this.body
  }

  createElement(tag: string): MiniElement {
    const t = tag.toLowerCase()
    if (t === 'input') return new MiniInputElement(t, this)
    if (t === 'textarea') return new MiniTextAreaElement(t, this)
    if (t === 'select') return new MiniSelectElement(t, this)
    if (t === 'option') return new MiniOptionElement(t, this)
    return new MiniElement(t, this)
  }
  createElementNS(_ns: string, tag: string): MiniElement { return this.createElement(tag) }
  createTextNode(text: string): MiniText { return new MiniText(text, this) }
  createComment(text: string): MiniComment { return new MiniComment(text, this) }
  createDocumentFragment(): MiniDocumentFragment { return new MiniDocumentFragment(this) }
  getElementById(id: string): MiniElement | null { return this.documentElement.querySelector(`#${id}`) }
  querySelector(selector: string): MiniElement | null { return this.documentElement.querySelector(selector) }
  querySelectorAll(selector: string): MiniElement[] { return this.documentElement.querySelectorAll(selector) }
}

class MiniHTMLIFrameElement extends MiniElement {}

class MiniWindow {
  readonly document: MiniDocument
  readonly navigator = { userAgent: 'node-s12-dom', platform: 'Win32', clipboard: { writeText: async () => {} } }
  readonly Event = MiniEvent
  readonly KeyboardEvent = MiniKeyboardEvent
  readonly Node = MiniNode
  readonly Element = MiniElement
  readonly HTMLElement = MiniElement
  readonly HTMLButtonElement = MiniElement
  readonly HTMLInputElement = MiniInputElement
  readonly HTMLTextAreaElement = MiniTextAreaElement
  readonly HTMLIFrameElement = MiniHTMLIFrameElement
  readonly SVGElement = MiniElement
  readonly DocumentFragment = MiniDocumentFragment
  readonly Text = MiniText
  readonly Comment = MiniComment
  readonly ShadowRoot = class ShadowRoot {}
  readonly _listeners = new Map<string, ListenerEntry[]>()

  constructor() {
    this.document = new MiniDocument(this)
  }

  addEventListener(type: string, fn: (ev: MiniEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const list = this._listeners.get(type) ?? []
    list.push({ fn, capture })
    this._listeners.set(type, list)
  }
  removeEventListener(type: string, fn: (ev: MiniEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const list = this._listeners.get(type)
    if (!list) return
    this._listeners.set(type, list.filter((e) => !(e.fn === fn && e.capture === capture)))
  }
  getSelection() {
    return { anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 }
  }
  getComputedStyle() {
    return { backgroundColor: '#ffffff', color: '#111111', overflowY: 'visible', getPropertyValue: () => '' }
  }
  key(init: Record<string, unknown>, target?: MiniElement | null): MiniKeyboardEvent {
    const ev = new MiniKeyboardEvent('keydown', init)
    ;(target ?? this.document.activeElement ?? this.document.body).dispatchEvent(ev)
    return ev
  }
}

function installDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const entries: Array<[string, unknown]> = [
    ['window', win],
    ['document', win.document],
    ['navigator', win.navigator],
    ['Node', MiniNode],
    ['Element', MiniElement],
    ['HTMLElement', MiniElement],
    ['HTMLButtonElement', MiniElement],
    ['HTMLInputElement', MiniInputElement],
    ['HTMLTextAreaElement', MiniTextAreaElement],
    ['HTMLIFrameElement', MiniHTMLIFrameElement],
    ['SVGElement', MiniElement],
    ['DocumentFragment', MiniDocumentFragment],
    ['Text', MiniText],
    ['Comment', MiniComment],
    ['ShadowRoot', win.ShadowRoot],
    ['Event', MiniEvent],
    ['KeyboardEvent', MiniKeyboardEvent],
    ['getComputedStyle', win.getComputedStyle.bind(win)],
    ['IS_REACT_ACT_ENVIRONMENT', true],
  ]
  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const [k, v] of entries) {
    saved.set(k, Object.getOwnPropertyDescriptor(g, k))
    Object.defineProperty(g, k, { configurable: true, writable: true, value: v })
  }
  return () => {
    for (const [k, desc] of saved.entries()) {
      if (desc) Object.defineProperty(g, k, desc)
      else delete g[k]
    }
  }
}

async function withMiniDom<T>(fn: (ctx: { win: MiniWindow; doc: MiniDocument; mount: MiniElement }) => Promise<T>): Promise<T> {
  const win = new MiniWindow()
  const restore = installDom(win)
  const mount = win.document.createElement('div')
  win.document.body.appendChild(mount)
  try {
    return await fn({ win, doc: win.document, mount })
  } finally {
    restore()
  }
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

async function flushTicks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await new Promise((r) => setTimeout(r, 0))
}

async function setControlValue(
  el: MiniElement,
  nextVal: string,
  act: (fn: () => Promise<void> | void) => Promise<void>,
): Promise<void> {
  const proto = el instanceof MiniTextAreaElement ? MiniTextAreaElement.prototype : MiniInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  await act(async () => {
    const tracker = (el as unknown as { _valueTracker?: { setValue: (v: string) => void } })._valueTracker
    const prev = (el as MiniInputElement).value
    if (setter) setter.call(el, nextVal)
    else (el as MiniInputElement).value = nextVal
    tracker?.setValue(prev)
    el.dispatchEvent(new MiniEvent('input', { bubbles: true }))
    el.dispatchEvent(new MiniEvent('change', { bubbles: true }))
    await flushMicrotasks(2)
  })
}

async function withTempDir<T>(prefix: string, fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  try {
    return await fn(dir)
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
  }
}

// 启动时短暂挂载 MiniDOM 载入 React 19 与组件模块，随后立即还原全局环境。
const restoreBoot = installDom(new MiniWindow())
const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
const { renderToStaticMarkup } = await import('react-dom/server')
restoreBoot()

// S01 / S02 模块
const { createDeckExec } = await import('../src/deck/registration/host-delegate.js')
const {
  clearPreflightCoalesceCache,
  getPreflightCoalesceStats,
  preflightCacheKey,
  runPreflightCoalesced,
} = await import('../src/tracker/kernel/preflight.js')
const { probeChainEnv } = await import('../src/refresh/rooms/host/chain-env-map.js')
const { formatLocalLogDate } = await import('../src/server/services/log-summary-helper.js')
const { createSettingsLogsService } = await import('../src/server/services/settings-logs-service.js')
const { apiOk } = await import('../src/shared/api-contract/index.js')
const { createClientStore } = await import('../src/web/state/store.js')
const { createSyncController } = await import('../src/web/state/sync-controller.js')

// S03 / S04 模块
const { AppShell } = await import('../src/web/shell/AppShell.js')
const { CardMoreMenu } = await import('../src/web/shared/CardMoreMenu.js')
const { renderSafeMarkdown } = await import('../src/web/shared/safe-markdown.js')
const { PREF_KEY_LOCALE } = await import('../src/web/inline/shared-prefs.js')
const { tr: shellTr } = await import('../src/web/shell/i18n.js')
const {
  WEB_LOCALE_DATA_REL,
  readCopyConfig,
  readTimeValues,
  renderWebLocaleData,
  resolveTimeTokens,
  validateCopyConfig,
} = await import('../scripts/lib/copy-config.mts')
const { collectPlaceholderNames } = await import('../scripts/lib/prompt-config.mts')

// S05–S08 模块
const { BoardFeature } = await import('../src/web/features/board/index.js')
const { CreateTicketForm } = await import('../src/web/features/board/CreateTicketForm.js')
const { TicketDetail } = await import('../src/web/features/board/TicketDetail.js')
const { LabelColorsDrawer } = await import('../src/web/features/board/LabelColorsDrawer.js')
const { MapProfileHeader, computeStageBarSegments } = await import('../src/web/features/map-v2/MapProfileHeader.js')
const { TicketCardWall, shouldHandleCardArrowKey } = await import('../src/web/features/map-v2/TicketCardWall.js')
const { MapTicketDetailDrawer } = await import('../src/web/features/map-v2/MapTicketDetailDrawer.js')
const { mapDetailPageModelOf } = await import('../src/web/features/map-v2/model/index.js')
const ctrlMod = await import('../src/web/features/map-v2/map-v2-controller.js')
const { SkillsList } = await import('../src/web/features/skills/SkillsList.js')
const { SkillDetailReader } = await import('../src/web/features/skills/SkillDetailReader.js')
const {
  escapeRegExp,
  renderHighlightedText,
  splitSearchHighlights,
} = await import('../src/web/features/skills/skills-search-highlight.js')
const {
  clampPriorityPercent,
  clampPriorityScore,
  resolvePriorityTone,
  resolveSuggestNextIndex,
} = await import('../src/web/inline/suggest-bubble/suggest-bubble-helpers.js')
const {
  buildWorkspaceBrandTitle,
  handleToolbarKeyDown,
  resolveToolbarNextIndex,
} = await import('../src/web/inline/status-bar/status-bar-actions.js')

const makeTr = (locale: 'zh' | 'en') => (
  key: string,
  vars?: Record<string, string | number | boolean | null | undefined>,
): string => shellTr(locale, key, vars)

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

// ---------------------------------------------------------------------------
// 1. 日志遥测、持久化与有界摘要（S01 / S02）
// ---------------------------------------------------------------------------

describe('S12-1：日志遥测、持久化与有界摘要端到端链路（S01 / S02）', () => {
  it('1.1 host-delegate 准确分类 errorKind 并严格保持白名单与零敏感泄露', async () => {
    const allowedKeys = new Set(['method', 'kind', 'errorHash', 'pluginId', 'errorKind', 'opId', 'cwdHash'])
    const logRows: Array<{ level: string; event: string; fields: Record<string, unknown> }> = []
    const logCtx = {
      fire: (level: string, event: string, fields: Record<string, unknown>) => {
        logRows.push({ level, event, fields })
      },
    }

    const runCases = async () => {
      const secretCwd = 'D:\\Private\\ClientRepo'
      const secretToken = 'ghp_998877665544332211aabbcc'

      const cases: Array<{
        table: unknown
        input: { tool: string; args: unknown; opId?: string }
        expectedKind: string
        expectedHash?: string
        expectOpIdDropped?: boolean
      }> = [
        {
          table: {
            tools: {
              deck_issue_get: {
                run: async () => ({
                  status: 'unsupported',
                  reason: 'bad-args',
                  text: `not found ${secretCwd}`,
                  data: { error: { kind: 'not-found', message: `404 ${secretToken}` } },
                }),
              },
            },
          },
          input: { tool: 'deck_issue_get', args: { key: '404' }, opId: 'op-s12-nf' },
          expectedKind: 'notfound',
          expectedHash: '04611e46',
        },
        {
          table: {
            tools: {
              deck_context: {
                run: async () => { throw new Error(`request timed out ${secretCwd} ${secretToken}`) },
              },
            },
          },
          input: { tool: 'deck_context', args: {}, opId: 'op-s12-to' },
          expectedKind: 'timeout',
        },
        {
          table: {
            tools: {
              deck_issue_get: {
                run: async () => ({ status: 'ok', text: 'never' }),
              },
            },
          },
          input: { tool: 'deck_issue_get', args: 'bad-non-object', opId: 'op-s12-val' },
          expectedKind: 'validation',
        },
        {
          table: null,
          input: { tool: 'deck_context', args: {}, opId: 'op-s12-nodep' },
          expectedKind: 'missing-dep',
        },
        {
          table: {
            tools: {
              deck_context: {
                run: async () => { throw new Error(`unexpected boom ${secretCwd}`) },
              },
            },
          },
          input: { tool: 'deck_context', args: {}, opId: 'bad op id/with/secret' },
          expectedKind: 'throw',
          expectOpIdDropped: true,
        },
      ]

      for (const c of cases) {
        const startLen = logRows.length
        const exec = createDeckExec({ getTable: async () => c.table as never, logCtx })
        await exec.handleDeckExec({
          tool: c.input.tool,
          args: c.input.args,
          session: { cwd: secretCwd },
          ...(c.input.opId ? { opId: c.input.opId } : {}),
        })
        const failRow = logRows.slice(startLen).find((r) => r.event === 'host.call.fail')
        assert.ok(failRow, `用例 ${c.expectedKind} 必须写入 host.call.fail`)
        assert.equal(failRow.level, 'warn')
        assert.equal(failRow.fields.errorKind, c.expectedKind)
        if (c.expectedHash) assert.equal(failRow.fields.errorHash, c.expectedHash)
        if (c.expectOpIdDropped) assert.equal('opId' in failRow.fields, false)
        else assert.equal(failRow.fields.opId, c.input.opId)

        for (const k of Object.keys(failRow.fields)) {
          assert.ok(allowedKeys.has(k), `检测到非白名单日志字段：${k}`)
        }
        assert.match(String(failRow.fields.cwdHash ?? ''), /^[0-9a-f]{8}$/)
        const serialized = JSON.stringify(failRow.fields)
        assert.equal(serialized.includes('Private'), false)
        assert.equal(serialized.includes('ghp_'), false)
      }
    }

    await runCases()
  })

  it('1.2 preflight 抛错零 unhandledRejection、refId 规范化与 probeChainEnv 会话对齐', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const k1 = preflightCacheKey('Gitea', 'D:\\Code\\Demo\\', '/Acme/Sample.git/')
      const k2 = preflightCacheKey('gitea', 'd:/code/demo', 'acme/sample')
      const k3 = preflightCacheKey('gitea', 'd:/code/demo', 'Acme\\Sample')
      const kNoRef = preflightCacheKey('gitea', 'd:/code/demo', '')
      assert.equal(k1, k2)
      assert.equal(k2, k3)
      assert.notEqual(k1, kNoRef, '缺失 refId 的缓存键必须与带 refId 的键隔离')

      const scope = {}
      clearPreflightCoalesceCache(undefined, scope)

      // 并发调用下同步抛错与异步 reject：错误正常传播且不得产生 unhandledRejection。
      const failKey = preflightCacheKey('gitea', 'd:/code/err', 'acme/err')
      const syncErr = new Error('sync boom')
      const [r1, r2] = await Promise.allSettled([
        runPreflightCoalesced(failKey, () => { throw syncErr }, { scope, layer: 'caller' }),
        runPreflightCoalesced(failKey, async () => { throw new Error('async boom') }, { scope, layer: 'caller' }),
      ])
      assert.equal(r1.status, 'rejected')
      assert.equal(r2.status, 'rejected')
      assert.equal(getPreflightCoalesceStats(scope).inFlight, 0)
      assert.equal(getPreflightCoalesceStats(scope).cached, 0)

      // force 路径抛错同样不得遗留 unhandledRejection。
      await assert.rejects(
        runPreflightCoalesced(failKey, async () => { throw new Error('force boom') }, { scope, layer: 'caller', force: true }),
      )

      // 等待一轮事件循环，确认没有延迟触发的 unhandledRejection。
      await flushTicks(4)
      assert.equal(unhandled.length, 0, `preflight 抛错不应触发 unhandledRejection：${String(unhandled[0])}`)

      // probeChainEnv 必须以会话返回的 backendId='gitea' 写入缓存键并透传 refId/opId。
      let probeCalls = 0
      const captured: Array<{ handleRef: string; ctxRef: string; opId: string }> = []
      const makeProbe = (force: boolean) => probeChainEnv(
        {
          getRepoKey: async () => ({ owner: 'acme', name: 'sample' }),
          openSession: async () => ({
            ok: true,
            backendId: 'gitea',
            call: async (fn) => fn(
              {
                preflight: async (handle, ctx) => {
                  probeCalls += 1
                  const c = ctx as { refId?: string; opId?: string }
                  captured.push({
                    handleRef: String(handle.refId ?? ''),
                    ctxRef: String(c.refId ?? ''),
                    opId: String(c.opId ?? ''),
                  })
                  return { ok: true }
                },
                getCurrentUser: async () => ({ ok: true, data: { login: 'bot' } }),
                getRepoKey: async () => ({ owner: 'acme', name: 'sample' }),
              },
              { platform: scope, opId: 'chain-s12-01' },
            ),
          }),
        },
        'D:\\Code\\Demo',
        { force },
      )

      const res1 = await makeProbe(false).preflightOnce()
      assert.equal(res1.stage, 'pass')
      assert.equal(probeCalls, 1)
      assert.deepEqual(captured[0], { handleRef: 'acme/sample', ctxRef: 'acme/sample', opId: 'chain-s12-01' })

      // 同键 caller 调用命中缓存，不重复探活；force=true 强制重新探活。
      const hit = await runPreflightCoalesced(k2, async () => { probeCalls += 1; return { ok: true } }, { scope, layer: 'caller' })
      assert.equal(hit.ok, true)
      assert.equal(probeCalls, 1)

      await makeProbe(true).preflightOnce()
      assert.equal(probeCalls, 2)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('1.3 store snapshotStats 跨页签保留、缺省不覆写与跨仓隔离', () => {
    const store = createClientStore({ initialTab: 'checks' })
    const wsA = 'D:\\repo\\s12-a'
    const wsB = 'D:\\repo\\s12-b'

    store.applyChecks(wsA, {
      cwd: wsA,
      backendId: 'markdown',
      items: [{ id: 'c1', status: 'pass' }],
      passed: 1,
      total: 1,
      snapshotStats: { bytes: 2048, issueRows: 8, mode: 'writable', storageKind: 'local' },
    })

    for (const tab of ['board', 'map-v2', 'skills', 'settings', 'checks'] as const) {
      store.setActiveTab(tab)
      assert.deepEqual(store.getWorkspaceBucket(wsA)?.checks?.snapshotStats, {
        bytes: 2048,
        issueRows: 8,
        mode: 'writable',
        storageKind: 'local',
      })
    }

    // 缺省或空对象回包不抹掉已有 snapshotStats。
    store.applyChecks(wsA, { cwd: wsA, backendId: 'markdown', items: [], passed: 0, total: 2 })
    assert.equal(store.getWorkspaceBucket(wsA)?.checks?.total, 2)
    assert.equal(store.getWorkspaceBucket(wsA)?.checks?.snapshotStats?.issueRows, 8)
    store.applyChecks(wsA, { cwd: wsA, backendId: 'markdown', items: [], passed: 0, total: 3, snapshotStats: {} })
    assert.equal(store.getWorkspaceBucket(wsA)?.checks?.snapshotStats?.bytes, 2048)

    // 切换工作区严格隔离。
    store.setActiveWorkspace(wsB, 'pinned', 2)
    store.applyChecks(wsB, { cwd: wsB, backendId: 'github', items: [], passed: 0, total: 0 })
    assert.equal(store.getWorkspaceBucket(wsB)?.checks?.snapshotStats, undefined)

    // wsA 新值更新不影响 wsB。
    store.applyChecks(wsA, {
      cwd: wsA,
      backendId: 'markdown',
      items: [],
      passed: 0,
      total: 0,
      snapshotStats: { bytes: 8192, issueRows: 32, mode: 'readonly', storageKind: 'local' },
    })
    assert.equal(store.getWorkspaceBucket(wsA)?.checks?.snapshotStats?.issueRows, 32)
    assert.equal(store.getWorkspaceBucket(wsB)?.checks?.snapshotStats, undefined)
  })

  it('1.4 sync-controller 丢弃跨代次切仓、同代次重连旧读与乱序宿主列表回包', async () => {
    const store = createClientStore({ initialTab: 'board' })
    const wsA = '/repo/s12-alpha'
    const wsB = '/repo/s12-beta'
    const snapCalls: Array<{ cwd: string; def: Deferred<ReturnType<typeof apiOk<unknown>>> }> = []
    const changesCalls: Array<{ cwd: string; def: Deferred<ReturnType<typeof apiOk<unknown>>> }> = []
    const listCalls: Array<Deferred<ReturnType<typeof apiOk<unknown>>>> = []
    let firstListDone = false
    let epoch = 1
    const recovered = new Set<() => void>()

    const api = {
      call: (route: string, payload: unknown) => {
        const rec = (payload ?? {}) as { cwd?: string }
        if (route === '/api/v1/snapshot.read') {
          const def = createDeferred<ReturnType<typeof apiOk<unknown>>>()
          snapCalls.push({ cwd: rec.cwd ?? '', def })
          return def.promise
        }
        if (route === '/api/v1/checks.list') {
          return Promise.resolve(apiOk({ cwd: rec.cwd ?? '', backendId: 'markdown', items: [], passed: 0, total: 0 }))
        }
        if (route === '/api/v1/workspace.labelColors.list') {
          return Promise.resolve(apiOk({ cwd: rec.cwd ?? '', backendId: 'markdown', rows: [] }))
        }
        if (route === '/api/v1/workspace.attention') {
          return Promise.resolve(apiOk({ activeRoots: [], maxActiveRoots: 2 }))
        }
        if (route === '/api/v1/prefs.get') return Promise.resolve(apiOk({ prefs: {} }))
        if (route === '/api/v1/workspace.list') {
          if (!firstListDone) {
            firstListDone = true
            return Promise.resolve(apiOk({ workspaces: [], resolvedCwd: null }))
          }
          const def = createDeferred<ReturnType<typeof apiOk<unknown>>>()
          listCalls.push(def)
          return def.promise
        }
        return Promise.resolve(apiOk({}))
      },
      snapshotChanges: (payload: unknown) => {
        const rec = (payload ?? {}) as { cwd?: string }
        const def = createDeferred<ReturnType<typeof apiOk<unknown>>>()
        changesCalls.push({ cwd: rec.cwd ?? '', def })
        return def.promise
      },
      probeHealth: async () => apiOk({
        pluginVersion: '2.0.0-s12',
        instanceId: 's12',
        startedAt: 1,
        runtime: { nodeVersion: process.versions.node, electronVersion: null, sqliteAvailable: true },
      }),
      getSwitchEpoch: () => epoch,
      advanceSwitchEpoch: () => { epoch += 1; return epoch },
      abortDomain: () => {},
      abortAll: () => {},
      getConnectionStatus: () => 'connected' as const,
      subscribeConnection: () => () => {},
      subscribeRecovered: (fn: () => void) => {
        recovered.add(fn)
        return () => { recovered.delete(fn) }
      },
      dispose: () => {},
    }

    const sync = createSyncController({
      api: api as never,
      store,
      host: {
        initWorkspaces: async () => [],
        getConversationId: () => 'conv-s12',
        subscribeWorkspaceChanges: () => () => {},
        setTabTitle: () => {},
      } as never,
      windowObj: { innerWidth: 1024, innerHeight: 720 },
      documentObj: { hidden: false, hasFocus: () => true },
      setIntervalImpl: () => 0 as unknown as ReturnType<typeof setInterval>,
      clearIntervalImpl: () => {},
    })
    await sync.start()

    // 1.4a 切仓乱序：wsA 滞后返回不得写入或覆盖 wsB
    const swA = sync.switchWorkspace(wsA, 'pinned')
    const swB = sync.switchWorkspace(wsB, 'pinned')
    snapCalls[1].def.resolve(apiOk({ cwd: wsB, backendId: 'markdown', rev: 5, snapshot: { issues: [] }, updatedAt: 500 }))
    await swB
    snapCalls[0].def.resolve(apiOk({ cwd: wsA, backendId: 'markdown', rev: 1, snapshot: { issues: [] }, updatedAt: 100 }))
    await swA
    assert.equal(store.getWorkspaceBucket(wsA)?.snapshot, null)
    assert.equal(store.getWorkspaceBucket(wsB)?.rev, 5)

    // 1.4b 同代次重连：旧读滞后不得回滚新读 rev
    const pRefresh = sync.refreshCurrent(false)
    await flushTicks(2)
    const staleSnap = snapCalls[snapCalls.length - 1]
    for (const fn of recovered) fn()
    const freshSnap = snapCalls[snapCalls.length - 1]
    assert.notEqual(staleSnap, freshSnap)
    freshSnap.def.resolve(apiOk({ cwd: wsB, backendId: 'markdown', rev: 11, snapshot: { issues: [] }, updatedAt: 1100 }))
    staleSnap.def.resolve(apiOk({ cwd: wsB, backendId: 'markdown', rev: 6, snapshot: { issues: [] }, updatedAt: 600 }))
    await pRefresh
    await flushTicks(2)
    assert.equal(store.getWorkspaceBucket(wsB)?.rev, 11)

    // 1.4c 慢轮询不阻塞新代次，滞后旧代次 changes 被丢弃
    const pollOld = sync.pollOnce()
    const swA2 = sync.switchWorkspace(wsA, 'pinned')
    snapCalls[snapCalls.length - 1].def.resolve(apiOk({ cwd: wsA, backendId: 'markdown', rev: 2, snapshot: { issues: [] }, updatedAt: 200 }))
    await swA2
    const pollNew = sync.pollOnce()
    assert.equal(changesCalls.length, 2)
    changesCalls[1].def.resolve(apiOk({ cwd: wsA, rev: 3, changed: false, unchanged: true }))
    await pollNew
    changesCalls[0].def.resolve(apiOk({ cwd: wsB, rev: 99, changed: false, unchanged: true }))
    await pollOld
    assert.equal(store.getWorkspaceBucket(wsA)?.rev, 3)
    assert.equal(store.getWorkspaceBucket(wsB)?.rev, 11)

    // 1.4d 过期 workspace.list 不得将活跃工作区拉回旧仓
    const syncList = sync.syncToHostWorkspace()
    const swB2 = sync.switchWorkspace(wsB, 'pinned')
    snapCalls[snapCalls.length - 1].def.resolve(apiOk({ cwd: wsB, backendId: 'markdown', rev: 12, snapshot: { issues: [] }, updatedAt: 1200 }))
    await swB2
    listCalls[listCalls.length - 1].resolve(apiOk({
      workspaces: [{ cwd: wsA, name: 'alpha', backendId: 'markdown', active: true }],
      resolvedCwd: wsA,
    }))
    await syncList
    assert.equal(store.getState().view.activeCwd, wsB)
    sync.stop()
  })

  it('1.5 logSummary 缺文件省略、有界尾读与零凭据泄露（临时目录 finally 清理）', async () => {
    const fakeGh = 'ghp_s12secret0123456789abcdef'
    const fakeGl = 'glpat-s12secret0123456789ab'
    const fakeHex = 'c'.repeat(64)
    const today = formatLocalLogDate()

    await withTempDir('msd-s12-logs-', async (dataDir) => {
      const cacheDir = path.join(dataDir, 'cache')
      const assembly = {
        instanceId: 's12-logs',
        startedAt: Date.now(),
        runtime: { nodeVersion: process.versions.node, electronVersion: null, sqliteAvailable: true },
        ports: {
          env: { pluginVersion: '2.0.0-s12', pluginRoot: dataDir, dataDir, cacheDir },
          fs: {},
          process: { spawn: () => ({ done: Promise.resolve({ exitCode: 0 }) }) },
        },
        attention: { getActiveRoots: () => [] },
        hostAccess: { getGateStats: () => ({}) },
        platform: { openFolder: async () => ({ ok: true }) },
        settings: {
          handleGetSettings: async () => ({ ok: true, value: { version: 1 } }),
          handleSetSettings: async ({ patch }: { patch: Record<string, unknown> }) => ({ ok: true, value: patch }),
        },
        logger: {
          isEnabled: () => false,
          log: () => {},
          getSwitchState: async () => ({ effective: false, enabled: false }),
        },
      } as never

      const svc = createSettingsLogsService(assembly)
      const missing = await svc.logsStatus()
      assert.equal(missing.ok, true)
      assert.equal(missing.data.logSummary, undefined)

      // 写入回落 logs/ 并混入凭据、路径、危险事件名与坏行。
      const logsDir = path.join(cacheDir, 'logs')
      await fsp.mkdir(logsDir, { recursive: true })
      const entries = [
        JSON.stringify({ v: 3, ts: 100, level: 'info', event: 'chain.flow', fields: { auth: `Bearer ${fakeGh}`, p: 'C:\\Users\\alice\\key' } }),
        JSON.stringify({ v: 3, ts: 200, level: 'warn', event: 'read.degraded', fields: { tok: fakeGl } }),
        JSON.stringify({ v: 3, ts: 300, level: 'error', event: 'host.call.fail', fields: { raw: fakeHex, pw: 'password=s12-pw' } }),
        JSON.stringify({ v: 3, ts: 400, level: 'error', event: fakeGh }),
        JSON.stringify({ v: 3, ts: 450, level: 'warn', event: '../etc/shadow' }),
        '{not-json',
        '[1,2,3]',
      ]
      await fsp.writeFile(path.join(logsDir, `${today}.log`), `${entries.join('\n')}\n`, 'utf8')

      const normal = await svc.logsStatus()
      assert.equal(normal.ok, true)
      assert.ok(normal.data.logSummary)
      assert.deepEqual(normal.data.logSummary.counts, { info: 1, warn: 2, error: 2 })
      assert.equal(normal.data.logSummary.truncated, undefined)
      const serialized = JSON.stringify(normal.data.logSummary)
      for (const secret of [fakeGh, fakeGl, fakeHex, 's12-pw', 'alice', 'shadow']) {
        assert.equal(serialized.includes(secret), false, `logSummary 不得泄露敏感串 ${secret}`)
      }

      // logs-wf/ 优先且超大文件触发有界尾读。
      const wfDir = path.join(cacheDir, 'logs-wf')
      await fsp.mkdir(wfDir, { recursive: true })
      const filler = Array.from({ length: 60 }, (_, idx) => JSON.stringify({
        v: 3, ts: 10 + idx, level: 'info', event: 'filler.row', fields: { pad: 'z'.repeat(64) },
      }))
      const tail = JSON.stringify({ v: 3, ts: 8888, level: 'error', event: 'tail.crash', fields: { token: fakeGh } })
      await fsp.writeFile(path.join(wfDir, `${today}.log`), `${[...filler, tail].join('\n')}\n`, 'utf8')

      const bounded = await createSettingsLogsService(assembly, { maxSummaryBytes: 1200 }).logsStatus()
      assert.equal(bounded.ok, true)
      assert.ok(bounded.data.logSummary)
      assert.equal(bounded.data.logSummary.truncated, true)
      assert.equal(bounded.data.logSummary.latestErrorTs, 8888)
      assert.ok(bounded.data.logSummary.totalLines < filler.length + 1)
      assert.equal(JSON.stringify(bounded.data.logSummary).includes(fakeGh), false)
    })
  })
})

// ---------------------------------------------------------------------------
// 2. 主壳与共享原语（S03 / S04）
// ---------------------------------------------------------------------------

describe('S12-2：主壳导航无障碍、菜单键盘流、安全代码块与双语文案对齐（S03 / S04）', () => {
  it('2.1 ms-tabbar 完整 WAI-ARIA 契约与 ArrowLeft/ArrowRight/Home/End 循环漫游', async () => {
    await withMiniDom(async ({ doc, mount }) => {
      const store = createClientStore({ initialTab: 'board' })
      const ws = 'D:\\repo\\s12-shell'
      store.setWorkspaces([{ cwd: ws, name: 's12-shell', backendId: 'markdown', active: true }], ws)
      store.setActiveWorkspace(ws, 'follow', 1)

      const Stub = () => React.createElement('div', null, 'stub')
      const root = ReactDOMClient.createRoot(mount as unknown as Element)
      try {
        await React.act(async () => {
          root.render(React.createElement(AppShell, {
            store,
            api: {
              getSwitchEpoch: () => 1,
              advanceSwitchEpoch: () => 2,
              getConnectionStatus: () => 'connected',
              subscribeConnection: () => () => {},
              subscribeRecovered: () => () => {},
              call: async () => ({ ok: false, error: { code: 'not_found', message: 'stub' } }),
              snapshotChanges: async () => ({ ok: false, error: { code: 'not_found', message: 'stub' } }),
              healthProbe: async () => ({ ok: false, error: { code: 'not_found', message: 'stub' } }),
              dispose: () => {},
            } as never,
            host: {
              getConversationId: () => null,
              getCapabilities: () => ({ canMessage: true, canContext: true, canReplaceContext: true, canNewSession: true, canOpenFile: true, hasHostBridge: true }),
              initWorkspaces: async () => [],
              subscribeWorkspaceChanges: () => () => {},
              setTabTitle: () => {},
              openFile: () => true,
              openExternal: () => true,
              openConversation: () => true,
              sendMessage: async () => ({ ok: true, via: 'message' }),
              replaceOrAddContext: async () => ({ ok: true, via: 'add-context' }),
              startConversation: async () => ({ ok: true, via: 'new-session' }),
              getActiveContextCommentId: () => null,
              dispose: () => {},
            } as never,
            sync: {
              start: async () => {},
              stop: () => {},
              isVisible: () => true,
              isFocused: () => true,
              isFocusedOnActiveProject: () => true,
              recheckVisibility: () => true,
              setContainerElement: () => {},
              switchWorkspace: async () => {},
              syncToHostWorkspace: async () => {},
              refreshCurrent: async () => {},
              applyWriteRev: async () => {},
              pollOnce: async () => {},
              refreshNotifications: async () => ({ ok: true }),
              ackNotifications: async () => true,
              updatePref: async () => true,
              addManualWorkspace: async () => {},
            } as never,
            featureOverrides: { board: Stub, mapV2: Stub, skills: Stub, checks: Stub, settings: Stub } as never,
          }))
        })

        const tablist = mount.querySelector('[role="tablist"]')!
        const tabs = mount.querySelectorAll('[role="tab"]')
        assert.equal(tabs.length, 5)
        assert.equal(tablist.getAttribute('aria-label'), '主导航页签')
        for (const tab of tabs) {
          const tid = tab.getAttribute('data-tab-id')
          assert.equal(tab.getAttribute('id'), `ms-tab-${tid}`)
          assert.equal(tab.getAttribute('aria-controls'), `ms-tabpanel-${tid}`)
        }
        assert.equal(tabs[0].getAttribute('tabindex'), '0')

        tabs[0].focus()
        await React.act(async () => { tabs[0].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowRight' })) })
        assert.equal(store.getState().view.activeTab, 'map-v2')
        assert.equal(doc.activeElement, tabs[1])
        assert.equal(mount.querySelector('[role="tabpanel"]')?.getAttribute('id'), 'ms-tabpanel-map-v2')

        await React.act(async () => { tabs[1].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'End' })) })
        assert.equal(store.getState().view.activeTab, 'settings')
        assert.equal(doc.activeElement, tabs[4])

        await React.act(async () => { tabs[4].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowRight' })) })
        assert.equal(store.getState().view.activeTab, 'board')
        assert.equal(doc.activeElement, tabs[0])

        await React.act(async () => { tabs[0].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowLeft' })) })
        assert.equal(store.getState().view.activeTab, 'settings')
        assert.equal(doc.activeElement, tabs[4])

        await React.act(async () => { tabs[4].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Home' })) })
        assert.equal(store.getState().view.activeTab, 'board')
        assert.equal(doc.activeElement, tabs[0])

        await React.act(async () => {
          tabs[0].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowRight', isComposing: true }))
          tabs[0].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 229 }))
        })
        assert.equal(store.getState().view.activeTab, 'board')

        await React.act(async () => { store.applyPrefsEntries({ [PREF_KEY_LOCALE]: 'en' }) })
        assert.equal(tablist.getAttribute('aria-label'), 'Primary navigation')
      } finally {
        await React.act(async () => { root.unmount() })
      }
    })
  })

  it('2.2 CardMoreMenu 方向键跳过禁用项、组词态保护与 Tab/Shift+Tab 收起', async () => {
    await withMiniDom(async ({ doc, mount }) => {
      const root = ReactDOMClient.createRoot(mount as unknown as Element)
      try {
        await React.act(async () => {
          root.render(React.createElement(CardMoreMenu, {
            testId: 's12-menu-trigger',
            ariaLabel: '更多操作',
            items: [
              { id: 'a', label: 'A', testId: 's12-mi-a', onClick: () => {} },
              { id: 'b', label: 'B(禁用)', testId: 's12-mi-b', disabled: true, onClick: () => {} },
              { id: 'c', label: 'C', testId: 's12-mi-c', onClick: () => {} },
            ],
          }))
        })

        const summary = mount.querySelector('[data-testid="s12-menu-trigger"]')!
        const details = summary.parentElement!
        const miA = mount.querySelector('[data-testid="s12-mi-a"]')!
        const miC = mount.querySelector('[data-testid="s12-mi-c"]')!

        await React.act(async () => {
          details.open = true
          details.dispatchEvent(new MiniEvent('toggle'))
          summary.focus()
        })

        await React.act(async () => { summary.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowDown' })) })
        assert.equal(doc.activeElement, miA)
        await React.act(async () => { miA.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowDown' })) })
        assert.equal(doc.activeElement, miC, '应跳过禁用的 B 项')
        await React.act(async () => { miC.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowUp' })) })
        assert.equal(doc.activeElement, miA)

        // 组词态下忽略 Tab 与方向键
        await React.act(async () => {
          miA.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Tab', isComposing: true }))
          miA.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowDown', keyCode: 229 }))
        })
        assert.equal(details.open, true)
        assert.equal(doc.activeElement, miA)

        const tabEv = new MiniKeyboardEvent('keydown', { key: 'Tab' })
        await React.act(async () => { miA.dispatchEvent(tabEv) })
        assert.equal(details.open, false)
        assert.equal(tabEv.defaultPrevented, false)

        await React.act(async () => {
          details.open = true
          details.dispatchEvent(new MiniEvent('toggle'))
          miC.focus()
        })
        const shiftTabEv = new MiniKeyboardEvent('keydown', { key: 'Tab', shiftKey: true })
        await React.act(async () => { miC.dispatchEvent(shiftTabEv) })
        assert.equal(details.open, false)
        assert.equal(shiftTabEv.defaultPrevented, false)
      } finally {
        await React.act(async () => { root.unmount() })
      }
    })
  })

  it('2.3 safe-markdown 代码块语言徽章安全过滤与 11 条双语文案键全链路对齐', async () => {
    const md = [
      '```ts', 'const x = 1', '```',
      '```c++', 'int y = 2;', '```',
      '```', 'no lang', '```',
      '```ts<script>alert(1)</script>', 'xss1', '```',
      '```js"onclick=alert(1)', 'xss2', '```',
      '```c#', 'unsafe', '```',
    ].join('\n')
    const html = renderToStaticMarkup(renderSafeMarkdown({ md }))
    assert.ok(html.includes('<div class="ms-md-code-wrap" data-lang="ts">'))
    assert.ok(html.includes('<span class="ms-md-code-lang">c++</span>'))
    assert.equal((html.match(/class="ms-md-code-wrap"/g) ?? []).length, 2)
    assert.equal(html.includes('<script>'), false)
    assert.equal(html.includes('onclick='), false)
    assert.equal(/#[0-9a-f]{3,6}\b/i.test(html), false)

    // S04：11 条 Wave A 新增键在 YAML、生成物与 runtime shellTr 之间全量对称。
    const waveAKeys: ReadonlyArray<{ family: string; key: string; placeholders: ReadonlyArray<string> }> = [
      { family: 'flow', key: 'detail.labelRemoveAria', placeholders: ['name'] },
      { family: 'flow', key: 'board.shortcutHint', placeholders: [] },
      { family: 'flow', key: 'board.activeFilterSummary', placeholders: ['shown', 'total'] },
      { family: 'flow', key: 'map.stageProgressAria', placeholders: [] },
      { family: 'panel', key: 'checks.copyFullReport', placeholders: [] },
      { family: 'panel', key: 'checks.copyFullReportOk', placeholders: [] },
      { family: 'panel', key: 'checks.healthSummaryAria', placeholders: [] },
      { family: 'word', key: 'logs.healthSummaryTitle', placeholders: [] },
      { family: 'word', key: 'logs.healthClean', placeholders: [] },
      { family: 'word', key: 'logs.healthWarnCount', placeholders: ['count'] },
      { family: 'word', key: 'skills.matchCount', placeholders: ['count'] },
    ]
    const copyConfig = readCopyConfig(REPO_ROOT)
    const timeValues = readTimeValues(REPO_ROOT)
    assert.deepEqual(validateCopyConfig(copyConfig, timeValues), [])

    const generatedAbs = path.join(REPO_ROOT, WEB_LOCALE_DATA_REL)
    assert.equal(fsSync.readFileSync(generatedAbs, 'utf8'), renderWebLocaleData(copyConfig, timeValues) + '\n')

    for (const spec of waveAKeys) {
      const fam = copyConfig.families.find((f) => f.family === spec.family)
      assert.ok(fam, `缺少词族 ${spec.family}`)
      for (const lang of ['zh', 'en'] as const) {
        const raw = fam.texts[lang]?.[spec.key]
        assert.equal(typeof raw, 'string')
        assert.ok(raw.trim().length > 0)
        const resolved = resolveTimeTokens(raw, timeValues).text
        assert.deepEqual(collectPlaceholderNames(resolved).slice().sort(), spec.placeholders.slice().sort())
        const sampleVars: Record<string, string | number> = { name: 'bug', shown: 2, total: 5, count: 3 }
        const rendered = shellTr(lang, spec.key, sampleVars)
        assert.notEqual(rendered, spec.key, `${lang}/${spec.key} 应成功解析`)
      }
    }
  })
})

// ---------------------------------------------------------------------------
// 3. 四项核心交互流（S05–S08）
// ---------------------------------------------------------------------------

describe('S12-3：任务板、探索地图 V2、技能页与内联双组件端到端交互流（S05–S08）', () => {
  it('3.1 任务板（S05）：/ 与 n 快捷键、筛选计数摘要重置与单点 role="alert" 收敛', async () => {
    await withMiniDom(async ({ win, mount }) => {
      const cwd = 'd:\\demo\\s12-board'
      const store = createClientStore({ initialTab: 'board' })
      store.setActiveWorkspace(cwd, 'follow', 1)
      store.applySnapshotRead(cwd, {
        cwd, rev: 1, backendId: 'markdown', updatedAt: Date.now(),
        snapshot: {
          maps: [{ key: '1', effortId: 'm1', type: 'map', state: 'OPEN', title: 'Map A', labels: ['wayfinder:map'] }],
          issues: [
            { key: '2', effortId: 's1', type: 'spec', state: 'OPEN', title: 'Spec B', labels: ['alpha'] },
            { key: '3', effortId: 'e1', type: 'issue', state: 'OPEN', title: 'Bug C', labels: ['bug'] },
          ],
        },
      })
      const mainWrap = win.document.createElement('div')
      mainWrap.className = 'ms-main'
      win.document.body.appendChild(mainWrap)
      mainWrap.appendChild(mount)

      const root = ReactDOMClient.createRoot(mount as unknown as Element)
      try {
        await React.act(async () => {
          root.render(React.createElement(BoardFeature, {
            store,
            api: { getSwitchEpoch: () => 1, call: async () => ({ ok: true, data: {} }) } as never,
            sync: { refreshCurrent: async () => {}, applyWriteRev: async () => {} } as never,
            host: { openExternal: () => {}, openFile: () => {} } as never,
            locale: 'zh',
            tr: makeTr('zh') as never,
            renderPrompt: ((id: string) => id) as never,
            activeCwd: cwd,
            flashToast: () => {},
            deliverPrompt: async () => ({ ok: true } as never),
            navigateTab: () => {},
          }))
          await flushMicrotasks()
        })

        // 筛选计数摘要与一键重置。
        const summary = () => mount.querySelector('[data-testid="board-filter-summary"]')?.textContent ?? ''
        assert.equal(summary(), shellTr('zh', 'board.activeFilterSummary', { shown: 3, total: 3 }))
        await React.act(async () => { mount.querySelector('[data-testid="quick-filter-bug"]')?.click(); await flushMicrotasks() })
        assert.equal(summary(), shellTr('zh', 'board.activeFilterSummary', { shown: 1, total: 3 }))
        await React.act(async () => { mount.querySelector('[data-testid="board-clear-filters-btn"]')?.click(); await flushMicrotasks() })
        assert.equal(summary(), shellTr('zh', 'board.activeFilterSummary', { shown: 3, total: 3 }))

        // 组词态、修饰键跳过；正常 `/` 聚焦搜索；输入态按 `n` 跳过；失焦按 `n` 打开新建。
        const searchInput = mount.querySelector('[data-testid="board-search-input"]') as MiniInputElement
        await React.act(async () => {
          win.key({ key: '/', isComposing: true })
          win.key({ key: '/', ctrlKey: true })
          win.key({ key: 'n', metaKey: true })
          await flushMicrotasks()
        })
        assert.notEqual(win.document.activeElement, searchInput)
        assert.equal(mount.querySelector('[data-testid="create-ticket-form"]'), null)

        await React.act(async () => { win.key({ key: '/' }); await flushMicrotasks() })
        assert.equal(win.document.activeElement, searchInput)
        await React.act(async () => { win.key({ key: 'n' }, searchInput); await flushMicrotasks() })
        assert.equal(mount.querySelector('[data-testid="create-ticket-form"]'), null)

        searchInput.blur()
        await React.act(async () => { win.key({ key: 'n' }); await flushMicrotasks() })
        assert.ok(mount.querySelector('[data-testid="create-ticket-form"]'))

        // 单点 role="alert" 收敛：CreateTicketForm / TicketDetail / LabelColorsDrawer 写失败 0 次 toast。
        const toasts: string[] = []
        await React.act(async () => {
          root.render(React.createElement(CreateTicketForm, {
            activeCwd: cwd,
            api: { getSwitchEpoch: () => 1, call: async () => ({ ok: false, error: { code: 'E', message: 'fail' } }) } as never,
            sync: { applyWriteRev: async () => {} } as never,
            locale: 'zh',
            tr: makeTr('zh') as never,
            availableLabels: [],
            containers: [],
            onCancel: () => {},
            onCreated: () => {},
            flashToast: (m: string) => toasts.push(m),
          }))
          await flushMicrotasks()
        })
        await setControlValue(mount.querySelector('[data-testid="create-title-input"]')!, 'S12 Fail', React.act)
        await React.act(async () => { mount.querySelector('[data-testid="create-submit-btn"]')?.click(); await flushMicrotasks(8) })
        assert.equal(mount.querySelector('[data-testid="create-submit-error"]')?.getAttribute('role'), 'alert')
        assert.equal(toasts.length, 0)

        await React.act(async () => {
          root.render(React.createElement(TicketDetail, {
            item: {
              id: 'e1:3', key: '3', effortId: 'e1', kind: 'issue', state: 'open', title: 'Bug C', url: '',
              labels: [{ name: 'bug', color: 'dc2626' }], labelNamesLower: ['bug'],
              assignees: [], blockedBy: [], isBlocked: false, isTakeable: true, isBug: true, isDiagnostic: false,
              progressPercent: null, childTotal: 0, childClosed: 0, commentCount: 0,
            },
            activeCwd: cwd,
            api: {
              getSwitchEpoch: () => 1,
              call: async (url: string, body?: Record<string, unknown>) => {
                if (url === '/api/v1/tickets.detail') return { ok: true, data: { ticket: { body: 'b', state: 'open', labels: ['bug'], comments: [] } } }
                if (url === '/api/v1/tickets.comments' && body?.action === 'list') return { ok: true, data: { comments: [] } }
                return { ok: false, error: { code: 'E', message: 'write err' } }
              },
            } as never,
            sync: { applyWriteRev: async () => {} } as never,
            host: { openExternal: () => {}, openFile: () => {} } as never,
            locale: 'zh',
            tr: makeTr('zh') as never,
            renderPrompt: ((id: string) => id) as never,
            commentDraft: 'Draft',
            colorByLabelLower: {},
            onUpdateCommentDraft: () => {},
            onCloseDetail: () => {},
            onDeliverPrompt: async () => ({ ok: true } as never),
            flashToast: (m: string) => toasts.push(m),
          }))
          await flushMicrotasks(8)
        })
        assert.equal(
          mount.querySelector('[data-testid="detail-remove-label-bug"]')?.getAttribute('aria-label'),
          shellTr('zh', 'detail.labelRemoveAria', { name: 'bug' }),
        )
        await React.act(async () => { mount.querySelector('[data-testid="detail-toggle-state-btn"]')?.click(); await flushMicrotasks(8) })
        assert.equal(mount.querySelector('[data-testid="detail-error-banner"]')?.getAttribute('role'), 'alert')
        assert.equal(toasts.length, 0)

        await React.act(async () => {
          root.render(React.createElement(LabelColorsDrawer, {
            activeCwd: cwd,
            store,
            locale: 'zh',
            tr: makeTr('zh') as never,
            onClose: () => {},
            flashToast: (m: string) => toasts.push(m),
            api: {
              getSwitchEpoch: () => 1,
              call: async (url: string) => {
                if (url === '/api/v1/workspace.labelColors.list') return { ok: true, data: { rows: [{ name: 'bug', color: 'dc2626', description: 'Defect' }] } }
                return { ok: false, error: { code: 'E', message: 'save err' } }
              },
            } as never,
          }))
          await flushMicrotasks(8)
        })
        const colorInput = mount.querySelector('[data-testid="label-color-input-bug"]')!
        assert.equal(/hex/i.test(colorInput.getAttribute('aria-label') ?? ''), false)
        await setControlValue(colorInput, '22aa55', React.act)
        await React.act(async () => { mount.querySelector('[data-testid="label-colors-save-btn"]')?.click(); await flushMicrotasks(8) })
        assert.equal(mount.querySelector('[data-testid="label-colors-status"]')?.getAttribute('role'), 'alert')
        assert.equal(toasts.length, 0)
      } finally {
        await React.act(async () => { root.unmount() })
      }
    })
  })

  it('3.2 探索地图 V2（S06）：三段进度条、卡片方向键与抽屉单点错误播报', async () => {
    const seg = computeStageBarSegments({ total: 3, closed: 1, blocked: 1, doing: 1, ready: 0 })
    assert.deepEqual(seg, { doneCount: 1, blockedCount: 1, openCount: 1, donePct: 33.33, blockedPct: 33.33, openPct: 33.34 })

    await withMiniDom(async ({ win, mount }) => {
      const root = ReactDOMClient.createRoot(mount as unknown as Element)
      try {
        const model = mapDetailPageModelOf({
          map: { type: 'map', key: '10', number: 10, title: 'S12 地图', destination: '' },
          bucket: {
            mode: 'real',
            items: [
              { key: '1', number: 1, title: '完成项', state: 'CLOSED' },
              { key: '2', number: 2, title: '阻塞项', state: 'OPEN', labels: ['wayfinder:task'], blockedBy: [3] },
              { key: '3', number: 3, title: '待办项', state: 'OPEN', labels: ['wayfinder:research'] },
              { key: '4', number: 4, title: '在办项', state: 'OPEN', labels: ['wayfinder:task'], claimedBy: 'bob' },
            ],
          },
          cardIdPrefix: 's12-map',
          effortId: 'demo',
          actionOf: (r) => ctrlMod.sourceActionOfRow(r),
          textOf: makeTr('zh'),
        })

        await React.act(async () => {
          root.render(React.createElement(MapProfileHeader, {
            profile: model.profile,
            counts: model.counts,
            feed: model.feed,
            locale: 'zh',
            tr: makeTr('zh'),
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
        const bar = mount.querySelector('[data-testid="map-v2-stage-bar"]')!
        assert.equal(bar.getAttribute('role'), 'group')
        assert.equal(bar.getAttribute('aria-label'), shellTr('zh', 'map.stageProgressAria'))
        assert.equal(mount.querySelector('.ms-stage-seg--done')?.style.width, '25%')
        assert.equal(mount.querySelector('.ms-stage-seg--blocked')?.style.width, '25%')
        assert.equal(mount.querySelector('.ms-stage-seg--open')?.style.width, '50%')
        assert.equal(mount.querySelector('[data-testid="map-v2-progress-track"]')?.getAttribute('role'), 'progressbar')

        // 卡片方向键循环移焦与抽屉打开/组词态跳过。
        assert.equal(shouldHandleCardArrowKey({ key: 'ArrowDown' }, true), null)
        assert.equal(shouldHandleCardArrowKey({ key: 'ArrowDown', isComposing: true }, false), null)
        await React.act(async () => {
          root.render(React.createElement(TicketCardWall, { model, locale: 'zh', tr: makeTr('zh'), drawerOpen: false }))
        })
        const cards = mount.querySelectorAll('.ms-map-card')
        assert.equal(cards.length, 4)
        cards[0].focus()
        await React.act(async () => { cards[0].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowDown' })) })
        assert.equal(win.document.activeElement, cards[1])
        await React.act(async () => { cards[1].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowUp' })) })
        assert.equal(win.document.activeElement, cards[0])
        await React.act(async () => { cards[0].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowUp' })) })
        assert.equal(win.document.activeElement, cards[3])

        // 抽屉标签/评论/状态失败均仅渲染 1 个 role="alert"。
        await React.act(async () => {
          root.render(React.createElement(MapTicketDetailDrawer, {
            activeCwd: '/repo',
            ticketKey: '10',
            fallbackTitle: 'S12 票',
            fallbackUrl: '',
            scope: { effort: 'demo' },
            containerKind: 'map',
            locale: 'zh',
            tr: makeTr('zh'),
            api: {
              getSwitchEpoch: () => 1,
              call: async (route: string) => {
                if (route === '/api/v1/tickets.detail') {
                  return {
                    ok: true,
                    data: { ticket: { key: '10', title: 'S12 票', state: 'OPEN', body: '正文', labels: [{ name: 'wayfinder:task', color: '2563eb' }], comments: [] } },
                  }
                }
                return { ok: false, error: { code: 'internal', message: '写入失败' } }
              },
            } as never,
            sync: { applyWriteRev: async () => {} } as never,
            host: { openExternal: () => {}, openFile: () => {} } as never,
            promptText: 'run',
            actionLabel: '执行',
            actionDisabled: false,
            onClose: () => {},
            onDeliverPrompt: async () => ({ ok: true, via: 'message' as const }),
            flashToast: () => {},
          }))
          await flushTicks(3)
        })
        await setControlValue(mount.querySelector('[data-testid="map-v2-detail-add-label-input"]')!, 'extra', React.act)
        await React.act(async () => { mount.querySelector('[data-testid="map-v2-detail-add-label-btn"]')?.click(); await flushTicks(3) })
        assert.equal(mount.querySelectorAll('[role="alert"]').length, 1)
        assert.equal(mount.querySelectorAll('[role="alert"]')[0].getAttribute('data-testid'), 'map-v2-detail-label-error')

        await setControlValue(mount.querySelector('[data-testid="map-v2-detail-comment-input"]')!, 'cmt', React.act)
        await React.act(async () => {
          mount.querySelector('.ms-comment-form')?.dispatchEvent(new MiniEvent('submit', { bubbles: true, cancelable: true }))
          await flushTicks(3)
        })
        assert.equal(mount.querySelectorAll('[role="alert"]').length, 1)
        assert.equal(mount.querySelectorAll('[role="alert"]')[0].getAttribute('data-testid'), 'map-v2-detail-comment-error')

        await React.act(async () => { mount.querySelector('[data-testid="map-v2-detail-toggle-state-btn"]')?.click(); await flushTicks(3) })
        assert.equal(mount.querySelectorAll('[role="alert"]').length, 1)
        assert.equal(mount.querySelectorAll('[role="alert"]')[0].getAttribute('data-testid'), 'map-v2-detail-error')
      } finally {
        await React.act(async () => { root.unmount() })
      }
    })
  })

  it('3.3 技能页（S07）：匹配计数、安全 <mark> 转义、列表方向键与 TOC aria-current="location"', async () => {
    assert.equal(escapeRegExp('(a+b)[c]?'), '\\(a\\+b\\)\\[c\\]\\?')
    assert.deepEqual(splitSearchHighlights('Wayfinder', 'way'), [
      { text: 'Way', matched: true },
      { text: 'finder', matched: false },
    ])
    assert.equal(JSON.stringify(renderHighlightedText('<img onerror=1>', '<img')).includes('dangerouslySetInnerHTML'), false)

    await withMiniDom(async ({ win, mount }) => {
      const root = ReactDOMClient.createRoot(mount as unknown as Element)
      const items = [
        { name: 'wayfinder', importance: 'core' as const, recommended: false, installed: true, source: 'plugin', path: '/p/wayfinder' },
        { name: 'to-spec', importance: 'common' as const, recommended: false, installed: true, source: 'plugin', path: '/p/to-spec' },
      ]
      try {
        await React.act(async () => {
          root.render(React.createElement(SkillsList, {
            items,
            locale: 'zh',
            tr: makeTr('zh'),
            loading: false,
            error: null,
            onReload: () => {},
            onOpenDetail: () => {},
            onTrigger: () => {},
          }))
        })

        const input = mount.querySelector('[data-testid="skills-search-input"]') as MiniInputElement
        await setControlValue(input, 'way', React.act)
        const countEl = mount.querySelector('[data-testid="skills-match-count"]')!
        assert.equal(countEl.getAttribute('aria-live'), 'polite')
        assert.equal(countEl.textContent, shellTr('zh', 'skills.matchCount', { count: 1 }))
        assert.ok(mount.querySelectorAll('mark.ms-search-mark').some((m) => m.textContent.toLowerCase() === 'way'))

        await setControlValue(input, '.*+?(<script>alert(1)</script>)', React.act)
        assert.equal(mount.querySelector('[data-testid="skills-match-count"]')?.textContent, shellTr('zh', 'skills.matchCount', { count: 0 }))
        assert.equal(mount.querySelectorAll('script').length, 0)

        await setControlValue(input, '', React.act)
        const b0 = mount.querySelector('[data-testid="skill-detail-btn-wayfinder"]')!
        const b1 = mount.querySelector('[data-testid="skill-detail-btn-to-spec"]')!
        b0.focus()
        b0.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowDown' }))
        assert.equal(win.document.activeElement, b1)
        b1.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Home' }))
        assert.equal(win.document.activeElement, b0)

        // TOC 点击与滚动活跃项更新。
        const layer = {
          layerId: 1, skillName: 'wayfinder', phase: 'ready' as const, bodyLang: 'en' as const,
          en: '## Alpha\nIntro.\n\n## Beta\nDetail.',
          zh: null, path: '/p/wayfinder/SKILL.md', pathZh: null, errorMessage: null, copied: false,
        }
        await React.act(async () => {
          root.render(React.createElement(SkillDetailReader, {
            layer, stack: [layer], stackDepth: 1, locale: 'zh', tr: makeTr('zh'),
            onClose: () => {}, onRetry: () => {}, onToggleLang: () => {},
            onCopyPath: () => {}, onTrigger: () => {}, onOpenSkill: () => {},
          }))
        })
        const toc0 = () => mount.querySelector('[data-testid="skill-toc-item-0"]')!
        const toc1 = () => mount.querySelector('[data-testid="skill-toc-item-1"]')!
        const body = mount.querySelector('[data-testid="skill-detail-body"]')!
        ;(mount.querySelector('[data-heading-idx="0"]')!).offsetTop = 60
        ;(mount.querySelector('[data-heading-idx="1"]')!).offsetTop = 300

        await React.act(async () => { toc0().click() })
        assert.equal(toc0().getAttribute('aria-current'), 'location')
        assert.equal(toc0().classList.contains('ms-skills-toc-active'), true)

        await React.act(async () => {
          body.scrollTop = 300
          body.dispatchEvent(new MiniEvent('scroll', { bubbles: true }))
        })
        assert.equal(toc1().getAttribute('aria-current'), 'location')
        assert.equal(toc1().classList.contains('ms-skills-toc-active'), true)
        assert.equal(toc0().getAttribute('aria-current'), null)

        await React.act(async () => {
          body.scrollTop = 0
          body.dispatchEvent(new MiniEvent('scroll', { bubbles: true }))
        })
        assert.equal(toc0().getAttribute('aria-current'), null)
        assert.equal(toc1().getAttribute('aria-current'), null)
      } finally {
        await React.act(async () => { root.unmount() })
      }
    })
  })

  it('3.4 内联双组件（S08）：优先级进度条钳制、Home/End 导航、长工作区名 title 与产物同步', () => {
    assert.equal(clampPriorityScore(-4), 0)
    assert.equal(clampPriorityScore(15), 10)
    assert.equal(clampPriorityScore(Number.NaN), 0)
    assert.equal(clampPriorityScore(Number.POSITIVE_INFINITY), 10)
    assert.equal(clampPriorityPercent(7.25), 72.5)
    assert.equal(resolvePriorityTone(9), 'high')
    assert.equal(resolvePriorityTone(6), 'mid')
    assert.equal(resolvePriorityTone(2), 'low')

    assert.equal(resolveSuggestNextIndex('Home', 2, 4), 0)
    assert.equal(resolveSuggestNextIndex('End', 0, 4), 3)
    assert.equal(resolveSuggestNextIndex('ArrowRight', 3, 4), 0)
    assert.equal(resolveToolbarNextIndex('Home', 4, 6), 0)
    assert.equal(resolveToolbarNextIndex('End', 0, 6), 5)

    // 验证 status-bar handleToolbarKeyDown 在组词态/修饰键下跳过，正常 Home/End 移焦。
    const prevDoc = (globalThis as { document?: unknown }).document
    try {
      const focused: string[] = []
      const btns = ['b0', 'b1', 'b2'].map((id) => ({ id, focus: () => focused.push(id) }))
      const dispatch = (key: string, activeIdx: number, extra?: { ctrlKey?: boolean; isComposing?: boolean }) => {
        let prevented = false
        ;(globalThis as { document?: unknown }).document = { activeElement: btns[activeIdx] }
        handleToolbarKeyDown({
          key,
          ctrlKey: Boolean(extra?.ctrlKey),
          metaKey: false,
          altKey: false,
          nativeEvent: { isComposing: Boolean(extra?.isComposing) },
          currentTarget: { querySelectorAll: () => btns },
          preventDefault: () => { prevented = true },
        } as never)
        return prevented
      }
      assert.equal(dispatch('Home', 2, { ctrlKey: true }), false)
      assert.equal(dispatch('End', 0, { isComposing: true }), false)
      assert.equal(dispatch('Home', 2), true)
      assert.equal(dispatch('End', 0), true)
      assert.deepEqual(focused, ['b0', 'b2'])
    } finally {
      if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document
      else (globalThis as { document?: unknown }).document = prevDoc
    }

    const longRepo = 'extraordinary-long-repository-name-for-ellipsis-verification'
    assert.equal(
      buildWorkspaceBrandTitle(longRepo, 'markdown', 'D:/code/long-repo'),
      `${longRepo}（本地文档）\nD:/code/long-repo`,
    )
    assert.equal(buildWorkspaceBrandTitle(' ', 'gitea', ''), 'MattSkills（Gitea）')

    const suggestHtml = fsSync.readFileSync(path.join(REPO_ROOT, 'dist', 'ui-suggest.html'), 'utf8')
    const statusHtml = fsSync.readFileSync(path.join(REPO_ROOT, 'dist', 'ui-status.html'), 'utf8')
    assert.ok(suggestHtml.includes('ag-sug-prio-track'))
    assert.ok(suggestHtml.includes('ag-sug-prio-fill'))
    assert.ok(statusHtml.includes('ag-sb-repo'))
    assert.ok(statusHtml.includes('text-overflow:ellipsis'))
  })
})
