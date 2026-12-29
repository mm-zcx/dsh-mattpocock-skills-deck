/**
 * tests/phase2-t7-web-settings.test.mts
 *
 * 阶段二票 #07 原生设置、动作模板、共享持久化偏好与诊断日志页签端到端验收测试：
 *   1. 禁用 window.localStorage（抛错）前提下，切换语言、发送模式、侧栏状态条位置与中间自动状态条开关
 *      全部写入 `/api/v1/prefs.set` 且重新读取 `/api/v1/prefs.get` 与磁盘 `ui-prefs.json` 完整落盘；
 *   2. 查看整机本机设置与动作模板（中/英随 locale 切换默认文案），编辑模板覆盖后调用
 *      `/api/v1/settings.set` 保存并能通过 `/api/v1/settings.get` 读回，再验证恢复默认；
 *   3. 完整走通诊断日志：`logs.status` 读取 → `logs.switch.set` 切换开关 → `logs.export` 落盘在
 *      `${dataDir}/cache` 内且 DOM 中不存在任何 `<a download>` → 复制路径与剪贴板兜底 → `logs.openDir` 与 `logs.clear` 闭环通过。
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

// 注册测试内 .tsx 即时转译钩子，使 Node 24 可直接加载 AppShell.tsx 与 React.lazy 设置分包
let tsxHookRegistered = false
if (!tsxHookRegistered) {
  tsxHookRegistered = true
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
          // 回落默认解析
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
}

// ---------------------------------------------------------------------------
// 轻量零依赖 DOM 夹具（专供 Node 24 下运行真实 React 19 createRoot + act）
// ---------------------------------------------------------------------------

function camelToKebab(name: string): string {
  if (name.startsWith('--')) return name
  return name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
}

class MiniStyle {
  private readonly props = new Map<string, string>()
  constructor() {
    return new Proxy(this, {
      get(target, prop) {
        if (typeof prop === 'symbol' || prop in target) {
          const val = Reflect.get(target, prop)
          return typeof val === 'function' ? val.bind(target) : val
        }
        return target.getPropertyValue(camelToKebab(String(prop)))
      },
      set(target, prop, value) {
        if (typeof prop === 'symbol' || prop in target) return Reflect.set(target, prop, value)
        target.setProperty(camelToKebab(String(prop)), value == null ? '' : String(value))
        return true
      },
    })
  }
  get cssText(): string {
    return Array.from(this.props.entries()).map(([k, v]) => `${k}:${v}`).join(';')
  }
  set cssText(raw: string) {
    this.props.clear()
    for (const part of String(raw || '').split(';')) {
      const idx = part.indexOf(':')
      if (idx <= 0) continue
      const k = part.slice(0, idx).trim()
      const v = part.slice(idx + 1).trim()
      if (k && v) this.props.set(k, v)
    }
  }
  setProperty(name: string, value: string | null): void {
    const k = camelToKebab(String(name).trim())
    const v = value == null ? '' : String(value).trim()
    if (!v) this.props.delete(k)
    else this.props.set(k, v)
  }
  getPropertyValue(name: string): string {
    return this.props.get(camelToKebab(String(name).trim())) ?? ''
  }
  removeProperty(name: string): string {
    const k = camelToKebab(String(name).trim())
    const prev = this.props.get(k) ?? ''
    this.props.delete(k)
    return prev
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
  composedPath(): unknown[] { return this.target ? [this.target] : [] }
}

class MiniNode {
  readonly nodeType: number
  readonly nodeName: string
  ownerDocument: MiniDocument | null
  parentNode: MiniNode | null = null
  childNodes: MiniNode[] = []
  private listeners = new Map<string, Array<{ fn: (e: MiniEvent) => void; capture: boolean }>>()

  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDocument | null) {
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.ownerDocument = ownerDocument
  }
  get parentElement(): MiniElement | null {
    return this.parentNode && this.parentNode.nodeType === 1 ? (this.parentNode as MiniElement) : null
  }
  get firstChild(): MiniNode | null { return this.childNodes[0] ?? null }
  get lastChild(): MiniNode | null { return this.childNodes[this.childNodes.length - 1] ?? null }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length ? this.parentNode.childNodes[idx + 1] : null
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx > 0 ? this.parentNode.childNodes[idx - 1] : null
  }
  get isConnected(): boolean {
    let cur: MiniNode | null = this
    while (cur) { if (cur.nodeType === 9) return true; cur = cur.parentNode }
    return false
  }
  appendChild<T extends MiniNode>(child: T): T { return this.insertBefore(child, null) }
  insertBefore<T extends MiniNode>(child: T, refNode: MiniNode | null): T {
    if (child.nodeType === 11) {
      for (const item of [...child.childNodes]) this.insertBefore(item, refNode)
      return child
    }
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    if (refNode) {
      const idx = this.childNodes.indexOf(refNode)
      if (idx >= 0) this.childNodes.splice(idx, 0, child)
      else this.childNodes.push(child)
    } else {
      this.childNodes.push(child)
    }
    return child
  }
  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child)
    if (idx >= 0) { this.childNodes.splice(idx, 1); child.parentNode = null }
    return child
  }
  replaceChild<T extends MiniNode>(newChild: MiniNode, oldChild: T): T {
    this.insertBefore(newChild, oldChild)
    this.removeChild(oldChild)
    return oldChild
  }
  remove(): void { this.parentNode?.removeChild(this) }
  contains(other: MiniNode | null): boolean {
    let cur: MiniNode | null = other
    while (cur) { if (cur === this) return true; cur = cur.parentNode }
    return false
  }
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join('') }
  set textContent(val: string) {
    for (const c of [...this.childNodes]) c.parentNode = null
    this.childNodes = []
    if (val !== '' && val != null && this.ownerDocument) {
      this.appendChild(this.ownerDocument.createTextNode(String(val)))
    }
  }
  addEventListener(type: string, fn: (e: MiniEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const list = this.listeners.get(type) ?? []
    list.push({ fn, capture })
    this.listeners.set(type, list)
  }
  removeEventListener(type: string, fn: (e: MiniEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const list = this.listeners.get(type)
    if (!list) return
    this.listeners.set(type, list.filter((x) => !(x.fn === fn && x.capture === capture)))
  }
  dispatchEvent(event: MiniEvent): boolean {
    if (!event.target) event.target = this
    const path: MiniNode[] = []
    let cur: MiniNode | null = this
    while (cur) { path.push(cur); cur = cur.parentNode }
    const win = this.ownerDocument?.defaultView
    if (win) path.push(win as unknown as MiniNode)

    for (let i = path.length - 1; i >= 0; i--) {
      if (event.propagationStopped) break
      const node = path[i]
      event.currentTarget = node
      const entries = (node instanceof MiniNode ? node.listeners.get(event.type) : (win?._listeners.get(event.type))) ?? []
      for (const item of [...entries]) {
        if (!item.capture) continue
        item.fn(event)
        if (event.immediateStopped) break
      }
    }
    const bubbleLimit = event.bubbles ? path.length : 1
    for (let i = 0; i < bubbleLimit; i++) {
      if (event.propagationStopped) break
      const node = path[i]
      event.currentTarget = node
      const entries = (node instanceof MiniNode ? node.listeners.get(event.type) : (win?._listeners.get(event.type))) ?? []
      for (const item of [...entries]) {
        if (item.capture) continue
        item.fn(event)
        if (event.immediateStopped) break
      }
    }
    return !event.defaultPrevented
  }
}

class MiniText extends MiniNode {
  private _data: string
  constructor(data: string, doc: MiniDocument) { super(3, '#text', doc); this._data = String(data) }
  get data(): string { return this._data }
  set data(v: string) { this._data = String(v) }
  get nodeValue(): string { return this._data }
  set nodeValue(v: string) { this._data = String(v) }
  get textContent(): string { return this._data }
  set textContent(v: string) { this._data = String(v) }
}

class MiniComment extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) { super(8, '#comment', doc); this.data = String(data) }
  get nodeValue(): string { return this.data }
  set nodeValue(v: string) { this.data = String(v) }
  get textContent(): string { return '' }
}

class MiniDocumentFragment extends MiniNode {
  constructor(doc: MiniDocument) { super(11, '#document-fragment', doc) }
}

function matchesSingleSelector(el: MiniElement, sel: string): boolean {
  let rest = sel.trim()
  if (!rest) return false
  const tagMatch = rest.match(/^[A-Za-z][A-Za-z0-9-]*/)
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false
    rest = rest.slice(tagMatch[0].length)
  }
  while (rest.length > 0) {
    if (rest.startsWith('#')) {
      const m = rest.slice(1).match(/^[A-Za-z0-9_-]+/)
      if (!m || el.id !== m[0]) return false
      rest = rest.slice(1 + m[0].length)
    } else if (rest.startsWith('.')) {
      const m = rest.slice(1).match(/^[A-Za-z0-9_-]+/)
      if (!m || !el.classList.contains(m[0])) return false
      rest = rest.slice(1 + m[0].length)
    } else if (rest.startsWith('[')) {
      const end = rest.indexOf(']')
      if (end < 0) return false
      const expr = rest.slice(1, end).trim()
      rest = rest.slice(end + 1)
      const eqIdx = expr.indexOf('=')
      if (eqIdx < 0) {
        if (!el.hasAttribute(expr)) return false
      } else {
        const attrName = expr.slice(0, eqIdx).trim()
        const rawVal = expr.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '')
        if (el.getAttribute(attrName) !== rawVal) return false
      }
    } else {
      return false
    }
  }
  return true
}

