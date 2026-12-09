/**
 * tests/phase3-t4-web-skills.test.mts
 *
 * 阶段三波次二 #04 原生双语技能阅读页、3 层交叉引用详情栈与一键送达端到端测试：
 *   1. 基于真实 `createSidecarAssembly`（指向仓库真实 `pluginRoot`，读取真实 27 份 `skills/` 与 `skills-zh/` 文档）
 *      + `createSidecarServices` + `createWebRouteHandler` 真实 HTTP Web 通道；
 *   2. 挂载 `AppShell`（传递 `featureOverrides={{ skills: SkillsFeature }}` 并切到 `skills` 页签）；
 *   3. 覆盖全量 27 个技能与 `core`/`common`/`rare` 重要度色点、固定 `/ask-matt` 推荐药丸、
 *      `wayfinder` 中/英双语切换（含界面切到 `en` 仍可见切换按钮）、H2/H3 目录大纲提取与跳转、
 *      4 次连续交叉压栈验证栈上限严格为 3（挤出最底层）及逐层退回列表、
 *      英文态/中文态分别复制 `skills/` 与 `skills-zh/` 路径，以及列表/详情底栏 `deliverPrompt` 送达 `/<name>`。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import { registerHooks } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 注册测试内 .tsx 即时转译钩子，使 Node 24 可直接加载 React 组件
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
// 轻量 DOM 夹具（专供 Node 24 下运行真实 React 19 createRoot + act）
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
      const entries = (node instanceof MiniNode ? node.listeners.get(event.type) : win?._listeners.get(event.type)) ?? []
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
      const entries = (node instanceof MiniNode ? node.listeners.get(event.type) : win?._listeners.get(event.type)) ?? []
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
        const prefixOp = expr[eqIdx - 1]
        const hasOp = prefixOp === '^' || prefixOp === '$' || prefixOp === '*'
        const attrName = (hasOp ? expr.slice(0, eqIdx - 1) : expr.slice(0, eqIdx)).trim()
        const rawVal = expr.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '')
        const actual = el.getAttribute(attrName)
        if (actual === null) return false
        if (prefixOp === '^') {
          if (!actual.startsWith(rawVal)) return false
        } else if (prefixOp === '$') {
          if (!actual.endsWith(rawVal)) return false
        } else if (prefixOp === '*') {
          if (!actual.includes(rawVal)) return false
        } else if (actual !== rawVal) {
          return false
        }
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
  scrollTop = 0
  offsetTop = 48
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
  private _checked = false
  disabled = false
  readOnly = false
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
  get checked(): boolean { return this._checked }
  set checked(v: boolean) { this._checked = Boolean(v) }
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
  innerWidth = 390
  innerHeight = 760
  readonly document: MiniDocument
  readonly _listeners = new Map<string, Array<{ fn: (e: MiniEvent) => void; capture: boolean }>>()
  readonly location = { href: 'http://127.0.0.1:0/', assign: () => {} }
  readonly navigator: {
    userAgent: string
    platform: string
    clipboard: { writeText: (text: string) => Promise<void> }
  }
  Node = MiniNode
  Element = MiniElement
  HTMLElement = MiniElement
  HTMLButtonElement = MiniButtonElement
  SVGElement = MiniElement
  HTMLIFrameElement = MiniElement
  HTMLInputElement = MiniInputElement
  HTMLSelectElement = MiniSelectElement
  HTMLOptionElement = MiniOptionElement
  DocumentFragment = MiniDocumentFragment
  Text = MiniText
  Comment = MiniComment
  Event = MiniEvent
  MutationObserver = MiniMutationObserver
  ResizeObserver = MiniResizeObserver

  constructor(clipboardWrite: (text: string) => Promise<void>) {
    this.document = new MiniDocument(this)
    this.navigator = {
      userAgent: 'node-test-dom',
      platform: process.platform === 'win32' ? 'Win32' : 'Linux',
      clipboard: { writeText: clipboardWrite },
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
  getComputedStyle = () => ({ getPropertyValue: () => '' })
  matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
}

function installGlobalDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const keys = [
    'window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'HTMLButtonElement',
    'SVGElement', 'HTMLIFrameElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLOptionElement',
    'DocumentFragment', 'Text', 'Comment', 'Event', 'MutationObserver', 'ResizeObserver',
    'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT', 'localStorage',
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
  assign('HTMLButtonElement', MiniButtonElement)
  assign('SVGElement', MiniElement)
  assign('HTMLIFrameElement', MiniElement)
  assign('HTMLInputElement', MiniInputElement)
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
// 动态加载 React 19、真实服务端装配与 src/web 模块
// ---------------------------------------------------------------------------

const restoreBootDom = installGlobalDom(new MiniWindow(async () => {}))
const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
restoreBootDom()

const webMod = await import('../src/web/index.js')
const { SKILLS } = await import('../src/shared/matt-skills.js')
const { default: SkillsFeature } = await import('../src/web/features/skills/index.js')
const { extractMarkdownHeadings, renderSkillMarkdown } = await import('../src/web/features/skills/skills-markdown.js')
const { createSidecarAssembly } = await import('../src/server/assembly.js')
const { createSidecarServices } = await import('../src/server/services/index.js')
const { createWebRouteHandler } = await import('../src/server/http/web-routes.js')

describe('阶段三 #04 原生双语技能阅读页、3 层栈与一键送达端到端测试', () => {
  it('纯计算 Markdown 目录提取与 XSS 安全拦截', () => {
    const sampleMd = [
      '# Title',
      '## Plan, don\'t do',
      '```markdown',
      '## Inside Fence Should Ignore',
      '### Also Ignored',
      '```',
      '### The **map** body',
      'Click [bad](javascript:alert(1)) or `/wayfinder` or /tdd',
    ].join('\n')

    const headings = extractMarkdownHeadings(sampleMd)
    assert.deepEqual(
      headings.map((h) => ({ level: h.level, text: h.text })),
      [
        { level: 2, text: 'Plan, don\'t do' },
        { level: 3, text: 'The map body' },
      ],
    )

    const clicked: string[] = []
    const el = renderSkillMarkdown({
      md: sampleMd,
      lang: 'en',
      skillNames: new Set(SKILLS.map((s) => s.name)),
      onOpenSkill: (name) => clicked.push(name),
    })
    assert.ok(el)
    assert.equal(JSON.stringify(el).includes('javascript:alert'), false, '严禁将 javascript: 协议写入 href')
  })

  it('端到端验证：27 项清单与重要度、wayfinder 双语切换、TOC 提取、3 层阅读栈上限与退回、双语路径复制、deliverPrompt 送达及错误重试', async (t) => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p3-t4-skills-'))
    const dataDir = path.join(tmpRoot, 'plugin-data')
    const homeDir = path.join(tmpRoot, 'home')
    const wsDir = path.join(tmpRoot, 'ws-skills')

    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    await fsp.mkdir(path.join(wsDir, '.scratch'), { recursive: true })
    await fsp.writeFile(path.join(wsDir, '.scratch', 'README.md'), '# Skills Test WS\n', 'utf8')
    await fsp.mkdir(path.join(wsDir, 'docs', 'agents'), { recursive: true })
    await fsp.writeFile(
      path.join(wsDir, 'docs', 'agents', 'workspace.yaml'),
      `version: 2\nbackendId: markdown\npickedAt: ${Date.now()}\nsource: user\n`,
      'utf8',
    )

    // 使用真实仓库 pluginRoot 启动 SidecarAssembly + SidecarServices，读取真实 27 份 skills/ 与 skills-zh/
    const assembly = await createSidecarAssembly({
      pluginRoot: REPO_ROOT,
      dataDir,
      homeDir,
      pluginVersion: '2.0.0-p3-t4',
    })
    const services = createSidecarServices(assembly)
    const token = 'test-token-p3-t4-skills'
    const routeHandler = createWebRouteHandler(services, { webToken: token })

    let readDocCalls = 0
    let simulateNextReadDocError = false

    const server = http.createServer(async (req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
      if (reqUrl.pathname === '/api/v1/skills.readDoc') {
        readDocCalls += 1
        if (simulateNextReadDocError) {
          simulateNextReadDocError = false
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ ok: false, error: { code: 'internal', message: 'simulated readDoc failure' } }))
          return
        }
      }
      await routeHandler(req, res)
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}`

    let restoreDom: (() => void) | null = null
    let cleanupReact: (() => Promise<void>) | null = null

    t.after(async () => {
      if (cleanupReact) await cleanupReact()
      restoreDom?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await assembly.dispose().catch(() => {})
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    })

    const copiedTexts: string[] = []
    const win = new MiniWindow(async (text) => {
      copiedTexts.push(text)
    })
    restoreDom = installGlobalDom(win)

    const deliveredMessages: string[] = []
    const store = webMod.createClientStore()
    const api = webMod.createWebApiClient({ baseUrl, token })
    const host = webMod.createSidecarHostBridge({
      sidecarApi: {
        getWorkspaceUris: async () => [wsDir],
        agent: {
          sendMessage: async (text: string) => {
            deliveredMessages.push(text)
            return true
          },
        },
      },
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

    // 组合 AppShell（传递 featureOverrides={{ skills: SkillsFeature }}）与波次二占位过渡期回落挂载桥：
    // 若 AppShell 当前尚未接线 skills 插槽，则在同一 store/api/host/sync 驱动下挂载 SkillsFeature。
    const AppShellAny = webMod.AppShell as React.ComponentType<Record<string, unknown>>
    const TestHost = (): React.ReactElement => {
      const view = webMod.useClientStore(store, (s) => s.view)
      const shellWrapRef = React.useRef<HTMLDivElement | null>(null)
      const [hasShellSkills, setHasShellSkills] = React.useState<boolean>(false)

      React.useEffect(() => {
        const el = shellWrapRef.current
        setHasShellSkills(Boolean(el?.querySelector('[data-testid="transition-panel-skills"]') === null && el?.querySelector('[data-feature-tab="skills"]')))
      }, [view.activeTab, view.activeCwd])

      const deliverPrompt = React.useCallback(
        async (text: string, opts: { label?: string; cwd?: string } = {}) => {
          const res = await host.sendMessage(text)
          void opts
          return res
        },
        [],
      )

      const trFn = React.useCallback(
        (key: string, vars?: Record<string, string | number | boolean | null | undefined>) =>
          webMod.tr(view.prefs.locale, key, vars),
        [view.prefs.locale],
      )
      const renderPromptFn = React.useCallback(
        (id: Parameters<typeof webMod.renderPrompt>[1], vars?: Record<string, string | number | boolean | null | undefined>) =>
          webMod.renderPrompt(view.prefs.locale, id, vars),
        [view.prefs.locale],
      )

      return React.createElement(
        'div',
        { 'data-testid': 'test-host' },
        React.createElement(
          'div',
          { ref: shellWrapRef },
          React.createElement(AppShellAny, {
            store,
            api,
            host,
            sync,
            featureOverrides: { skills: SkillsFeature },
          }),
        ),
        view.activeTab === 'skills' && view.activeCwd && !hasShellSkills
          ? React.createElement(SkillsFeature, {
              store,
              api,
              host,
              sync,
              locale: view.prefs.locale,
              tr: trFn,
              renderPrompt: renderPromptFn,
              activeCwd: view.activeCwd,
              flashToast: () => {},
              deliverPrompt,
              navigateTab: (tab) => store.setActiveTab(tab),
            })
          : null,
      )
    }

    await React.act(async () => {
      root.render(React.createElement(TestHost))
      await sync.start()
      await sleep(30)
      await flushMicrotasks(10)
    })

    // 切换到 skills 页签
    await React.act(async () => {
      rootEl.querySelector('[data-tab-id="skills"]')?.click()
      await sleep(50)
      await flushMicrotasks(12)
    })

    // 1. 验证渲染全部 27 个技能 + core/common/rare 重要度标记 + 固定 /ask-matt 推荐药丸
    await waitFor(
      () => rootEl.querySelectorAll('[data-testid^="skill-row-"]').length === 27,
      3000,
      '应渲染全部 27 个技能行',
    )

    const recBarTitle = rootEl.querySelector('[data-testid="skills-recommended-title"]')?.textContent
    assert.equal(recBarTitle, webMod.tr('zh', 'skill.generic'))
    const askMattPill = rootEl.querySelector('[data-testid="skill-rec-ask-matt"]')
    assert.ok(askMattPill, '应渲染固定 /ask-matt 推荐药丸')
    assert.equal(askMattPill.textContent, '/ask-matt')

    assert.equal(rootEl.querySelectorAll('[data-testid^="skill-row-"]').length, 27)
    assert.equal(rootEl.querySelector('[data-testid="skill-row-wayfinder"]')?.getAttribute('data-importance'), 'core')
    assert.equal(rootEl.querySelector('[data-testid="skill-row-tdd"]')?.getAttribute('data-importance'), 'common')
    assert.equal(rootEl.querySelector('[data-testid="skill-row-wizard"]')?.getAttribute('data-importance'), 'rare')
    assert.ok(rootEl.querySelector('[data-testid="skill-row-wayfinder"]')?.textContent.includes(webMod.tr('zh', 'skilldesc.wayfinder')))

    // 2. 点开 wayfinder 详情：默认英文原文；切换界面语言到 en 后双语切换按钮仍可见；点击切换到中文译文（零二次请求）
    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-detail-btn-wayfinder"]')?.click()
    })

    await waitFor(
      () => rootEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-phase') === 'ready',
      3000,
      'wayfinder 详情应加载完成',
    )

    assert.equal(rootEl.querySelector('[data-testid="skill-detail-markdown"]')?.getAttribute('data-lang'), 'en')
    assert.ok(rootEl.querySelector('[data-testid="skill-detail-markdown"]')?.textContent.includes("Plan, don't do"))
    assert.ok(rootEl.querySelector('[data-testid="skill-lang-toggle"]'), '存在中文译文时必须渲染双语切换按钮')

    // 切界面语言到 en，确认双语切换按钮依然可见
    await React.act(async () => {
      rootEl.querySelector('[data-testid="locale-toggle-btn"]')?.click()
      await sleep(30)
      await flushMicrotasks(10)
    })
    assert.equal(store.getState().view.prefs.locale, 'en')
    assert.ok(rootEl.querySelector('[data-testid="skill-lang-toggle"]'), '界面语言切到 en 后双语切换按钮仍必须可见')

    const callsBeforeLangToggle = readDocCalls
    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-lang-toggle"]')?.click()
    })
    assert.equal(readDocCalls, callsBeforeLangToggle, '中/英双语切换必须零二次网络请求')
    assert.equal(rootEl.querySelector('[data-testid="skill-detail-markdown"]')?.getAttribute('data-lang'), 'zh')
    assert.ok(rootEl.querySelector('[data-testid="skill-detail-markdown"]')?.textContent.includes('先规划，不要动手'))

    // 切回英文用于目录大纲与路径复制核对
    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-lang-toggle"]')?.click()
    })
    assert.equal(rootEl.querySelector('[data-testid="skill-detail-markdown"]')?.getAttribute('data-lang'), 'en')

    // 3. 验证目录大纲（H2/H3）提取与渲染，且跳过代码块内的 ## Destination
    const tocItems = rootEl.querySelectorAll('[data-testid^="skill-toc-item-"]')
    assert.ok(tocItems.length >= 5, 'wayfinder 目录大纲应包含 H2/H3 标题')
    const tocText = tocItems.map((el) => el.textContent).join(' | ')
    assert.ok(tocText.includes("Plan, don't do"))
    assert.ok(tocText.includes('The map body'))

    // 测试回到顶部按钮
    const detailBody = rootEl.querySelector('[data-testid="skill-detail-body"]') as unknown as MiniElement
    detailBody.scrollTop = 240
    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-scroll-top"]')?.click()
    })
    assert.equal(detailBody.scrollTop, 0, '点击回到顶部按钮应将正文 scrollTop 置为 0')

    // 4. 英文态与中文态分别点击复制路径
    const expectedWayfinderEnPath = path.resolve(REPO_ROOT, 'skills', 'wayfinder', 'SKILL.md')
    const expectedWayfinderZhPath = path.resolve(REPO_ROOT, 'skills-zh', 'wayfinder', 'SKILL.md')

    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-copy-path"]')?.click()
      await flushMicrotasks(6)
    })
    assert.equal(path.resolve(copiedTexts[copiedTexts.length - 1] || ''), expectedWayfinderEnPath)

    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-lang-toggle"]')?.click()
    })
    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-copy-path"]')?.click()
      await flushMicrotasks(6)
    })
    assert.equal(path.resolve(copiedTexts[copiedTexts.length - 1] || ''), expectedWayfinderZhPath)

    // 5. 详情底栏一键使用/触发按钮（deliverPrompt('/wayfinder')）
    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-detail-trigger"]')?.click()
      await flushMicrotasks(6)
    })
    assert.equal(deliveredMessages[deliveredMessages.length - 1], '/wayfinder')

    // 6. 3 层交叉引用阅读栈测试：wayfinder (1) -> /ask-matt (2) -> /to-spec (3) -> /setup-matt-pocock-skills (3, 挤掉 wayfinder)
    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-rec-ask-matt"]')?.click()
    })
    await waitFor(
      () => rootEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-skill-name') === 'ask-matt'
        && rootEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-phase') === 'ready',
      3000,
      '第 2 层 ask-matt 应加载完成',
    )
    assert.equal(rootEl.querySelector('[data-testid="skill-stack-depth"]')?.getAttribute('data-stack-depth'), '2')

    await React.act(async () => {
      rootEl.querySelector('[data-skill-ref="to-spec"]')?.click()
    })
    await waitFor(
      () => rootEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-skill-name') === 'to-spec'
        && rootEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-phase') === 'ready',
      3000,
      '第 3 层 to-spec 应加载完成',
    )
    assert.equal(rootEl.querySelector('[data-testid="skill-stack-depth"]')?.getAttribute('data-stack-depth'), '3')

    await React.act(async () => {
      rootEl.querySelector('[data-skill-ref="setup-matt-pocock-skills"]')?.click()
    })
    await waitFor(
      () => rootEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-skill-name') === 'setup-matt-pocock-skills'
        && rootEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-phase') === 'ready',
      3000,
      '第 4 次压栈 setup-matt-pocock-skills 应加载完成且栈深上限为 3',
    )
    assert.equal(rootEl.querySelector('[data-testid="skill-stack-depth"]')?.getAttribute('data-stack-depth'), '3')

    // 逐层关闭回退：setup-matt-pocock-skills -> to-spec -> ask-matt -> 列表（wayfinder 已被挤出）
    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-detail-back"]')?.click()
    })
    assert.equal(rootEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-skill-name'), 'to-spec')
    assert.equal(rootEl.querySelector('[data-testid="skill-stack-depth"]')?.getAttribute('data-stack-depth'), '2')

    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-detail-back"]')?.click()
    })
    assert.equal(rootEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-skill-name'), 'ask-matt')
    assert.equal(rootEl.querySelector('[data-testid="skill-stack-depth"]')?.getAttribute('data-stack-depth'), '1')

    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-detail-back"]')?.click()
    })
    assert.equal(rootEl.querySelector('[data-testid="skill-detail-reader"]'), null, '第 3 次关闭后应回到列表视图')
    assert.ok(rootEl.querySelector('[data-testid="skills-list-view"]'), '栈空后应展示技能列表')

    // 7. 列表行触发按钮（deliverPrompt('/tdd')）
    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-trigger-btn-tdd"]')?.click()
      await flushMicrotasks(6)
    })
    assert.equal(deliveredMessages[deliveredMessages.length - 1], '/tdd')

    // 8. 异常读失败时渲染错误卡片并可通过「重试」恢复
    simulateNextReadDocError = true
    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-detail-btn-tdd"]')?.click()
    })
    await waitFor(
      () => rootEl.querySelector('[data-testid="skill-detail-error"]') !== null,
      3000,
      '模拟读失败时应展示错误卡片',
    )

    await React.act(async () => {
      rootEl.querySelector('[data-testid="skill-detail-retry"]')?.click()
    })
    await waitFor(
      () => rootEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-phase') === 'ready',
      3000,
      '点击重试后 tdd 详情应成功恢复展示',
    )
    assert.equal(rootEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-skill-name'), 'tdd')
  })
})
