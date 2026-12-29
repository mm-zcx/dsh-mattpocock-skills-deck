/**
 * tests/r07-settings-logs-polish.test.mts
 *
 * R07 配置、提示词模板与诊断日志页签操作动线优化验收测试：
 *   1. 静态门禁：零裸色值/零 !important/零 @media/零未定义 Token、窄侧栏防溢出规则、纯 TS 与有效行数 ≤ 350；
 *   2. 纯工具函数：resolveNextSubtabIndex / isCancelEscapeKey / isTemplateDraftDirty；
 *   3. LogsSection + useSettingsController：清空日志内联二次确认（默认聚焦取消、Escape 取消与回焦、IME 防误关、data.ok=false 不误关）、
 *      导出/打开目录/复制路径同步防连点与 aria-live 播报、打开目录失败兜底、调试开关对齐与失败回滚（不被状态刷新冲掉）；
 *   4. TemplatesSection + TemplateItemCard：多模板草稿隔离与「未保存」徽标、恢复默认与空保存内联二次确认（Escape 取消并回焦）、
 *      保存失败保留草稿并在卡片内贴身报错、同步防连点；
 *   5. 子页签 WAI-ARIA Tabs 键盘导航（roving tabIndex + 方向键/Home/End）、PrefsSection 按键防连点与内联反馈、LocalSettingsCard 平实文案与超出 4 项提示。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import { registerHooks } from 'node:module'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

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
// 零依赖轻量 DOM 夹具（记录 activeElement 以校验焦点转移与回焦）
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
  get cssText(): string { return Array.from(this.props.entries()).map(([k, v]) => `${k}:${v}`).join(';') }
  set cssText(raw: string) {
    this.props.clear()
    for (const part of String(raw || '').split(';')) {
      const idx = part.indexOf(':')
      if (idx > 0) this.props.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim())
    }
  }
  setProperty(name: string, value: string | null): void {
    const k = camelToKebab(String(name).trim())
    const v = value == null ? '' : String(value).trim()
    if (!v) this.props.delete(k)
    else this.props.set(k, v)
  }
  getPropertyValue(name: string): string { return this.props.get(camelToKebab(String(name).trim())) ?? '' }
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
  key = ''
  isComposing = false
  ctrlKey = false
  metaKey = false
  altKey = false
  shiftKey = false
  target: unknown = null
  currentTarget: unknown = null
  defaultPrevented = false
  propagationStopped = false
  immediateStopped = false

  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type
    this.bubbles = Boolean(init.bubbles)
    this.cancelable = init.cancelable !== false
    for (const k of ['key', 'isComposing', 'ctrlKey', 'metaKey', 'altKey', 'shiftKey'] as const) {
      if (init[k] !== undefined) (this as unknown as Record<string, unknown>)[k] = init[k]
    }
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
  focus(): void { if (this.ownerDocument) this.ownerDocument.activeElementRef = this }
  blur(): void { if (this.ownerDocument && this.ownerDocument.activeElementRef === this) this.ownerDocument.activeElementRef = this.ownerDocument.body }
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
  private _defaultValue = ''
  disabled = false
  readOnly = false
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
  get defaultValue(): string { return this._defaultValue }
  set defaultValue(v: string) {
    const next = v == null ? '' : String(v)
    this._defaultValue = next
    this.textContent = next
    this._value = next
  }
}

class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement
  readonly head: MiniElement
  readonly body: MiniElement
  readonly defaultView: MiniWindow
  activeElementRef: MiniElement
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
    this.activeElementRef = this.body
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
  }
  get activeElement(): MiniElement { return this.activeElementRef }
  createElement(tag: string): MiniElement {
    const lower = String(tag).toLowerCase()
    if (lower === 'input') return new MiniInputElement(lower, this)
    if (lower === 'textarea') return new MiniTextAreaElement(lower, this)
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

class MiniWindow {
  readonly document: MiniDocument
  readonly _listeners = new Map<string, Array<{ fn: (e: MiniEvent) => void; capture: boolean }>>()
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
  DocumentFragment = MiniDocumentFragment
  Text = MiniText
  Comment = MiniComment
  Event = MiniEvent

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
  getComputedStyle = (el: MiniElement) => ({ getPropertyValue: (prop: string) => el.style.getPropertyValue(prop) || '' })
}

function installGlobalDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const keys = [
    'window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'SVGElement',
    'HTMLIFrameElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'DocumentFragment', 'Text', 'Comment',
    'Event', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT',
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
  assign('DocumentFragment', MiniDocumentFragment)
  assign('Text', MiniText)
  assign('Comment', MiniComment)
  assign('Event', MiniEvent)
  assign('getComputedStyle', win.getComputedStyle)
  assign('IS_REACT_ACT_ENVIRONMENT', true)
  return () => {
    for (const [k, desc] of prev.entries()) {
      if (desc) Object.defineProperty(g, k, desc)
      else delete g[k]
    }
  }
}

async function flush(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setTimeout(r, 0))
  }
}

function deferred<T>() {
  let resolve!: (val: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

const restoreBoot = installGlobalDom(new MiniWindow())
const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
restoreBoot()

const { SettingsFeature } = await import('../src/web/features/settings/index.tsx')
const { resolveNextSubtabIndex, isCancelEscapeKey, isTemplateDraftDirty } = await import('../src/web/features/settings/settings-utils.js')
const { createClientStore } = await import('../src/web/state/store.js')
const { PREF_KEY_LOCALE, PREF_KEY_SEND_MODE } = await import('../src/web/inline/shared-prefs.js')
const { tr } = await import('../src/web/shell/i18n.js')

async function setTextareaValue(el: MiniElement, value: string): Promise<void> {
  await React.act(async () => {
    const desc = Object.getOwnPropertyDescriptor(MiniTextAreaElement.prototype, 'value')
    desc?.set?.call(el, value)
    el.dispatchEvent(new MiniEvent('input', { bubbles: true }))
    el.dispatchEvent(new MiniEvent('change', { bubbles: true }))
    await flush()
  })
}

async function pressKey(el: MiniElement, key: string, extra: Record<string, unknown> = {}): Promise<void> {
  await React.act(async () => {
    el.dispatchEvent(new MiniEvent('keydown', { bubbles: true, cancelable: true, key, ...extra }))
    await flush()
  })
}

function createHarness(options?: {
  clipboardWrite?: (text: string) => Promise<void>
  initialSettings?: Record<string, unknown>
  initialLogsStatus?: { enabled: boolean; level: string; logDir: string; fileCount: number }
}) {
  const win = new MiniWindow(options?.clipboardWrite)
  const restore = installGlobalDom(win)
  const rootEl = win.document.createElement('div')
  rootEl.id = 'root'
  win.document.body.appendChild(rootEl)
  const root = ReactDOMClient.createRoot(rootEl as unknown as Element)

  const store = createClientStore()
  const calls: Array<{ endpoint: string; payload: unknown }> = []
  const toasts: string[] = []
  let handlers: Record<string, (payload: unknown) => Promise<unknown>> = {}
  let currentSettings: Record<string, unknown> = options?.initialSettings ?? {
    version: 1,
    debug: { enabled: false, sampleRate: 1 },
    workspaces: {
      '/ws/1': { statusBar: 'show', deckTools: 'off', suggest: 'on' },
      '/ws/2': { statusBar: 'hide', deckTools: 'on', suggest: 'on' },
      '/ws/3': { statusBar: 'hide', deckTools: 'on', suggest: 'on' },
      '/ws/4': { statusBar: 'hide', deckTools: 'on', suggest: 'on' },
      '/ws/5': { statusBar: 'hide', deckTools: 'on', suggest: 'on' },
    },
    templates: {
      'tpl.diagnose': 'Saved custom diagnose {url}',
    },
  }
  let currentLogsStatus = options?.initialLogsStatus ?? {
    enabled: false,
    level: 'info',
    logDir: '/cache/logs',
    fileCount: 2,
  }

  const api = {
    call: async (endpoint: string, payload?: unknown) => {
      calls.push({ endpoint, payload })
      if (handlers[endpoint]) return handlers[endpoint](payload)
      if (endpoint === '/api/v1/settings.get') return { ok: true, data: { settings: currentSettings } }
      if (endpoint === '/api/v1/logs.status') return { ok: true, data: currentLogsStatus }
      if (endpoint === '/api/v1/prefs.get') return { ok: true, data: { prefs: {} } }
      if (endpoint === '/api/v1/settings.set') {
        const patch = (payload as { patch?: { templates?: Record<string, string | null> } })?.patch
        const nextTemplates = { ...(currentSettings.templates as Record<string, string> | undefined) }
        for (const [k, v] of Object.entries(patch?.templates ?? {})) {
          if (v === null) delete nextTemplates[k]
          else nextTemplates[k] = v
        }
        currentSettings = { ...currentSettings, templates: nextTemplates }
        return { ok: true, data: { settings: currentSettings } }
      }
      if (endpoint === '/api/v1/logs.switch.set') {
        const enabled = Boolean((payload as { enabled?: boolean })?.enabled)
        currentLogsStatus = { ...currentLogsStatus, enabled, level: enabled ? 'debug' : 'info' }
        return { ok: true, data: { ok: true, enabled } }
      }
      if (endpoint === '/api/v1/logs.export') {
        return { ok: true, data: { exportPath: '/cache/logs/bundle.txt', sizeBytes: 1024 } }
      }
      if (endpoint === '/api/v1/logs.openDir') {
        return { ok: true, data: { opened: true, dirPath: '/cache/logs' } }
      }
      if (endpoint === '/api/v1/logs.clear') {
        currentLogsStatus = { ...currentLogsStatus, fileCount: 0 }
        return { ok: true, data: { ok: true, removed: 2 } }
      }
      return { ok: false, error: { code: 'unknown', message: `Unhandled endpoint: ${endpoint}` } }
    },
  }

  const prefCalls: Array<{ key: string; value: string }> = []
  let prefHandler: ((key: string, value: string) => Promise<boolean>) | null = null
  const sync = {
    updatePref: async (key: string, value: string) => {
      prefCalls.push({ key, value })
      if (prefHandler) return prefHandler(key, value)
      store.applyPrefsEntries({ [key]: value })
      return true
    },
  }

  const mount = async () => {
    await React.act(async () => {
      root.render(React.createElement(SettingsFeature as never, {
        store,
        api,
        sync,
        locale: 'zh',
        tr: (k: string, vars?: Record<string, string | number>) => tr('zh', k, vars),
        activeCwd: '/ws/1',
        flashToast: (msg: string) => { toasts.push(msg) },
      } as never))
      await flush(10)
    })
  }

  const dispose = async () => {
    await React.act(async () => { root.unmount() })
    restore()
  }

  return {
    win,
    rootEl,
    calls,
    prefCalls,
    toasts,
    setHandler: (ep: string, fn: (payload: unknown) => Promise<unknown>) => { handlers[ep] = fn },
    clearHandler: (ep: string) => { delete handlers[ep] },
    setPrefHandler: (fn: ((key: string, value: string) => Promise<boolean>) | null) => { prefHandler = fn },
    setLogsStatusValue: (next: typeof currentLogsStatus) => { currentLogsStatus = next },
    mount,
    dispose,
  }
}

describe('R07 配置、提示词模板与诊断日志页签优化验收', () => {
  it('静态门禁：checks-settings.css 零裸色值/零未定义 Token/窄侧栏规则完备，settings 源码纯 TS 且 ≤350 有效行', () => {
    const tokensCss = fsSync.readFileSync(path.join(REPO_ROOT, 'src/web/styles/tokens.css'), 'utf8')
    const settingsCss = fsSync.readFileSync(path.join(REPO_ROOT, 'src/web/styles/checks-settings.css'), 'utf8')
    const definedTokens = new Set([...tokensCss.matchAll(/(--ms-[a-z0-9-]+):/g)].map((m) => m[1]))
    const usedTokens = [...new Set([...settingsCss.matchAll(/var\((--ms-[a-z0-9-]+)\)/g)].map((m) => m[1]))]
    const missingTokens = usedTokens.filter((t) => !definedTokens.has(t))
    assert.deepEqual(missingTokens, [], `checks-settings.css 存在未定义 Token: ${missingTokens.join(', ')}`)
    // 仅放行减少动态效果的无障碍媒体查询，其余响应式 @media 一律禁止（窄侧栏统一走 @container）
    assert.equal(
      /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|!important|@media(?!\s*\(prefers-reduced-motion:\s*reduce\))/.test(settingsCss),
      false,
      'checks-settings.css 严禁裸色值、!important 或非无障碍 @media',
    )
    assert.match(settingsCss, /@container\s+ms-shell\s*\(max-width:\s*360px\)/, '应包含 360px 窄侧栏容器查询')
    assert.match(settingsCss, /overflow-x:\s*clip/, '设置根容器应声明 overflow-x: clip 防止水平溢出')
    assert.match(settingsCss, /overflow-wrap:\s*anywhere/, '长路径应声明 overflow-wrap: anywhere')

    const settingsDir = path.join(REPO_ROOT, 'src/web/features/settings')
    const files = fsSync.readdirSync(settingsDir)
    for (const file of files) {
      const src = fsSync.readFileSync(path.join(settingsDir, file), 'utf8')
      const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
      const effectiveLines = src.split(/\r?\n/).filter((line) => {
        const t = line.trim()
        return t.length > 0 && !t.startsWith('//') && !t.startsWith('/*') && !t.startsWith('*')
      }).length
      assert.ok(effectiveLines <= 350, `${file} 有效行数 ${effectiveLines} 超过 350 行上限`)
      assert.equal(/\benum\s+\w+/.test(stripped), false, `${file} 禁止使用 TypeScript enum`)
      assert.equal(/from\s+['"]node:/.test(stripped), false, `${file} 禁止引用 node:* 内置模块`)
      assert.equal(/\blocalStorage\b/.test(stripped), false, `${file} 禁止使用 localStorage`)
      assert.equal(/window\.(confirm|alert)\s*\(/.test(stripped), false, `${file} 禁止调用 window.confirm/alert`)
    }
  })

  it('纯工具函数：子页签键盘索引计算、Escape 取消判据与模板草稿脏态比较', () => {
    assert.equal(resolveNextSubtabIndex(0, 'ArrowRight', 4), 1)
    assert.equal(resolveNextSubtabIndex(3, 'ArrowRight', 4), 0)
    assert.equal(resolveNextSubtabIndex(0, 'ArrowLeft', 4), 3)
    assert.equal(resolveNextSubtabIndex(2, 'ArrowUp', 4), 1)
    assert.equal(resolveNextSubtabIndex(1, 'ArrowDown', 4), 2)
    assert.equal(resolveNextSubtabIndex(2, 'Home', 4), 0)
    assert.equal(resolveNextSubtabIndex(1, 'End', 4), 3)
    assert.equal(resolveNextSubtabIndex(1, 'Enter', 4), null)
    assert.equal(resolveNextSubtabIndex(0, 'ArrowRight', 0), null)

    assert.equal(isCancelEscapeKey({ key: 'Escape' }), true)
    assert.equal(isCancelEscapeKey({ key: 'Escape', isComposing: true }), false)
    assert.equal(isCancelEscapeKey({ key: 'Escape', nativeEvent: { isComposing: true } }), false)
    assert.equal(isCancelEscapeKey({ key: 'Escape', ctrlKey: true }), false)
    assert.equal(isCancelEscapeKey({ key: 'Escape', shiftKey: true }), false)
    assert.equal(isCancelEscapeKey({ key: 'Enter' }), false)

    assert.equal(isTemplateDraftDirty('abc', 'abc'), false)
    assert.equal(isTemplateDraftDirty('abcd', 'abc'), true)
  })

  it('子页签键盘可达性、PrefsSection 按键防连点与 LocalSettingsCard 平实文案', async (t) => {
    const h = createHarness()
    t.after(() => h.dispose())
    await h.mount()

    const tabPrefs = h.rootEl.querySelector('[data-testid="settings-section-prefs"]')!
    const tabLocal = h.rootEl.querySelector('[data-testid="settings-section-local"]')!
    const tabLogs = h.rootEl.querySelector('[data-testid="settings-section-logs"]')!
    const tabAll = h.rootEl.querySelector('[data-testid="settings-section-all"]')!
    assert.equal(tabPrefs.getAttribute('tabindex'), '0')
    assert.equal(tabLocal.getAttribute('tabindex'), '-1')
    assert.equal(tabPrefs.getAttribute('aria-controls'), 'settings-pane-prefs')

    await pressKey(tabPrefs, 'ArrowRight')
    assert.equal(tabLocal.getAttribute('aria-selected'), 'true')
    assert.equal(tabLocal.getAttribute('tabindex'), '0')
    assert.equal(h.win.document.activeElement, tabLocal)

    await pressKey(tabLocal, 'End')
    assert.equal(tabAll.getAttribute('aria-selected'), 'true')
    assert.equal(h.win.document.activeElement, tabAll)

    await pressKey(tabAll, 'ArrowRight')
    assert.equal(tabPrefs.getAttribute('aria-selected'), 'true')
    assert.equal(h.win.document.activeElement, tabPrefs)

    await pressKey(tabPrefs, 'ArrowLeft')
    assert.equal(tabAll.getAttribute('aria-selected'), 'true')
    assert.equal(h.win.document.activeElement, tabAll)

    await pressKey(tabAll, 'Home')
    assert.equal(tabPrefs.getAttribute('aria-selected'), 'true')

    // LocalSettingsCard 文案与 >4 工作区记录提示
    const localCardText = h.rootEl.querySelector('[data-testid="local-settings-card"]')?.textContent ?? ''
    assert.ok(localCardText.includes('状态条：显示'), '应使用平实中文描述 statusBar')
    assert.ok(localCardText.includes('工具：关'), '应使用平实中文描述 deckTools')
    assert.ok(localCardText.includes('其余 1 个工作区记录'), '超过 4 条工作区记录时应明确提示')
    assert.equal(/bar=|tools=|suggest=/.test(localCardText), false, '不应直接暴露内部缩写字段名')

    // PrefsSection 同键同步防连点 + 不同键允许并发
    const prefGate = deferred<boolean>()
    h.setPrefHandler(async (key) => {
      if (key === PREF_KEY_LOCALE) return prefGate.promise
      return true
    })
    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="pref-locale-en"]')?.click()
      h.rootEl.querySelector('[data-testid="pref-locale-zh"]')?.click()
      h.rootEl.querySelector('[data-testid="pref-send-mode-context"]')?.click()
      await flush()
    })
    assert.equal(h.prefCalls.filter((c) => c.key === PREF_KEY_LOCALE).length, 1, '同一偏好键连点只应发一次请求')
    assert.equal(h.prefCalls.filter((c) => c.key === PREF_KEY_SEND_MODE).length, 1, '不同偏好键应允许同帧并发提交')

    await React.act(async () => {
      prefGate.resolve(false)
      await flush()
    })
    const prefFeedback = h.rootEl.querySelector('[data-testid="prefs-feedback"]')!
    assert.equal(prefFeedback.getAttribute('role'), 'alert')
    assert.ok(prefFeedback.textContent.includes('偏好保存失败'), '偏好保存失败应在分区内展示错误提示')
  })

  it('TemplatesSection：多模板草稿保留与「未保存」徽标、恢复默认与空保存二次确认、失败保留草稿贴身报错', async (t) => {
    const h = createHarness()
    t.after(() => h.dispose())
    await h.mount()

    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="tpl-edit-tpl.diagnose"]')?.click()
      await flush()
    })
    const diagArea = h.rootEl.querySelector('[data-testid="tpl-textarea-tpl.diagnose"]')!
    await setTextareaValue(diagArea, 'Edited diagnose {url}', )
    assert.ok(h.rootEl.querySelector('[data-testid="tpl-unsaved-tpl.diagnose"]'), '有未保存改动时应显示「未保存」徽标')
    assert.ok(h.rootEl.querySelector('[data-testid="tpl-unsaved-count"]')?.textContent.includes('1 项未保存'))

    // 切换编辑另一个模板不得丢弃 tpl.diagnose 的未保存草稿
    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="tpl-edit-tpl.fix"]')?.click()
      await flush()
    })
    assert.ok(h.rootEl.querySelector('[data-testid="tpl-unsaved-tpl.diagnose"]'), '切换编辑项后仍应保留原模板「未保存」徽标')

    // 切回 tpl.diagnose 后草稿仍在；保存失败时保留草稿并贴身提示错误
    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="tpl-edit-tpl.diagnose"]')?.click()
      await flush()
    })
    const reopenedArea = h.rootEl.querySelector('[data-testid="tpl-textarea-tpl.diagnose"]') as MiniTextAreaElement
    assert.equal(reopenedArea.value, 'Edited diagnose {url}')

    const saveGate = deferred<{ ok: false; error: { code: string; message: string } }>()
    h.setHandler('/api/v1/settings.set', async () => saveGate.promise)
    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="tpl-save-tpl.diagnose"]')?.click()
      h.rootEl.querySelector('[data-testid="tpl-save-tpl.diagnose"]')?.click()
      await flush()
    })
    assert.equal(h.calls.filter((c) => c.endpoint === '/api/v1/settings.set').length, 1, '连续双击保存只应发出一次请求')
    await React.act(async () => {
      saveGate.resolve({ ok: false, error: { code: 'io_error', message: '磁盘写入被拒' } })
      await flush()
    })
    assert.equal((h.rootEl.querySelector('[data-testid="tpl-textarea-tpl.diagnose"]') as MiniTextAreaElement).value, 'Edited diagnose {url}')
    assert.ok(h.rootEl.querySelector('[data-testid="tpl-error-tpl.diagnose"]')?.textContent.includes('磁盘写入被拒'), '保存失败应在卡片内贴身提示原因')
    assert.ok(h.rootEl.querySelector('[data-testid="tpl-unsaved-tpl.diagnose"]'), '保存失败后「未保存」徽标应继续保留')
    h.clearHandler('/api/v1/settings.set')

    // 清空草稿点击保存应弹内联二次确认而非静默删除覆盖
    await setTextareaValue(h.rootEl.querySelector('[data-testid="tpl-textarea-tpl.diagnose"]')!, '   ')
    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="tpl-save-tpl.diagnose"]')?.click()
      await flush()
    })
    const emptyConfirm = h.rootEl.querySelector('[data-testid="tpl-reset-confirm-box-tpl.diagnose"]')
    assert.ok(emptyConfirm, '空草稿保存时应出现内联二次确认条防误覆盖')
    assert.equal(h.calls.filter((c) => c.endpoint === '/api/v1/settings.set').length, 1)
    await pressKey(emptyConfirm, 'Escape')
    assert.equal(h.rootEl.querySelector('[data-testid="tpl-reset-confirm-box-tpl.diagnose"]'), null)
    assert.equal(h.win.document.activeElement, h.rootEl.querySelector('[data-testid="tpl-save-tpl.diagnose"]'))

    // 点击恢复默认 -> 聚焦取消 -> Escape 取消并回焦 -> 再次点击确认恢复默认
    const resetBtn = h.rootEl.querySelector('[data-testid="tpl-reset-tpl.diagnose"]')!
    await React.act(async () => {
      resetBtn.click()
      await flush()
    })
    const resetConfirmBox = h.rootEl.querySelector('[data-testid="tpl-reset-confirm-box-tpl.diagnose"]')!
    assert.equal(h.win.document.activeElement, h.rootEl.querySelector('[data-testid="tpl-reset-cancel-tpl.diagnose"]'))
    await pressKey(resetConfirmBox, 'Escape', { isComposing: true })
    assert.ok(h.rootEl.querySelector('[data-testid="tpl-reset-confirm-box-tpl.diagnose"]'), '输入法组词态 Escape 不得关闭确认条')
    await pressKey(resetConfirmBox, 'Escape')
    assert.equal(h.rootEl.querySelector('[data-testid="tpl-reset-confirm-box-tpl.diagnose"]'), null)
    assert.equal(h.win.document.activeElement, resetBtn)

    await React.act(async () => {
      resetBtn.click()
      await flush()
    })
    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="tpl-reset-confirm-tpl.diagnose"]')?.click()
      await flush()
    })
    assert.equal(h.calls.filter((c) => c.endpoint === '/api/v1/settings.set').length, 2)
    assert.equal(h.rootEl.querySelector('[data-testid="tpl-unsaved-tpl.diagnose"]'), null)
    assert.equal(h.rootEl.querySelector('[data-testid="tpl-reset-tpl.diagnose"]'), null, '恢复默认后不应再展示恢复按钮')
  })

  it('LogsSection：内联确认与 Escape 回焦、data.ok=false 防假成功、防连点、aria-live 反馈、调试开关对齐与失败回滚', async (t) => {
    const copied: string[] = []
    const h = createHarness({
      clipboardWrite: async (text) => { copied.push(text) },
    })
    t.after(() => h.dispose())
    await h.mount()

    // 1. 调试开关：请求失败时回滚至原状态并明示原因
    h.setHandler('/api/v1/logs.switch.set', async () => ({ ok: false, error: { code: 'err', message: '权限不足' } }))
    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="logs-switch-btn"]')?.click()
      await flush()
    })
    assert.equal(h.rootEl.querySelector('[data-testid="logs-switch-btn"]')?.getAttribute('aria-checked'), 'false')
    assert.ok(h.rootEl.querySelector('[data-testid="logs-error"]')?.textContent.includes('权限不足'))
    assert.equal(h.rootEl.querySelector('[data-testid="logs-feedback"]')?.textContent, '', '错误横幅与 feedback 同文时不得重复渲染与播报')

    // 2. 调试开关：宿主返回 data.ok=false 时回滚且错误不被后续状态刷新抹掉
    h.setHandler('/api/v1/logs.switch.set', async () => ({ ok: true, data: { ok: false, enabled: true } }))
    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="logs-switch-btn"]')?.click()
      await flush(10)
    })
    assert.equal(h.rootEl.querySelector('[data-testid="logs-switch-btn"]')?.getAttribute('aria-checked'), 'false')
    assert.ok(h.rootEl.querySelector('[data-testid="logs-error"]')?.textContent.includes('宿主未接受'), '宿主拒收原因应持续可见')
    assert.equal(h.rootEl.querySelector('[data-testid="logs-feedback"]')?.textContent, '', '宿主拒收错误不得在 feedback 中重复渲染')

    // 3. 调试开关：宿主实际状态与请求不一致时按宿主返回值对齐并提示（仅展示一处 warning 横幅）
    h.setLogsStatusValue({ enabled: false, level: 'info', logDir: '/cache/logs', fileCount: 2 })
    h.setHandler('/api/v1/logs.switch.set', async () => ({ ok: true, data: { ok: true, enabled: false } }))
    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="logs-switch-btn"]')?.click()
      await flush(10)
    })
    assert.equal(h.rootEl.querySelector('[data-testid="logs-switch-btn"]')?.getAttribute('aria-checked'), 'false')
    assert.equal(h.rootEl.querySelector('[data-testid="logs-error"]'), null, '状态对齐仅展示 warning feedback，不叠加 error 横幅')
    assert.ok(h.rootEl.querySelector('[data-testid="logs-feedback"]')?.textContent.includes('已按宿主实际状态对齐'))
    h.clearHandler('/api/v1/logs.switch.set')

    // 4. 导出日志包防连点 + aria-live 反馈 + 复制路径防连点
    const exportGate = deferred<{ ok: true; data: { exportPath: string; sizeBytes: number } }>()
    h.setHandler('/api/v1/logs.export', async () => exportGate.promise)
    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="logs-export-btn"]')?.click()
      h.rootEl.querySelector('[data-testid="logs-export-btn"]')?.click()
      await flush()
    })
    assert.equal(h.calls.filter((c) => c.endpoint === '/api/v1/logs.export').length, 1, '导出连续点击只应发一次请求')
    await React.act(async () => {
      exportGate.resolve({ ok: true, data: { exportPath: '/cache/logs/bundle.txt', sizeBytes: 1024 } })
      await flush()
    })
    const feedbackEl = h.rootEl.querySelector('[data-testid="logs-feedback"]')!
    assert.equal(feedbackEl.getAttribute('aria-live'), 'polite')
    assert.ok(feedbackEl.textContent.includes('bundle.txt'))

    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="logs-export-copy-btn"]')?.click()
      h.rootEl.querySelector('[data-testid="logs-export-copy-btn"]')?.click()
      await flush()
    })
    assert.deepEqual(copied, ['/cache/logs/bundle.txt'], '复制路径连续点击只应写入一次剪贴板')
    assert.ok(feedbackEl.textContent.includes('已复制'))

    // 5. 打开目录防连点与 opened=false 警告反馈
    h.setHandler('/api/v1/logs.openDir', async () => ({ ok: true, data: { opened: false, dirPath: '/cache/logs' } }))
    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="logs-open-dir-btn"]')?.click()
      h.rootEl.querySelector('[data-testid="logs-open-dir-btn"]')?.click()
      await flush()
    })
    assert.equal(h.calls.filter((c) => c.endpoint === '/api/v1/logs.openDir').length, 1, '打开目录连续点击只应发一次请求')
    assert.ok(feedbackEl.textContent.includes('无法自动拉起系统文件夹'))
    h.clearHandler('/api/v1/logs.openDir')

    // 6. 清空日志二次确认：聚焦取消、Escape 回焦、data.ok=false 保持打开并报错、成功才关闭
    const clearBtn = h.rootEl.querySelector('[data-testid="logs-clear-btn"]')!
    await React.act(async () => {
      clearBtn.click()
      await flush()
    })
    const confirmBox = h.rootEl.querySelector('[data-testid="logs-clear-confirm-box"]')!
    assert.equal(h.win.document.activeElement, h.rootEl.querySelector('[data-testid="logs-clear-cancel-btn"]'))
    await pressKey(confirmBox, 'Escape')
    assert.equal(h.rootEl.querySelector('[data-testid="logs-clear-confirm-box"]'), null)
    assert.equal(h.win.document.activeElement, clearBtn)

    await React.act(async () => {
      clearBtn.click()
      await flush()
    })
    h.setHandler('/api/v1/logs.clear', async () => ({ ok: true, data: { ok: false, removed: 0 } }))
    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="logs-clear-confirm-btn"]')?.click()
      await flush()
    })
    assert.ok(h.rootEl.querySelector('[data-testid="logs-clear-confirm-box"]'), 'data.ok=false 时不得误关确认条')
    assert.ok(h.rootEl.querySelector('[data-testid="logs-error"]')?.textContent.includes('宿主未完成清理'))

    h.clearHandler('/api/v1/logs.clear')
    await React.act(async () => {
      h.rootEl.querySelector('[data-testid="logs-clear-confirm-btn"]')?.click()
      await flush(10)
    })
    assert.equal(h.rootEl.querySelector('[data-testid="logs-clear-confirm-box"]'), null)
    assert.ok(feedbackEl.textContent.includes('已清理 2 个历史日志文件'))
  })
})