function matchesSelector(el: MiniElement, selector: string): boolean {
  for (const branch of selector.split(',')) {
    const parts = branch.trim().split(/\s+/).filter(Boolean)
    if (parts.length === 0) continue
    if (!matchesSingleSelector(el, parts[parts.length - 1])) continue
    let ok = true
    let ancestor: MiniElement | null = el.parentElement
    for (let i = parts.length - 2; i >= 0; i--) {
      while (ancestor && !matchesSingleSelector(ancestor, parts[i])) ancestor = ancestor.parentElement
      if (!ancestor) { ok = false; break }
      ancestor = ancestor.parentElement
    }
    if (ok) return true
  }
  return false
}

class MiniElement extends MiniNode {
  readonly tagName: string
  readonly style: MiniStyle
  readonly attrs = new Map<string, string>()
  readonly dataset: Record<string, string>
  readonly classList: {
    add: (...names: string[]) => void
    remove: (...names: string[]) => void
    toggle: (name: string, force?: boolean) => boolean
    contains: (name: string) => boolean
  }

  constructor(tagName: string, doc: MiniDocument) {
    super(1, tagName.toUpperCase(), doc)
    this.tagName = tagName.toUpperCase()
    this.style = new MiniStyle()
    const el = this
    this.dataset = new Proxy<Record<string, string>>({}, {
      get(_t, prop) { return el.attrs.get('data-' + camelToKebab(String(prop))) },
      set(_t, prop, value) { el.setAttribute('data-' + camelToKebab(String(prop)), String(value)); return true },
      deleteProperty(_t, prop) { el.removeAttribute('data-' + camelToKebab(String(prop))); return true },
    })
    this.classList = {
      add: (...names) => {
        const set = new Set((el.getAttribute('class') || '').split(/\s+/).filter(Boolean))
        for (const n of names) if (n) set.add(n)
        el.setAttribute('class', Array.from(set).join(' '))
      },
      remove: (...names) => {
        const set = new Set((el.getAttribute('class') || '').split(/\s+/).filter(Boolean))
        for (const n of names) set.delete(n)
        el.setAttribute('class', Array.from(set).join(' '))
      },
      toggle: (name, force) => {
        const set = new Set((el.getAttribute('class') || '').split(/\s+/).filter(Boolean))
        const next = force !== undefined ? force : !set.has(name)
        if (next) set.add(name); else set.delete(name)
        el.setAttribute('class', Array.from(set).join(' '))
        return next
      },
      contains: (name) => (el.getAttribute('class') || '').split(/\s+/).includes(name),
    }
  }
  get namespaceURI(): string { return 'http://www.w3.org/1999/xhtml' }
  get id(): string { return this.getAttribute('id') || '' }
  set id(v: string) { this.setAttribute('id', v) }
  get className(): string { return this.getAttribute('class') || '' }
  set className(v: string) { this.setAttribute('class', v) }
  get children(): MiniElement[] { return this.childNodes.filter((c): c is MiniElement => c.nodeType === 1) }
  setAttribute(name: string, value: string): void { this.attrs.set(String(name).toLowerCase(), String(value)) }
  getAttribute(name: string): string | null {
    const k = String(name).toLowerCase()
    if (k === 'style') return this.style.cssText || null
    return this.attrs.get(k) ?? null
  }
  removeAttribute(name: string): void { this.attrs.delete(String(name).toLowerCase()) }
  hasAttribute(name: string): boolean { return this.attrs.has(String(name).toLowerCase()) }
  closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this
    while (cur) { if (matchesSelector(cur, selector)) return cur; cur = cur.parentElement }
    return null
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = []
    const visit = (node: MiniNode): void => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (matchesSelector(child, selector)) out.push(child)
          visit(child)
        }
      }
    }
    visit(this)
    return out
  }
  querySelector(selector: string): MiniElement | null { return this.querySelectorAll(selector)[0] ?? null }
  click(): void { this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true })) }
  focus(): void {}
  blur(): void {}
  select(): void {}
}

