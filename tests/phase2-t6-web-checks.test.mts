/**
 * tests/phase2-t6-web-checks.test.mts
 *
 * 阶段二票 #06 原生环境检查与多追踪器后端选择页签端到端验收测试（React 19 真实渲染 + 真实 Sidecar Daemon）：
 *   1. 渲染探测到的后端列表（GitHub / GitLab / Gitea / 本地 Markdown）与当前激活的 `markdown` 后端及来源；
 *   2. 点击可用候选后端触发 `/api/v1/workspace.selectBackend` 并立即触发工作区重同步与 toast 提示；
 *   3. 渲染环境检查链分步列表，点击「重新检查」调用 `/api/v1/checks.run` 强制重跑并刷新 Store 与 UI；
 *   4. 存在未通过检查项时渲染并点击「让智能体协助修复」，正确调用 `deliverPrompt` 传出检查异常上下文。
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

// 注册测试内 .tsx 即时转译钩子，使 Node 24 可直接加载 React 组件与 React.lazy 懒加载分包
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
        if (typeof prop === 'symbol' || prop in target) {
          return Reflect.set(target, prop, value)
        }
        target.setProperty(camelToKebab(String(prop)), value == null ? '' : String(value))
        return true
      },
    })
  }

  get cssText(): string {
    return Array.from(this.props.entries())
      .map(([k, v]) => `${k}:${v}`)
      .join(';')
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

  preventDefault(): void {
    if (this.cancelable) this.defaultPrevented = true
  }

  stopPropagation(): void {
    this.propagationStopped = true
  }

  stopImmediatePropagation(): void {
    this.propagationStopped = true
    this.immediateStopped = true
  }

  composedPath(): unknown[] {
    return this.target ? [this.target] : []
  }
}

class MiniKeyboardEvent extends MiniEvent {
  readonly key: string
  readonly code: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean

  constructor(
    type: string,
    init: {
      key?: string
      code?: string
      ctrlKey?: boolean
      metaKey?: boolean
      altKey?: boolean
      shiftKey?: boolean
      bubbles?: boolean
      cancelable?: boolean
    } = {},
  ) {
    super(type, { bubbles: init.bubbles ?? true, cancelable: init.cancelable ?? true })
    this.key = init.key ?? ''
    this.code = init.code ?? ''
    this.ctrlKey = Boolean(init.ctrlKey)
    this.metaKey = Boolean(init.metaKey)
    this.altKey = Boolean(init.altKey)
    this.shiftKey = Boolean(init.shiftKey)
  }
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

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null
  }

  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
      ? this.parentNode.childNodes[idx + 1]
      : null
  }

  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx > 0 ? this.parentNode.childNodes[idx - 1] : null
  }

  get isConnected(): boolean {
    let cur: MiniNode | null = this
    while (cur) {
      if (cur.nodeType === 9) return true
      cur = cur.parentNode
    }
    return false
  }

  appendChild<T extends MiniNode>(child: T): T {
    return this.insertBefore(child, null)
  }

  insertBefore<T extends MiniNode>(child: T, refNode: MiniNode | null): T {
    if (child.nodeType === 11) {
      const items = [...child.childNodes]
      for (const item of items) {
        this.insertBefore(item, refNode)
      }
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
    if (idx >= 0) {
      this.childNodes.splice(idx, 1)
      child.parentNode = null
    }
    return child
  }

  replaceChild<T extends MiniNode>(newChild: MiniNode, oldChild: T): T {
    this.insertBefore(newChild, oldChild)
    this.removeChild(oldChild)
    return oldChild
  }

  remove(): void {
    this.parentNode?.removeChild(this)
  }

  contains(other: MiniNode | null): boolean {
    let cur: MiniNode | null = other
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('')
  }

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
    while (cur) {
      path.push(cur)
      cur = cur.parentNode
    }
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
  constructor(data: string, doc: MiniDocument) {
    super(3, '#text', doc)
    this._data = String(data)
  }
  get data(): string { return this._data }
  set data(v: string) { this._data = String(v) }
  get nodeValue(): string { return this._data }
  set nodeValue(v: string) { this._data = String(v) }
  get textContent(): string { return this._data }
  set textContent(v: string) { this._data = String(v) }
}

class MiniComment extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) {
    super(8, '#comment', doc)
    this.data = String(data)
  }
  get nodeValue(): string { return this.data }
  set nodeValue(v: string) { this.data = String(v) }
  get textContent(): string { return '' }
}

class MiniDocumentFragment extends MiniNode {
  constructor(doc: MiniDocument) {
    super(11, '#document-fragment', doc)
  }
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
      while (ancestor && !matchesSingleSelector(ancestor, parts[i])) {
        ancestor = ancestor.parentElement
      }
      if (!ancestor) {
        ok = false
        break
      }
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
        if (next) set.add(name)
        else set.delete(name)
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

  setAttribute(name: string, value: string): void {
    this.attrs.set(String(name).toLowerCase(), String(value))
  }

  getAttribute(name: string): string | null {
    const k = String(name).toLowerCase()
    if (k === 'style') return this.style.cssText || null
    return this.attrs.get(k) ?? null
  }

  removeAttribute(name: string): void {
    this.attrs.delete(String(name).toLowerCase())
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(String(name).toLowerCase())
  }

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

  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  click(): void {
    if (this.hasAttribute('disabled')) return
    this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }))
  }

  focus(): void {}
  blur(): void {}
}

class MiniButtonElement extends MiniElement {
  get disabled(): boolean { return this.hasAttribute('disabled') }
  set disabled(v: boolean) {
    if (v) this.setAttribute('disabled', '')
    else this.removeAttribute('disabled')
  }
}

class MiniInputElement extends MiniElement {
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
  set value(v: string) {
    this._value = v == null ? '' : String(v)
  }
}

class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement
  readonly head: MiniElement
  readonly body: MiniElement
  readonly defaultView: MiniWindow
  hidden = false
  readyState = 'complete'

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
    if (lower === 'button') return new MiniButtonElement(lower, this)
    if (lower === 'input') return new MiniInputElement(lower, this)
    if (lower === 'select') return new MiniSelectElement(lower, this)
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

class MiniHTMLIFrameElement extends MiniElement {}

class MiniTextAreaElement extends MiniElement {
  private _value = ''
  disabled = false
  readOnly = false
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
}

class MiniOptionElement extends MiniElement {
  private _value?: string
  get value(): string { return this._value ?? this.getAttribute('value') ?? this.textContent }
  set value(v: string) { this._value = String(v); this.setAttribute('value', String(v)) }
  get selected(): boolean { return this.hasAttribute('selected') }
  set selected(v: boolean) { if (v) this.setAttribute('selected', 'selected'); else this.removeAttribute('selected') }
}

class MiniWindow {
  innerWidth = 380
  innerHeight = 760
  readonly document: MiniDocument
  readonly _listeners = new Map<string, Array<{ fn: (e: MiniEvent) => void; capture: boolean }>>()
  readonly navigator = { userAgent: 'node-test-dom', platform: process.platform === 'win32' ? 'Win32' : 'Linux' }
  Node = MiniNode
  Element = MiniElement
  HTMLElement = MiniElement
  HTMLButtonElement = MiniButtonElement
  SVGElement = MiniElement
  HTMLIFrameElement = MiniHTMLIFrameElement
  HTMLInputElement = MiniInputElement
  HTMLTextAreaElement = MiniTextAreaElement
  HTMLSelectElement = MiniSelectElement
  HTMLOptionElement = MiniOptionElement
  DocumentFragment = MiniDocumentFragment
  Text = MiniText
  Comment = MiniComment
  Event = MiniEvent
  KeyboardEvent = MiniKeyboardEvent
  MutationObserver = MiniMutationObserver
  ResizeObserver = MiniResizeObserver

  constructor() {
    this.document = new MiniDocument(this)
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

  getComputedStyle = () => ({ getPropertyValue: () => '' })
  matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
}

function installGlobalDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const keys = [
    'window', 'document', 'Node', 'Element', 'HTMLElement', 'HTMLButtonElement', 'SVGElement',
    'HTMLIFrameElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLOptionElement',
    'Event', 'KeyboardEvent', 'MutationObserver', 'ResizeObserver', 'getComputedStyle',
    'IS_REACT_ACT_ENVIRONMENT', 'localStorage',
  ]
  const prev = new Map<string, PropertyDescriptor | undefined>()
  for (const k of keys) prev.set(k, Object.getOwnPropertyDescriptor(g, k))

  const assignGlobal = (k: string, val: unknown): void => {
    Object.defineProperty(g, k, { configurable: true, writable: true, value: val })
  }

  assignGlobal('window', win)
  assignGlobal('document', win.document)
  assignGlobal('Node', MiniNode)
  assignGlobal('Element', MiniElement)
  assignGlobal('HTMLElement', MiniElement)
  assignGlobal('HTMLButtonElement', MiniButtonElement)
  assignGlobal('SVGElement', MiniElement)
  assignGlobal('HTMLIFrameElement', MiniHTMLIFrameElement)
  assignGlobal('HTMLInputElement', MiniInputElement)
  assignGlobal('HTMLTextAreaElement', MiniTextAreaElement)
  assignGlobal('HTMLSelectElement', MiniSelectElement)
  assignGlobal('HTMLOptionElement', MiniOptionElement)
  assignGlobal('Event', MiniEvent)
  assignGlobal('KeyboardEvent', MiniKeyboardEvent)
  assignGlobal('MutationObserver', MiniMutationObserver)
  assignGlobal('ResizeObserver', MiniResizeObserver)
  assignGlobal('getComputedStyle', win.getComputedStyle)
  assignGlobal('IS_REACT_ACT_ENVIRONMENT', true)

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
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((r) => setTimeout(r, 0))
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3000,
  label = 'condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await React.act(async () => {
      await sleep(25)
      await flushMicrotasks(6)
    })
    if (predicate()) return
  }
  throw new Error(`waitFor timeout (${timeoutMs}ms): ${label}`)
}

// ---------------------------------------------------------------------------
// 动态导入 React 19、真实 Sidecar Daemon 与被测 src/web 模块
// ---------------------------------------------------------------------------

const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
const webMod = await import('../src/web/index.js')
const { default: ChecksFeature } = await import('../src/web/features/checks/index.js')
const { startSidecarDaemon } = await import('../src/server/sidecar-main.js')

describe('阶段二 #06 原生环境检查与多追踪器后端选择页签端到端测试', () => {
  it('端到端验证：探测后端列表与 markdown 激活态、切换后端重同步、重跑检查链与协助修复提示词投递', async (t) => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p2-t6-checks-'))
    const dataDir = path.join(tmpRoot, 'plugin-data')
    const homeDir = path.join(tmpRoot, 'home')
    const pluginRoot = path.join(tmpRoot, 'plugin-root')
    const wsDir = path.join(tmpRoot, 'ws-markdown-and-gh')

    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    await fsp.mkdir(path.join(pluginRoot, 'skills', 'wayfinder'), { recursive: true })
    await fsp.writeFile(
      path.join(pluginRoot, 'plugin.json'),
      JSON.stringify({ name: 'mattpocock-skills-deck', version: '2.0.0-p2-t6' }),
      'utf8',
    )
    await fsp.writeFile(path.join(pluginRoot, 'skills', 'wayfinder', 'SKILL.md'), '# wayfinder\n', 'utf8')

    // 布置 .scratch/issues（不置入 .git/config 与 workspace.yaml），使真实探测激活 markdown（自动匹配），
    // 且暂不创建 docs/agents/issue-tracker.md 以自然触发未通过检查项
    await fsp.mkdir(path.join(wsDir, '.scratch', 'issues'), { recursive: true })
    await fsp.writeFile(path.join(wsDir, '.scratch', 'README.md'), '# Temp Markdown Workspace\n', 'utf8')

    const webToken = 'test-web-token-p2-t6'
    const daemon = await startSidecarDaemon({
      standalone: true,
      pluginRoot,
      dataDir,
      homeDir,
      webPort: 0,
      webToken,
      installSignalHandlers: false,
      stderrWrite: () => {},
      stdoutWrite: () => {},
    })
    assert.ok(daemon.webPort && daemon.webPort > 0, 'standalone Sidecar 应监听真实 HTTP 端口')
    const baseUrl = `http://127.0.0.1:${daemon.webPort}`

    const win = new MiniWindow()
    const restoreDom = installGlobalDom(win)
    let cleanupReact: (() => Promise<void>) | null = null

    t.after(async () => {
      if (cleanupReact) await cleanupReact()
      restoreDom()
      await daemon.close()
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    })

    const apiCalls: Array<{ path: string; body: Record<string, unknown>; status?: number; resText?: string }> = []
    const spyingFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const parsedUrl = new URL(input)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      const entry: { path: string; body: Record<string, unknown>; status?: number; resText?: string } = {
        path: parsedUrl.pathname,
        body,
      }
      apiCalls.push(entry)
      const headers = new Headers(init?.headers || {})
      headers.set('connection', 'close')
      const resp = await globalThis.fetch(input, { ...init, headers })
      entry.status = resp.status
      if (parsedUrl.pathname === '/api/v1/workspace.selectBackend') {
        const txt = await resp.clone().text()
        entry.resText = txt
      }
      return resp
    }

    const store = webMod.createClientStore({ initialTab: 'checks' })
    const api = webMod.createWebApiClient({
      baseUrl,
      token: webToken,
      fetchImpl: spyingFetch,
    })
    const copiedDiagnostics: string[] = []
    const host = webMod.createSidecarHostBridge({
      sidecarApi: {
        getWorkspaceUris: async () => [wsDir],
      },
      clipboardWrite: async (text) => {
        copiedDiagnostics.push(text)
        return true
      },
    })
    const sync = webMod.createSyncController({
      api,
      store,
      host,
      pollIntervalMs: 60_000,
      attentionIntervalMs: 60_000,
      windowObj: win as unknown as webMod.VisibilityWindowLike,
      documentObj: win.document as unknown as webMod.VisibilityDocumentLike,
      ResizeObserverCtor: MiniResizeObserver as unknown as typeof ResizeObserver,
    })

    let refreshCount = 0
    const origRefresh = sync.refreshCurrent.bind(sync)
    sync.refreshCurrent = async (force = true) => {
      refreshCount += 1
      await origRefresh(force)
    }

    const deliveredPrompts: Array<{ text: string; opts?: webMod.DeliverPromptOptions }> = []
    const toasts: string[] = []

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

    const renderChecksWithShell = async () => {
      await React.act(async () => {
        root.render(
          React.createElement(webMod.AppShell, {
            store,
            api,
            host,
            sync,
            featureOverrides: {
              checks: (props) =>
                React.createElement(ChecksFeature, {
                  ...props,
                  flashToast: (msg) => {
                    toasts.push(msg)
                    props.flashToast(msg)
                  },
                  deliverPrompt: async (text, opts) => {
                    deliveredPrompts.push({ text, opts })
                    return { ok: true, via: 'agent' }
                  },
                }),
            },
          }),
        )
        await sync.start()
      })
      await waitFor(
        () => Boolean(rootEl.querySelector('[data-testid="detect-source-badge"]') && rootEl.querySelector('[data-testid="checks-step-list"]')),
        4000,
        'initial detect and checks-step-list render',
      )
    }

    await renderChecksWithShell()

    // 1. 验证：探测到的后端列表与当前激活的 markdown 后端
    assert.ok(rootEl.querySelector('[data-feature-tab="checks"]'), '应渲染环境检查页签')
    const activeBadge = rootEl.querySelector('[data-testid="active-backend-badge"]')
    assert.ok(activeBadge, '应显示当前激活后端徽章')
    assert.equal(activeBadge.getAttribute('data-backend-id'), 'markdown', '初始激活后端应为 markdown')

    const sourceBadge = rootEl.querySelector('[data-testid="detect-source-badge"]')
    assert.ok(sourceBadge && sourceBadge.textContent.includes('自动匹配'), '应展示来源说明（matches -> 自动匹配）')

    for (const id of ['markdown', 'github', 'gitlab', 'gitea']) {
      assert.ok(rootEl.querySelector(`[data-testid="backend-card-${id}"]`), `应渲染候选后端卡片 ${id}`)
    }
    assert.equal(rootEl.querySelector('[data-testid="backend-card-markdown"]')?.getAttribute('data-active'), 'true')
    assert.equal(rootEl.querySelector('[data-testid="backend-card-github"]')?.getAttribute('data-available'), 'false')
    assert.equal(rootEl.querySelector('[data-testid="backend-card-gitlab"]')?.getAttribute('data-available'), 'false')
    assert.ok(rootEl.querySelector('[data-testid="backend-reason-gitlab"]')?.textContent, '不可用后端应展示不可用原因')

    // 验证环境检查链分步列表已渲染，且 tracker:initialized 尚未通过
    const stepList = rootEl.querySelector('[data-testid="checks-step-list"]')
    assert.ok(stepList && stepList.children.length > 0, '应渲染环境检查链分步列表')
    const unpassedList = rootEl.querySelector('[data-testid="checks-unpassed-list"]')
    assert.ok(unpassedList, '存在未通过项时应渲染未通过分组 checks-unpassed-list')
    const passedDetails = rootEl.querySelector('[data-testid="checks-passed-details"]')
    assert.ok(passedDetails, '已通过步骤应收入折叠容器 checks-passed-details')
    assert.equal(passedDetails.hasAttribute('open'), false, 'checks-passed-details 默认必须折叠（无 open 属性）')
    const passedSummary = rootEl.querySelector('[data-testid="checks-passed-summary"]')
    assert.ok(passedSummary && passedSummary.textContent.includes('已通过'), '折叠摘要应显示已通过计数')
    const passedList = rootEl.querySelector('[data-testid="checks-passed-list"]')
    assert.ok(passedList && passedList.children.length > 0, 'checks-passed-list 应保留全部已通过项')

    const initStepBefore = rootEl.querySelector('[data-testid="check-step-tracker:initialized"]')
    assert.ok(initStepBefore, '应包含 tracker:initialized 检查项')
    assert.notEqual(initStepBefore.getAttribute('data-step-tone'), 'pass', '未建 issue-tracker.md 前应为未通过态')

    // 验证失败步骤展示单条复制诊断与聚焦修复按钮
    const firstFailStep = unpassedList.querySelector('li[data-step-tone="fail"]')
    assert.ok(firstFailStep, '未通过分组中应包含至少一条 fail 步骤')
    const failStepId = (firstFailStep.getAttribute('data-testid') ?? '').replace(/^check-step-/, '')
    assert.ok(failStepId.length > 0, 'fail 步骤应具备合法 step.id')
    const copyStepBtn = rootEl.querySelector(`[data-testid="check-step-copy-${failStepId}"]`)
    const fixStepBtn = rootEl.querySelector(`[data-testid="check-step-fix-${failStepId}"]`)
    assert.ok(copyStepBtn, `失败项 ${failStepId} 应渲染单条复制诊断按钮 check-step-copy-*`)
    assert.ok(fixStepBtn, `失败项 ${failStepId} 应渲染单条聚焦修复按钮 check-step-fix-*`)

    const toastsBeforeCopy = toasts.length
    await React.act(async () => {
      copyStepBtn.click()
      await flushMicrotasks()
    })
    assert.equal(copiedDiagnostics.length, 1, '点击单条复制诊断应写入剪贴板')
    assert.ok(copiedDiagnostics[0].includes(failStepId), '复制的诊断文本应包含当前步骤 ID')
    assert.ok(copiedDiagnostics[0].includes(wsDir), '复制的诊断文本应包含当前工作区路径')
    assert.ok(toasts.length > toastsBeforeCopy, '复制单条诊断后应弹出 toast 提示')

    const promptsBeforeSingleFix = deliveredPrompts.length
    await React.act(async () => {
      fixStepBtn.click()
      await flushMicrotasks()
    })
    assert.equal(deliveredPrompts.length, promptsBeforeSingleFix + 1, '点击单条修复按钮应调用 deliverPrompt')
    const singleFixPrompt = deliveredPrompts[deliveredPrompts.length - 1]
    assert.ok(singleFixPrompt.text.includes(failStepId), '单条修复提示词应聚焦包含当前步骤 ID')
    assert.ok(singleFixPrompt.text.includes(wsDir), '单条修复提示词应包含当前工作区路径')
    assert.ok(singleFixPrompt.text.includes('markdown'), '单条修复提示词应包含当前后端上下文')
    assert.equal(singleFixPrompt.opts?.cwd, wsDir)

    // 2. 触发后端显式选择：点击可用候选 markdown -> 调用 /api/v1/workspace.selectBackend 并触发工作区重同步
    const selectCallsBefore = apiCalls.filter((c) => c.path === '/api/v1/workspace.selectBackend').length
    const refreshBeforeSwitch = refreshCount
    const markdownCard = rootEl.querySelector('[data-testid="backend-card-markdown"]')
    assert.ok(markdownCard, '应找到 markdown 候选卡片')

    await React.act(async () => {
      markdownCard.click()
    })
    await waitFor(
      () => (rootEl.querySelector('[data-testid="detect-source-badge"]')?.textContent ?? '').includes('显式绑定')
        && refreshCount > refreshBeforeSwitch
        && toasts.some((msg) => msg.includes('Markdown')),
      4000,
      'selectBackend markdown explicit and resync',
    )

    const selectCalls = apiCalls.filter((c) => c.path === '/api/v1/workspace.selectBackend')
    assert.equal(selectCalls.length, selectCallsBefore + 1, '点击候选后端应调用 /api/v1/workspace.selectBackend')
    assert.equal(selectCalls[selectCalls.length - 1].body.backendId, 'markdown')
    assert.equal(refreshCount, refreshBeforeSwitch + 1, '切换后端成功后应立即调用 sync.refreshCurrent 触发工作区重同步')
    assert.ok(
      apiCalls.some((c) => c.path === '/api/v1/snapshot.refresh' && c.body.reason === 'manual'),
      '重同步应发出 reason=manual 的 /api/v1/snapshot.refresh',
    )
    assert.ok(toasts.some((msg) => msg.includes('Markdown')), '切换成功后应触发 flashToast 提示')
    assert.equal(
      rootEl.querySelector('[data-testid="active-backend-badge"]')?.getAttribute('data-backend-id'),
      'markdown',
    )

    // 3. 写入 docs/agents/issue-tracker.md 后点击「重新检查」，验证调用 /api/v1/checks.run 并刷新 Store 与结果
    const passedBeforeRun = store.getWorkspaceBucket(wsDir)?.checks?.passed ?? 0
    await fsp.writeFile(path.join(wsDir, 'docs', 'agents', 'issue-tracker.md'), '# Local Markdown Tracker\n', 'utf8')

    const checksRunBefore = apiCalls.filter((c) => c.path === '/api/v1/checks.run').length
    const recheckBtn = rootEl.querySelector('[data-testid="checks-recheck-btn"]')
    assert.ok(recheckBtn, '应渲染「重新检查」按钮')

    await React.act(async () => {
      recheckBtn.click()
    })
    await waitFor(
      () => apiCalls.filter((c) => c.path === '/api/v1/checks.run').length === checksRunBefore + 1
        && (store.getWorkspaceBucket(wsDir)?.checks?.passed ?? 0) > passedBeforeRun,
      4000,
      'checks.run completion and store update',
    )

    const checksRunCalls = apiCalls.filter((c) => c.path === '/api/v1/checks.run')
    assert.equal(checksRunCalls.length, checksRunBefore + 1, '点击「重新检查」应调用 /api/v1/checks.run')
    assert.equal(checksRunCalls[checksRunCalls.length - 1].body.force, true, 'checks.run 应传递 force: true')

    const passedAfterRun = store.getWorkspaceBucket(wsDir)?.checks?.passed ?? 0
    assert.ok(passedAfterRun > passedBeforeRun, '重跑检查链后 Store 中的 passed 计数应刷新并递增')
    assert.equal(
      rootEl.querySelector('[data-testid="check-step-tracker:initialized"]')?.getAttribute('data-step-tone'),
      'pass',
      '刷新后 tracker:initialized 检查项应变为通过态',
    )

    // 4. 验证存在未通过项（缺少其余技能）时点击「让智能体协助修复」正确调用 deliverPrompt
    const assistBtn = rootEl.querySelector('[data-testid="checks-assist-fix-btn"]')
    assert.ok(assistBtn, '存在未通过项时应渲染「让智能体协助修复」按钮')
    const promptsBeforeAssistAll = deliveredPrompts.length

    await React.act(async () => {
      assistBtn.click()
      await flushMicrotasks()
    })

    assert.equal(deliveredPrompts.length, promptsBeforeAssistAll + 1, '点击「让智能体协助修复」应调用 deliverPrompt')
    const assistAllPrompt = deliveredPrompts[deliveredPrompts.length - 1]
    assert.ok(assistAllPrompt.text.includes('markdown'), '投递的修复提示词应包含当前后端上下文')
    assert.ok(assistAllPrompt.text.includes(wsDir), '投递的修复提示词应包含工作区路径上下文')
    assert.equal(assistAllPrompt.opts?.cwd, wsDir)
  })

  it('跨后端切换：从显式绑定的 gitea 切换至可用的本地 markdown 后端并触发重同步', async (t) => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p2-t6-switch-'))
    const dataDir = path.join(tmpRoot, 'plugin-data')
    const homeDir = path.join(tmpRoot, 'home')
    const pluginRoot = path.join(tmpRoot, 'plugin-root')
    const wsDir = path.join(tmpRoot, 'ws-switch')

    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    await fsp.mkdir(path.join(pluginRoot, 'skills', 'wayfinder'), { recursive: true })
    await fsp.writeFile(
      path.join(pluginRoot, 'plugin.json'),
      JSON.stringify({ name: 'mattpocock-skills-deck', version: '2.0.0-p2-t6' }),
      'utf8',
    )
    await fsp.writeFile(path.join(pluginRoot, 'skills', 'wayfinder', 'SKILL.md'), '# wayfinder\n', 'utf8')
    await fsp.mkdir(path.join(wsDir, '.scratch', 'issues'), { recursive: true })
    await fsp.writeFile(path.join(wsDir, '.scratch', 'README.md'), '# Switch Target\n', 'utf8')
    await fsp.mkdir(path.join(wsDir, 'docs', 'agents'), { recursive: true })
    await fsp.writeFile(
      path.join(wsDir, 'docs', 'agents', 'workspace.yaml'),
      `version: 2\nbackendId: gitea\npickedAt: ${Date.now()}\nsource: user\n`,
      'utf8',
    )

    const webToken = 'test-web-token-p2-t6-switch'
    const daemon = await startSidecarDaemon({
      standalone: true,
      pluginRoot,
      dataDir,
      homeDir,
      webPort: 0,
      webToken,
      installSignalHandlers: false,
      stderrWrite: () => {},
      stdoutWrite: () => {},
    })

    const win = new MiniWindow()
    const restoreDom = installGlobalDom(win)
    let cleanupReact: (() => Promise<void>) | null = null

    t.after(async () => {
      if (cleanupReact) await cleanupReact()
      restoreDom()
      await daemon.close()
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    })

    const apiCalls: Array<{ path: string; body: Record<string, unknown> }> = []
    const spyingFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const parsedUrl = new URL(input)
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      apiCalls.push({ path: parsedUrl.pathname, body })
      const headers = new Headers(init?.headers || {})
      headers.set('connection', 'close')
      return globalThis.fetch(input, { ...init, headers })
    }

    const store = webMod.createClientStore({ initialTab: 'checks' })
    const api = webMod.createWebApiClient({
      baseUrl: `http://127.0.0.1:${daemon.webPort}`,
      token: webToken,
      fetchImpl: spyingFetch,
    })
    const host = webMod.createSidecarHostBridge({
      sidecarApi: { getWorkspaceUris: async () => [wsDir] },
    })
    const sync = webMod.createSyncController({
      api,
      store,
      host,
      pollIntervalMs: 60_000,
      attentionIntervalMs: 60_000,
      windowObj: win as unknown as webMod.VisibilityWindowLike,
      documentObj: win.document as unknown as webMod.VisibilityDocumentLike,
      ResizeObserverCtor: MiniResizeObserver as unknown as typeof ResizeObserver,
    })

    let refreshCount = 0
    const origRefresh = sync.refreshCurrent.bind(sync)
    sync.refreshCurrent = async (force = true) => {
      refreshCount += 1
      await origRefresh(force)
    }

    const toasts: string[] = []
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
      root.render(
        React.createElement(webMod.AppShell, {
          store,
          api,
          host,
          sync,
          featureOverrides: {
            checks: (props) =>
              React.createElement(ChecksFeature, {
                ...props,
                flashToast: (msg) => {
                  toasts.push(msg)
                  props.flashToast(msg)
                },
              }),
          },
        }),
      )
      await sync.start()
    })

    await waitFor(
      () => rootEl.querySelector('[data-testid="active-backend-badge"]')?.getAttribute('data-backend-id') === 'gitea'
        && rootEl.querySelector('[data-testid="backend-card-markdown"]')?.getAttribute('data-available') === 'true',
      6000,
      'initial gitea active with markdown candidate available',
    )

    const refreshBefore = refreshCount
    const mdBtn = rootEl.querySelector('[data-testid="backend-card-markdown"]')
    assert.ok(mdBtn)
    await React.act(async () => {
      mdBtn.click()
    })
    await waitFor(
      () => rootEl.querySelector('[data-testid="active-backend-badge"]')?.getAttribute('data-backend-id') === 'markdown'
        && refreshCount === refreshBefore + 1,
      5000,
      'cross-backend switch from gitea to markdown',
    )

    const selectCalls = apiCalls.filter((c) => c.path === '/api/v1/workspace.selectBackend')
    assert.equal(selectCalls.length, 1)
    assert.equal(selectCalls[0].body.backendId, 'markdown')
    assert.ok(toasts.some((m) => m.includes('Markdown')))
  })
})