class MiniInputElement extends MiniElement {
  private _value = ''
  private _checked = false
  disabled = false
  readOnly = false
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
  get checked(): boolean { return this._checked }
  set checked(v: boolean) { this._checked = Boolean(v) }
  get type(): string { return this.getAttribute('type') || 'text' }
  set type(v: string) { this.setAttribute('type', v) }
}

class MiniTextAreaElement extends MiniElement {
  private _value = ''
  disabled = false
  readOnly = false
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
}

class MiniSelectElement extends MiniElement {
  private _value = ''
  disabled = false
  get options(): MiniElement[] { return this.querySelectorAll('option') }
  get value(): string {
    if (this._value) return this._value
    const first = this.options[0]
    return first ? (first.getAttribute('value') ?? first.textContent) : ''
  }
  set value(v: string) { this._value = v == null ? '' : String(v) }
}

class MiniOptionElement extends MiniElement {
  private _value?: string
  get value(): string { return this._value ?? this.getAttribute('value') ?? this.textContent }
  set value(v: string) { this._value = String(v); this.setAttribute('value', String(v)) }
}

class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement
  readonly head: MiniElement
  readonly body: MiniElement
  readonly defaultView: MiniWindow
  hidden = false
  readyState = 'complete'
  oninput: unknown = null
  onchange: unknown = null

  constructor(win: MiniWindow) {
    super(9, '#document', null)
    this.ownerDocument = this
    this.defaultView = win
    this.documentElement = new MiniElement('html', this)
    this.head = new MiniElement('head', this)
    this.body = new MiniElement('body', this)
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
  }
  get activeElement(): MiniElement | null { return this.body }
  get visibilityState(): 'visible' | 'hidden' { return this.hidden ? 'hidden' : 'visible' }
  createElement(tag: string): MiniElement {
    const lower = String(tag).toLowerCase()
    if (lower === 'input') return new MiniInputElement(lower, this)
    if (lower === 'textarea') return new MiniTextAreaElement(lower, this)
    if (lower === 'select') return new MiniSelectElement(lower, this)
    if (lower === 'option') return new MiniOptionElement(lower, this)
    return new MiniElement(lower, this)
  }
  createElementNS(_ns: string, tag: string): MiniElement { return this.createElement(tag) }
  createTextNode(data: string): MiniText { return new MiniText(data, this) }
  createComment(data: string): MiniComment { return new MiniComment(data, this) }
  createDocumentFragment(): MiniDocumentFragment { return new MiniDocumentFragment(this) }
  getElementById(id: string): MiniElement | null { return this.documentElement.querySelector(`#${id}`) }
  querySelector(selector: string): MiniElement | null { return this.documentElement.querySelector(selector) }
  querySelectorAll(selector: string): MiniElement[] { return this.documentElement.querySelectorAll(selector) }
}

class MiniMutationObserver {
  observe(): void {}
  disconnect(): void {}
}

class MiniResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

class MiniWindow {
  innerWidth = 400
  innerHeight = 760
  readonly document: MiniDocument
  readonly _listeners = new Map<string, Array<{ fn: (e: MiniEvent) => void; capture: boolean }>>()
  readonly location = { href: 'http://127.0.0.1:0/', assign: () => {} }
  readonly navigator: {
    userAgent: string
    platform: string
    clipboard?: { writeText: (text: string) => Promise<void> }
  }
  Node = MiniNode
  Element = MiniElement
  HTMLElement = MiniElement
  SVGElement = MiniElement
  HTMLIFrameElement = MiniElement
  HTMLInputElement = MiniInputElement
  HTMLTextAreaElement = MiniTextAreaElement
  HTMLSelectElement = MiniSelectElement
  HTMLOptionElement = MiniOptionElement
  DocumentFragment = MiniDocumentFragment
  Text = MiniText
  Comment = MiniComment
  Event = MiniEvent
  MutationObserver = MiniMutationObserver
  ResizeObserver = MiniResizeObserver
  sidecar: unknown = undefined

  constructor(clipboardWrite?: (text: string) => Promise<void>) {
    this.document = new MiniDocument(this)
    this.navigator = {
      userAgent: 'node-test-dom',
      platform: process.platform === 'win32' ? 'Win32' : 'Linux',
      ...(clipboardWrite ? { clipboard: { writeText: clipboardWrite } } : {}),
    }
  }
  addEventListener(type: string, fn: (e: MiniEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const list = this._listeners.get(type) ?? []
    list.push({ fn, capture })
    this._listeners.set(type, list)
  }
  removeEventListener(type: string, fn: (e: MiniEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const list = this._listeners.get(type)
    if (!list) return
    this._listeners.set(type, list.filter((x) => !(x.fn === fn && x.capture === capture)))
  }
  getComputedStyle = (el: MiniElement) => ({
    getPropertyValue: (prop: string) => el.style.getPropertyValue(prop) || '',
    get color() { return el.style.getPropertyValue('color') || '' },
  })
}

function installGlobalDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const keys = [
    'window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'SVGElement',
    'HTMLIFrameElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement',
    'HTMLOptionElement', 'DocumentFragment', 'Text', 'Comment', 'Event',
    'MutationObserver', 'ResizeObserver', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT', 'localStorage',
  ]
  const prev = new Map<string, PropertyDescriptor | undefined>()
  for (const k of keys) prev.set(k, Object.getOwnPropertyDescriptor(g, k))
  const assign = (k: string, val: unknown): void => {
    Object.defineProperty(g, k, { configurable: true, writable: true, value: val })
  }
  assign('window', win)
  assign('document', win.document)
  assign('navigator', win.navigator)
  assign('Node', MiniNode)
  assign('Element', MiniElement)
  assign('HTMLElement', MiniElement)
  assign('SVGElement', MiniElement)
  assign('HTMLIFrameElement', MiniElement)
  assign('HTMLInputElement', MiniInputElement)
  assign('HTMLTextAreaElement', MiniTextAreaElement)
  assign('HTMLSelectElement', MiniSelectElement)
  assign('HTMLOptionElement', MiniOptionElement)
  assign('DocumentFragment', MiniDocumentFragment)
  assign('Text', MiniText)
  assign('Comment', MiniComment)
  assign('Event', MiniEvent)
  assign('MutationObserver', MiniMutationObserver)
  assign('ResizeObserver', MiniResizeObserver)
  assign('getComputedStyle', win.getComputedStyle)
  assign('IS_REACT_ACT_ENVIRONMENT', true)

  const throwingStorage = {
    getItem() { throw new Error('localStorage is disabled in sandbox') },
    setItem() { throw new Error('localStorage is disabled in sandbox') },
    removeItem() { throw new Error('localStorage is disabled in sandbox') },
    clear() { throw new Error('localStorage is disabled in sandbox') },
  }
  Object.defineProperty(win, 'localStorage', { configurable: true, get: () => throwingStorage })
  Object.defineProperty(g, 'localStorage', { configurable: true, get: () => throwingStorage })

  return () => {
    for (const [k, desc] of prev.entries()) {
      if (desc) Object.defineProperty(g, k, desc)
      else delete g[k]
    }
  }
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setTimeout(r, 0))
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function setReactTextValue(
  el: MiniElement,
  nextVal: string,
  act: (cb: () => Promise<void> | void) => Promise<void>,
): Promise<void> {
  await act(async () => {
    if (el instanceof MiniTextAreaElement) {
      const desc = Object.getOwnPropertyDescriptor(MiniTextAreaElement.prototype, 'value')
      desc?.set?.call(el, nextVal)
    } else if (el instanceof MiniInputElement) {
      const desc = Object.getOwnPropertyDescriptor(MiniInputElement.prototype, 'value')
      desc?.set?.call(el, nextVal)
    }
    el.dispatchEvent(new MiniEvent('input', { bubbles: true }))
    el.dispatchEvent(new MiniEvent('change', { bubbles: true }))
    await flushMicrotasks()
  })
}

// ---------------------------------------------------------------------------
// 动态加载 React 19、src/web 模块与真实 Sidecar 守护进程启动器
// ---------------------------------------------------------------------------

// 先安装基线 MiniWindow，确保 react-dom/client 加载瞬间 canUseDOM 与 isInputEventSupported 判定为 true
const restoreBootstrapDom = installGlobalDom(new MiniWindow())
const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
restoreBootstrapDom()
const webMod = await import('../src/web/index.js')
const { PROMPT_TEMPLATE_DATA } = await import('../src/web/generated/prompt-data.js')
const { startSidecarDaemon } = await import('../src/server/sidecar-main.js')

async function postApiJson<T>(baseUrl: string, token: string, routePath: string, body?: unknown): Promise<{ ok: boolean; data?: T; error?: unknown }> {
  const resp = await fetch(`${baseUrl}${routePath}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Sidecar-Token': token,
    },
    body: JSON.stringify(body ?? {}),
  })
  return (await resp.json()) as { ok: boolean; data?: T; error?: unknown }
}

describe('阶段二 #07 原生设置、动作模板、共享偏好与诊断日志端到端验收', () => {
  it('完整闭环：零 localStorage 共享偏好落盘 + 本机设置与动作模板编辑回读 + 诊断日志全流程（无 <a download>）', async (t) => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p2-t7-settings-'))
    const dataDir = path.join(tmpRoot, 'plugin-data')
    const homeDir = path.join(tmpRoot, 'home')
    const webDir = path.join(tmpRoot, 'web')
    const wsDir = path.join(tmpRoot, 'ws-settings')

    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    await fsp.mkdir(webDir, { recursive: true })
    await fsp.writeFile(path.join(webDir, 'index.html'), '<!doctype html><html><body>ok</body></html>', 'utf8')
    await fsp.mkdir(path.join(wsDir, '.scratch'), { recursive: true })
    await fsp.writeFile(path.join(wsDir, '.scratch', 'README.md'), '# Settings Test Workspace\n', 'utf8')
    await fsp.mkdir(path.join(wsDir, 'docs', 'agents'), { recursive: true })
    await fsp.writeFile(
      path.join(wsDir, 'docs', 'agents', 'workspace.yaml'),
      `version: 2\nbackendId: markdown\npickedAt: ${Date.now()}\nsource: user\n`,
      'utf8',
    )

    const token = 'test-web-token-p2-t7'
    const daemon = await startSidecarDaemon({
      standalone: true,
      pluginRoot: REPO_ROOT,
      dataDir,
      homeDir,
      webDir,
      webToken: token,
      installSignalHandlers: false,
      stdoutWrite: () => {},
      stderrWrite: () => {},
    })

    let restoreDom: (() => void) | null = null
    let cleanupReact: (() => Promise<void>) | null = null
    t.after(async () => {
      if (cleanupReact) await cleanupReact()
      restoreDom?.()
      await daemon.close().catch(() => {})
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    })

    // 拦截桌面文件夹打开系统调用，确保自动化测试不弹系统文件管理器窗口
    const openedFolders: string[] = []
    const expectedLogDir = path.join(dataDir, 'cache', 'logs')
    daemon.services.settingsLogs.logsOpenDir = async () => {
      await fsp.mkdir(expectedLogDir, { recursive: true })
      openedFolders.push(expectedLogDir)
      return { ok: true, data: { opened: true, dirPath: expectedLogDir } }
    }

    const copiedTexts: string[] = []
    let clipboardShouldFail = false
    const win = new MiniWindow(async (text) => {
      if (clipboardShouldFail) throw new Error('clipboard blocked by sandbox')
      copiedTexts.push(text)
    })
    restoreDom = installGlobalDom(win)

    assert.ok(daemon.webPort && daemon.webPort > 0, 'standalone Sidecar 守护进程必须绑定有效 webPort')
    const baseUrl = `http://127.0.0.1:${daemon.webPort}`

    // 1. 确认 window.localStorage 被禁用且会直接抛错
    assert.throws(() => win.localStorage.getItem('any-key'))
    assert.throws(() => win.localStorage.setItem('any-key', 'v'))

    const store = webMod.createClientStore()
    const api = webMod.createWebApiClient({ baseUrl, token })
    const host = webMod.createSidecarHostBridge({
      sidecarApi: { getWorkspaceUris: async () => [wsDir] },
    })
    const sync = webMod.createSyncController({
      api,
      store,
      host,
      pollIntervalMs: 60_000,
      attentionIntervalMs: 60_000,
      windowObj: win,
      documentObj: win.document,
      ResizeObserverCtor: MiniResizeObserver as unknown as typeof ResizeObserver,
    })

    const rootEl = win.document.createElement('div')
    rootEl.id = 'root'
    win.document.body.appendChild(rootEl)
    const root = ReactDOMClient.createRoot(rootEl as unknown as Element)

    cleanupReact = async () => {
      await React.act(async () => { root.unmount() })
      sync.stop()
      api.dispose()
      host.dispose()
    }

    await React.act(async () => {
      root.render(React.createElement(webMod.AppShell, { store, api, host, sync }))
      await sync.start()
      await sleep(30)
      await flushMicrotasks(12)
    })

    // 切换到原生 Settings 页签（经 React.lazy 异步加载）
    await React.act(async () => {
      rootEl.querySelector('[data-tab-id="settings"]')?.click()
      await sleep(50)
      await flushMicrotasks(14)
    })

    const settingsRoot = rootEl.querySelector('[data-feature-tab="settings"]')
    assert.ok(settingsRoot, 'React.lazy 应成功渲染原生设置页签 [data-feature-tab="settings"]')
    assert.ok(rootEl.querySelector('[data-testid="prefs-section"]'), '应渲染共享偏好分区')
    assert.ok(rootEl.querySelector('[data-testid="local-settings-card"]'), '应渲染本机设置概览卡片')
    assert.ok(rootEl.querySelector('[data-testid="prompt-templates-section"]'), '应渲染动作提示词模板分区')
    assert.ok(rootEl.querySelector('[data-testid="logs-section"]'), '应渲染诊断日志控制面分区')

    // -----------------------------------------------------------------------
    // 场景 0：Underline 子页签默认激活 prefs，其余两分区带原生 hidden，点击可正常显隐切换
    // -----------------------------------------------------------------------
    const tabPrefs = rootEl.querySelector('[data-testid="settings-section-prefs"]')
    const tabLocal = rootEl.querySelector('[data-testid="settings-section-local"]')
    const tabLogs = rootEl.querySelector('[data-testid="settings-section-logs"]')
    const tabAll = rootEl.querySelector('[data-testid="settings-section-all"]')
    const panePrefs = rootEl.querySelector('[data-testid="settings-pane-prefs"]')
    const paneLocal = rootEl.querySelector('[data-testid="settings-pane-local"]')
    const paneLogs = rootEl.querySelector('[data-testid="settings-pane-logs"]')
    assert.ok(tabPrefs && tabLocal && tabLogs && tabAll, '应渲染全部 4 个 Underline 子页签按钮')
    assert.ok(panePrefs && paneLocal && paneLogs, '三个保活分区容器应全部挂载在 DOM 中')
    assert.equal(tabPrefs.getAttribute('aria-selected'), 'true', '默认应激活 prefs 子页签')
    assert.equal(tabLocal.getAttribute('aria-selected'), 'false')
    assert.equal(tabLogs.getAttribute('aria-selected'), 'false')
    assert.equal(tabAll.getAttribute('aria-selected'), 'false')
    assert.equal(panePrefs.hasAttribute('hidden'), false, '默认激活 prefs 时 prefs 分区不应带 hidden')
    assert.equal(paneLocal.hasAttribute('hidden'), true, '默认激活 prefs 时 local 分区应带 hidden')
    assert.equal(paneLogs.hasAttribute('hidden'), true, '默认激活 prefs 时 logs 分区应带 hidden')

    await React.act(async () => {
      tabLocal.click()
      await flushMicrotasks()
    })
    assert.equal(tabLocal.getAttribute('aria-selected'), 'true', '点击 local 后应激活 local 子页签')
    assert.equal(panePrefs.hasAttribute('hidden'), true)
    assert.equal(paneLocal.hasAttribute('hidden'), false)
    assert.equal(paneLogs.hasAttribute('hidden'), true)

    await React.act(async () => {
      tabLogs.click()
      await flushMicrotasks()
    })
    assert.equal(tabLogs.getAttribute('aria-selected'), 'true', '点击 logs 后应激活 logs 子页签')
    assert.equal(panePrefs.hasAttribute('hidden'), true)
    assert.equal(paneLocal.hasAttribute('hidden'), true)
    assert.equal(paneLogs.hasAttribute('hidden'), false)

    await React.act(async () => {
      tabAll.click()
      await flushMicrotasks()
    })
    assert.equal(tabAll.getAttribute('aria-selected'), 'true', '点击 all 后应激活全部子页签')
    assert.equal(panePrefs.hasAttribute('hidden'), false)
    assert.equal(paneLocal.hasAttribute('hidden'), false)
    assert.equal(paneLogs.hasAttribute('hidden'), false)

    await React.act(async () => {
      tabPrefs.click()
      await flushMicrotasks()
    })
    assert.equal(tabPrefs.getAttribute('aria-selected'), 'true', '切回 prefs 后应恢复仅展示 prefs 分区')
    assert.equal(panePrefs.hasAttribute('hidden'), false)
    assert.equal(paneLocal.hasAttribute('hidden'), true)
    assert.equal(paneLogs.hasAttribute('hidden'), true)

    // -----------------------------------------------------------------------
    // 场景 A：共享持久化偏好四件套（零 localStorage -> /api/v1/prefs.set -> prefs.get）
    // -----------------------------------------------------------------------
    await React.act(async () => {
      rootEl.querySelector('[data-testid="pref-locale-en"]')?.click()
      rootEl.querySelector('[data-testid="pref-send-mode-context"]')?.click()
      rootEl.querySelector('[data-testid="pref-pane-pos-top"]')?.click()
      rootEl.querySelector('[data-testid="pref-auto-inline-off"]')?.click()
      await sleep(120)
      await flushMicrotasks(12)
    })

    // 壳层状态立即反映：侧栏状态条搬到顶部、全局偏好同步
    assert.ok(rootEl.querySelector('aside.ms-pane-bar.is-top'), '侧栏状态条位置切换 top 后应立即反映到全局壳层')
    assert.equal(store.getState().view.prefs.locale, 'en')
    assert.equal(store.getState().view.prefs.sendMode, 'context')
    assert.equal(store.getState().view.prefs.paneBarPos, 'top')
    assert.equal(store.getState().view.prefs.autoInlineBar, false)

    // 通过真实 HTTP `/api/v1/prefs.get` 与磁盘 `ui-prefs.json` 双重验证落盘（等待 4 笔串行原子写盘落定）
    let prefsGetRes = await postApiJson<{ prefs: Record<string, string> }>(baseUrl, token, '/api/v1/prefs.get')
    const prefsDeadline = Date.now() + 4000
    while (
      Date.now() < prefsDeadline
      && !(
        prefsGetRes.ok === true
        && prefsGetRes.data?.prefs[webMod.PREF_KEY_LOCALE] === 'en'
        && prefsGetRes.data?.prefs[webMod.PREF_KEY_SEND_MODE] === 'context'
        && prefsGetRes.data?.prefs[webMod.PREF_KEY_PANE_BAR_POS] === 'top'
        && prefsGetRes.data?.prefs[webMod.PREF_KEY_AUTO_INLINE_BAR] === 'off'
      )
    ) {
      await sleep(30)
      prefsGetRes = await postApiJson<{ prefs: Record<string, string> }>(baseUrl, token, '/api/v1/prefs.get')
    }
    assert.equal(prefsGetRes.ok, true)
    assert.equal(prefsGetRes.data?.prefs[webMod.PREF_KEY_LOCALE], 'en')
    assert.equal(prefsGetRes.data?.prefs[webMod.PREF_KEY_SEND_MODE], 'context')
    assert.equal(prefsGetRes.data?.prefs[webMod.PREF_KEY_PANE_BAR_POS], 'top')
    assert.equal(prefsGetRes.data?.prefs[webMod.PREF_KEY_AUTO_INLINE_BAR], 'off')

    const diskPrefs = JSON.parse(await fsp.readFile(path.join(dataDir, 'ui-prefs.json'), 'utf8')) as Record<string, string>
    assert.equal(diskPrefs[webMod.PREF_KEY_LOCALE], 'en')
    assert.equal(diskPrefs[webMod.PREF_KEY_SEND_MODE], 'context')
    assert.equal(diskPrefs[webMod.PREF_KEY_PANE_BAR_POS], 'top')
    assert.equal(diskPrefs[webMod.PREF_KEY_AUTO_INLINE_BAR], 'off')

    // -----------------------------------------------------------------------
    // 场景 B：动作提示词模板按 locale 切换中/英预览 + 编辑保存与回读 + 恢复默认
    // -----------------------------------------------------------------------
    await React.act(async () => {
      rootEl.querySelector('[data-testid="tpl-preview-tpl.diagnose"]')?.click()
      await flushMicrotasks()
    })
    const enPreviewText = rootEl.querySelector('[data-testid="tpl-preview-body-tpl.diagnose"]')?.textContent ?? ''
    assert.equal(enPreviewText, PROMPT_TEMPLATE_DATA['tpl.diagnose'].en, 'en 语言下默认模板应预览英文文案')

    // 切回中文，验证模板默认文案立即切换为中文
    await React.act(async () => {
      rootEl.querySelector('[data-testid="pref-locale-zh"]')?.click()
      await sleep(80)
      await flushMicrotasks(10)
    })
    const zhPreviewText = rootEl.querySelector('[data-testid="tpl-preview-body-tpl.diagnose"]')?.textContent ?? ''
    assert.equal(zhPreviewText, PROMPT_TEMPLATE_DATA['tpl.diagnose'].zh, '切回 zh 后默认模板应立即切换为中文文案')

    // 展开原始整机设置 JSON 预览
    await React.act(async () => {
      rootEl.querySelector('[data-testid="toggle-raw-settings-btn"]')?.click()
      await flushMicrotasks()
    })
    assert.ok(rootEl.querySelector('[data-testid="local-settings-raw-json"]')?.textContent.includes('"version": 1'))

    // 编辑 tpl.diagnose 并保存覆盖
    await React.act(async () => {
      rootEl.querySelector('[data-testid="tpl-edit-tpl.diagnose"]')?.click()
      await flushMicrotasks()
    })
    const tplTextarea = rootEl.querySelector('[data-testid="tpl-textarea-tpl.diagnose"]')
    assert.ok(tplTextarea, '点击编辑后应显示模板文本域')

    const customDiagnoseText = '/triage {url}\n自定义诊断模板覆盖内容（端到端验证）'
    await setReactTextValue(tplTextarea, customDiagnoseText, React.act)
    await React.act(async () => {
      rootEl.querySelector('[data-testid="tpl-save-tpl.diagnose"]')?.click()
      await sleep(80)
      await flushMicrotasks(10)
    })

    // 通过真实 `/api/v1/settings.get` 校验落盘回读
    const settingsAfterSave = await postApiJson<{ settings: { templates?: Record<string, string> } }>(
      baseUrl,
      token,
      '/api/v1/settings.get',
    )
    assert.equal(settingsAfterSave.ok, true)
    assert.equal(settingsAfterSave.data?.settings?.templates?.['tpl.diagnose'], customDiagnoseText)
    assert.ok(
      rootEl.querySelector('[data-testid="tpl-item-tpl.diagnose"]')?.textContent.includes('已覆盖'),
      '保存覆盖后 UI 应展示已覆盖状态',
    )

    // 验证恢复默认经过内联二次确认后清除覆盖
    await React.act(async () => {
      rootEl.querySelector('[data-testid="tpl-reset-tpl.diagnose"]')?.click()
      await flushMicrotasks()
    })
    assert.ok(
      rootEl.querySelector('[data-testid="tpl-reset-confirm-box-tpl.diagnose"]'),
      '首次点击恢复默认应出现内联二次确认条',
    )
    await React.act(async () => {
      rootEl.querySelector('[data-testid="tpl-reset-confirm-tpl.diagnose"]')?.click()
      await sleep(80)
      await flushMicrotasks(10)
    })
    const settingsAfterReset = await postApiJson<{ settings: { templates?: Record<string, string> } }>(
      baseUrl,
      token,
      '/api/v1/settings.get',
    )
    assert.equal(settingsAfterReset.ok, true)
    assert.equal(settingsAfterReset.data?.settings?.templates?.['tpl.diagnose'], undefined)

    // -----------------------------------------------------------------------
    // 场景 C：诊断日志全流程（logs.status → logs.switch.set → logs.export → logs.openDir → logs.clear）
    // -----------------------------------------------------------------------
    const logDirEl = rootEl.querySelector('[data-testid="logs-dir-path"]')
    assert.ok(logDirEl?.textContent.includes('logs'), 'logs.status 应展示真实日志目录路径')

    // 1. 切换详细诊断日志开关 -> true
    await React.act(async () => {
      rootEl.querySelector('[data-testid="logs-switch-btn"]')?.click()
      await sleep(80)
      await flushMicrotasks(10)
    })
    const switchStatusRes = await postApiJson<{ enabled: boolean; level: string }>(baseUrl, token, '/api/v1/logs.status')
    assert.equal(switchStatusRes.ok, true)
    assert.equal(switchStatusRes.data?.enabled, true, 'logs.switch.set 应将详细日志开关切换为启用')
    assert.equal(switchStatusRes.data?.level, 'debug')

    // 2. 导出诊断日志包 -> 落盘在 ${dataDir}/cache 内，且严禁任何 <a download>
    await React.act(async () => {
      rootEl.querySelector('[data-testid="logs-export-btn"]')?.click()
      await sleep(100)
      await flushMicrotasks(12)
    })

    assert.equal(rootEl.querySelectorAll('a[download]').length, 0, '严禁使用被沙箱禁用的 <a download>')
    assert.equal(rootEl.querySelectorAll('a').length, 0, '设置与日志页签不得渲染 <a> 下载链接')

    const exportPathText = rootEl.querySelector('[data-testid="logs-export-path"]')?.textContent?.trim() ?? ''
    assert.ok(exportPathText.length > 0, 'UI 应展示服务端导出的诊断日志包路径')
    const expectedCacheRoot = path.resolve(dataDir, 'cache')
    assert.ok(
      path.resolve(exportPathText).startsWith(expectedCacheRoot),
      `导出路径必须位于 ${expectedCacheRoot} 内，实际：${exportPathText}`,
    )
    const exportedStat = await fsp.stat(exportPathText)
    assert.ok(exportedStat.size > 0, '服务端落盘的诊断日志导出文件必须非空')

    // 3. 复制路径（正常剪贴板路径 + 沙箱不可用时显式兜底提示）
    await React.act(async () => {
      rootEl.querySelector('[data-testid="logs-export-copy-btn"]')?.click()
      await flushMicrotasks()
    })
    assert.deepEqual(copiedTexts, [exportPathText], '点击复制路径应写入 navigator.clipboard')

    clipboardShouldFail = true
    await React.act(async () => {
      rootEl.querySelector('[data-testid="logs-export-copy-btn"]')?.click()
      await flushMicrotasks()
    })
    const fallbackInput = rootEl.querySelector('[data-testid="logs-export-fallback-input"]')
    assert.ok(fallbackInput, '剪贴板不可用时必须展示只读路径输入框作为兜底')

    // 4. 打开日志目录 / 打开所在目录 -> 依次调用 /api/v1/logs.openDir（同帧连点由防重锁拦截）
    await React.act(async () => {
      rootEl.querySelector('[data-testid="logs-export-open-dir-btn"]')?.click()
      await sleep(60)
      await flushMicrotasks(10)
    })
    await React.act(async () => {
      rootEl.querySelector('[data-testid="logs-open-dir-btn"]')?.click()
      await sleep(60)
      await flushMicrotasks(10)
    })
    assert.ok(openedFolders.length >= 2, '两次点击打开目录均应真实抵达 /api/v1/logs.openDir')
    assert.ok(
      openedFolders.every((dir) => path.resolve(dir).startsWith(expectedCacheRoot)),
      '打开目录路径必须位于缓存日志目录内',
    )

    // 5. 清理历史日志（带二次确认防误点）-> 调用 /api/v1/logs.clear 并刷新文件计数
    const oldLogFile = path.join(expectedLogDir, '2020-01-01.log')
    await fsp.writeFile(oldLogFile, '{"v":3,"ts":1577836800000,"level":"info","event":"old","fields":{}}\n', 'utf8')
    const statusBeforeClear = await postApiJson<{ fileCount: number }>(baseUrl, token, '/api/v1/logs.status')
    assert.equal(statusBeforeClear.ok, true)
    const countBeforeClear = statusBeforeClear.data?.fileCount ?? 0
    assert.ok(countBeforeClear >= 1, '清理前日志目录应至少包含待清理的历史日志文件')

    await React.act(async () => {
      rootEl.querySelector('[data-testid="logs-clear-btn"]')?.click()
      await flushMicrotasks()
    })
    assert.ok(
      rootEl.querySelector('[data-testid="logs-clear-confirm-box"]'),
      '首次点击清理必须出现二次确认提示条，防止误点直接删日志',
    )
    assert.equal(fsSync.existsSync(oldLogFile), true, '未点确认前不得删除任何日志文件')

    await React.act(async () => {
      rootEl.querySelector('[data-testid="logs-clear-confirm-btn"]')?.click()
      await sleep(100)
      await flushMicrotasks(12)
    })

    assert.equal(fsSync.existsSync(oldLogFile), false, '确认清理后历史日志文件应被服务端删除')
    const finalLogStatus = await postApiJson<{ fileCount: number }>(baseUrl, token, '/api/v1/logs.status')
    assert.equal(finalLogStatus.ok, true)
    const countAfterClear = finalLogStatus.data?.fileCount ?? countBeforeClear
    assert.ok(countAfterClear < countBeforeClear, `确认清理后文件计数应减少（清理前 ${countBeforeClear}，清理后 ${countAfterClear}）`)
    assert.equal(
      rootEl.querySelector('[data-testid="logs-file-count"]')?.textContent.includes(String(countAfterClear)),
      true,
      `清理后 UI 应刷新文件计数为 ${countAfterClear}`,
    )
  })
})
