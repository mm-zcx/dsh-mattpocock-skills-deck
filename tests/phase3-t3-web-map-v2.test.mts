/**
 * tests/phase3-t3-web-map-v2.test.mts
 *
 * 阶段三波次二票 #03《原生探索地图 V2 像素卡片墙、规格容器视图与零抖动布局（src/web/features/map-v2）》端到端验收测试：
 *   1. 静态架构门禁：src/web/features/map-v2/ 内零 getBoundingClientRect/offsetHeight/clientWidth 量改循环、
 *      零 `import *.css`、零 `src/client/` / `src/server/` / `node:*` 引用，且正确导出 default 与命名 MapV2Feature；
 *   2. 真实 createSidecarAssembly + createSidecarServices + 临时 Markdown 工作区 + React 19 渲染：
 *      - 无容器空态、探索地图（map / --ms-map-purple）与规格容器（spec / --ms-spec-blue）识别、切换与 `data-container-kind` 区分；
 *      - 两阶段取数流水线（先 `mode: 'projection'`，后 `mode: 'live'`）；
 *      - 65 张混合子票大地图：档案头计数与 DOM 实际渲染卡片张数（65）100% 严格一致，开放可接票排在阻塞票之前、已完成票衔接在后；
 *      - 点击卡片打开详情抽屉加载正文、触发推荐提示词经 `deliverPrompt` 送达、点击刷新按钮实时取回新增第 66 张子票；
 *      - 并发切仓时旧工作区晚到 `tickets.mapDetail` 响应被 `switchEpoch` + `isStaleOrAbortedResult` 丢弃，零串台。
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
const MAP_V2_DIR = path.join(REPO_ROOT, 'src', 'web', 'features', 'map-v2')

// 注册测试内 .tsx 即时转译钩子，使 Node 24 可直接加载 React 19 TSX 组件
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
          // 忽略非 file: 上下文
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
// 轻量零依赖 DOM 夹具（对齐 #05/#06，支持 React 19 createRoot + act + <select> + <textarea>）
// ---------------------------------------------------------------------------

function camelToKebab(name: string): string {
  if (name.startsWith('--')) return name
  return name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
}

class MiniStyle {
  private readonly props = new Map<string, string>()
  private readonly onChange?: () => void

  constructor(onChange?: () => void) {
    this.onChange = onChange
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
    return Array.from(this.props.entries()).map(([k, v]) => `${k}: ${v};`).join(' ')
  }

  set cssText(val: string) {
    this.props.clear()
    for (const part of String(val || '').split(';')) {
      const idx = part.indexOf(':')
      if (idx <= 0) continue
      const k = camelToKebab(part.slice(0, idx).trim())
      const v = part.slice(idx + 1).trim()
      if (k && v) this.props.set(k, v)
    }
    this.onChange?.()
  }

  setProperty(name: string, value: string | null): void {
    const k = camelToKebab(String(name).trim())
    const v = value == null ? '' : String(value).trim()
    if (!v) this.props.delete(k)
    else this.props.set(k, v)
    this.onChange?.()
  }

  getPropertyValue(name: string): string {
    return this.props.get(camelToKebab(String(name).trim())) ?? ''
  }

  removeProperty(name: string): string {
    const k = camelToKebab(String(name).trim())
    const prev = this.props.get(k) ?? ''
    this.props.delete(k)
    this.onChange?.()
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

class MiniKeyboardEvent extends MiniEvent {
  readonly key: string
  readonly code: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
  readonly repeat: boolean
  readonly isComposing = false
  readonly keyCode: number

  constructor(type: string, init: Record<string, unknown> = {}) {
    super(type, { bubbles: init.bubbles !== false, cancelable: init.cancelable !== false })
    this.key = String(init.key ?? '')
    this.code = String(init.code ?? '')
    this.ctrlKey = Boolean(init.ctrlKey)
    this.metaKey = Boolean(init.metaKey)
    this.altKey = Boolean(init.altKey)
    this.shiftKey = Boolean(init.shiftKey)
    this.repeat = Boolean(init.repeat)
    this.keyCode = this.key ? this.key.charCodeAt(0) : 0
  }

  getModifierState(): boolean { return false }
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
    while (cur) {
      if (cur.nodeType === 9) return true
      cur = cur.parentNode
    }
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
    if (idx >= 0) {
      this.childNodes.splice(idx, 1)
      child.parentNode = null
    }
    return child
  }

  replaceChild<T extends MiniNode>(newChild: MiniNode, oldChild: T): T {
    const idx = this.childNodes.indexOf(oldChild)
    if (idx < 0) return oldChild
    this.insertBefore(newChild, oldChild)
    this.removeChild(oldChild)
    return oldChild
  }

  get textContent(): string {
    if (this.nodeType === 3 || this.nodeType === 8) return (this as unknown as { data: string }).data
    return this.childNodes.map((c) => c.textContent).join('')
  }
  set textContent(val: string) {
    for (const c of [...this.childNodes]) this.removeChild(c)
    if (val && this.ownerDocument) this.appendChild(this.ownerDocument.createTextNode(String(val)))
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

class MiniDocumentFragment extends MiniNode {
  constructor(doc: MiniDocument) { super(11, '#document-fragment', doc) }
}

function splitSelectorParts(selector: string): string[] {
  return selector.trim().split(/\s+/).filter(Boolean)
}

function matchesSimpleSelector(el: MiniElement, part: string): boolean {
  let rest = part
  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/)
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false
    rest = rest.slice(tagMatch[0].length)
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
  const parts = splitSelectorParts(selector)
  if (parts.length === 0) return false
  if (!matchesSimpleSelector(el, parts[parts.length - 1])) return false
  let cur: MiniElement | null = el.parentElement
  for (let i = parts.length - 2; i >= 0; i--) {
    while (cur && !matchesSimpleSelector(cur, parts[i])) cur = cur.parentElement
    if (!cur) return false
    cur = cur.parentElement
  }
  return true
}

class MiniElement extends MiniNode {
  readonly tagName: string
  readonly attributes = new Map<string, string>()
  readonly style: MiniStyle
  private syncingStyle = false

  constructor(tagName: string, doc: MiniDocument) {
    super(1, tagName.toUpperCase(), doc)
    this.tagName = tagName.toUpperCase()
    this.style = new MiniStyle(() => {
      if (this.syncingStyle) return
      const css = this.style.cssText
      if (css) this.attributes.set('style', css)
      else this.attributes.delete('style')
    })
  }

  get id(): string { return this.attributes.get('id') ?? '' }
  set id(v: string) { this.setAttribute('id', v) }
  get className(): string { return this.attributes.get('class') ?? '' }
  set className(v: string) { this.setAttribute('class', v) }
  get disabled(): boolean { return this.hasAttribute('disabled') }
  set disabled(v: boolean) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled') }

  get classList() {
    const read = () => this.className.split(/\s+/).filter(Boolean)
    return {
      contains: (c: string) => read().includes(c),
      add: (...cs: string[]) => {
        const set = new Set(read())
        for (const c of cs) if (c) set.add(c)
        this.className = Array.from(set).join(' ')
      },
      remove: (...cs: string[]) => {
        const rm = new Set(cs)
        this.className = read().filter((c) => !rm.has(c)).join(' ')
      },
    }
  }

  setAttribute(name: string, value: string): void {
    const key = String(name).toLowerCase()
    const str = String(value)
    this.attributes.set(key, str)
    if (key === 'style') {
      this.syncingStyle = true
      this.style.cssText = str
      this.syncingStyle = false
    }
    this.ownerDocument?._notifyAttributeMutation(this, key)
  }

  getAttribute(name: string): string | null { return this.attributes.get(String(name).toLowerCase()) ?? null }
  hasAttribute(name: string): boolean { return this.attributes.has(String(name).toLowerCase()) }
  removeAttribute(name: string): void {
    const key = String(name).toLowerCase()
    this.attributes.delete(key)
    if (key === 'style') {
      this.syncingStyle = true
      this.style.cssText = ''
      this.syncingStyle = false
    }
    this.ownerDocument?._notifyAttributeMutation(this, key)
  }

  set innerHTML(html: string) {
    for (const c of [...this.childNodes]) this.removeChild(c)
    if (html && this.ownerDocument) this.appendChild(this.ownerDocument.createTextNode(String(html)))
  }
  get innerHTML(): string { return this.textContent }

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

  click(): void {
    if (this.disabled) return
    this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }))
  }

  focus(): void {}
  blur(): void {}
}

class MiniInputElement extends MiniElement {
  private _value = ''
  private _checked = false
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
  readOnly = false
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
}

class MiniSelectElement extends MiniElement {
  private _value = ''
  get options(): MiniElement[] { return this.querySelectorAll('option') }
  get value(): string {
    const selected = this.options.find((o) => o.hasAttribute('selected'))
    if (selected) return selected.getAttribute('value') ?? selected.textContent
    if (this._value) return this._value
    const first = this.options[0]
    return first ? (first.getAttribute('value') ?? first.textContent) : ''
  }
  set value(v: string) {
    this._value = v == null ? '' : String(v)
    for (const opt of this.options) {
      const ov = opt.getAttribute('value') ?? opt.textContent
      if (ov === this._value) opt.setAttribute('selected', 'selected')
      else opt.removeAttribute('selected')
    }
  }
}

class MiniOptionElement extends MiniElement {
  private _value?: string
  get value(): string { return this._value ?? this.getAttribute('value') ?? this.textContent }
  set value(v: string) { this._value = String(v); this.setAttribute('value', String(v)) }
  get selected(): boolean { return this.hasAttribute('selected') }
  set selected(v: boolean) { if (v) this.setAttribute('selected', 'selected'); else this.removeAttribute('selected') }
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
  private readonly observers = new Set<MiniMutationObserver>()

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

  _registerObserver(obs: MiniMutationObserver): void { this.observers.add(obs) }
  _unregisterObserver(obs: MiniMutationObserver): void { this.observers.delete(obs) }
  _notifyAttributeMutation(target: MiniElement, attrName: string): void {
    for (const obs of this.observers) obs._enqueueIfMatches(target, attrName)
  }
}

class MiniMutationObserver {
  private readonly cb: (records: Array<{ type: string; attributeName: string; target: unknown }>) => void
  private target: MiniNode | null = null
  private attrFilter: Set<string> | null = null
  private queued = false
  private records: Array<{ type: string; attributeName: string; target: unknown }> = []

  constructor(cb: (records: Array<{ type: string; attributeName: string; target: unknown }>) => void) { this.cb = cb }

  observe(target: MiniNode, opts: { attributes?: boolean; attributeFilter?: string[] } = {}): void {
    this.target = target
    this.attrFilter = Array.isArray(opts.attributeFilter) ? new Set(opts.attributeFilter) : null
    target.ownerDocument?._registerObserver(this)
  }
  disconnect(): void {
    this.target?.ownerDocument?._unregisterObserver(this)
    this.target = null
    this.records = []
  }
  _enqueueIfMatches(el: MiniElement, attrName: string): void {
    if (el !== this.target) return
    if (this.attrFilter && !this.attrFilter.has(attrName)) return
    this.records.push({ type: 'attributes', attributeName: attrName, target: el })
    if (!this.queued) {
      this.queued = true
      queueMicrotask(() => {
        this.queued = false
        if (this.records.length === 0) return
        const batch = this.records
        this.records = []
        this.cb(batch)
      })
    }
  }
}

class MiniResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

class MiniHTMLIFrameElement extends MiniElement {}

class MiniWindow {
  innerWidth: number
  innerHeight: number
  readonly document: MiniDocument
  readonly _listeners = new Map<string, Array<{ fn: (e: MiniEvent) => void; capture: boolean }>>()
  readonly location = { href: 'http://127.0.0.1:0/', assign: () => {} }
  readonly navigator = { userAgent: 'node-test-dom', platform: process.platform === 'win32' ? 'Win32' : 'Linux' }
  Node = MiniNode
  Element = MiniElement
  HTMLElement = MiniElement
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
  sidecar: unknown = undefined

  constructor(width = 420, height = 800) {
    this.innerWidth = width
    this.innerHeight = height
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

  open = () => null
  matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  getComputedStyle = (el: MiniElement) => ({
    getPropertyValue: (prop: string) => el.style.getPropertyValue(prop) || '',
    get color() { return el.style.getPropertyValue('color') || '' },
  })
}

function installGlobalDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const keys = [
    'window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'HTMLIFrameElement',
    'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLOptionElement',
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
    getItem() { throw new Error('localStorage is disabled') },
    setItem() { throw new Error('localStorage is disabled') },
    removeItem() { throw new Error('localStorage is disabled') },
    clear() { throw new Error('localStorage is disabled') },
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

async function setReactControlValue(
  el: MiniElement,
  nextVal: string,
  ReactAct: (cb: () => Promise<void> | void) => Promise<void>,
): Promise<void> {
  await ReactAct(async () => {
    const proto = el instanceof MiniTextAreaElement
      ? MiniTextAreaElement.prototype
      : el instanceof MiniSelectElement
        ? MiniSelectElement.prototype
        : MiniInputElement.prototype
    const desc = Object.getOwnPropertyDescriptor(proto, 'value')
    if (desc?.set) {
      desc.set.call(el, nextVal)
    } else if (el instanceof MiniInputElement || el instanceof MiniTextAreaElement || el instanceof MiniSelectElement) {
      el.value = nextVal
    }
    el.dispatchEvent(new MiniEvent('input', { bubbles: true }))
    el.dispatchEvent(new MiniEvent('change', { bubbles: true }))
  })
}

async function waitFor<T>(
  check: () => T | null | false | undefined,
  ReactAct: (cb: () => Promise<void> | void) => Promise<void>,
  label: string | (() => string),
  maxWaitMs = 5000,
): Promise<T> {
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline) {
    let val: T | null | false | undefined
    await ReactAct(async () => {
      await flushMicrotasks(4)
      val = check()
    })
    if (val) return val
    await new Promise((r) => setTimeout(r, 15))
  }
  const msg = typeof label === 'function' ? label() : label
  throw new Error(`等待超时：${msg}`)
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
// 装载 React 19、前端核心、MapV2Feature 及真实服务端装配模块
// ---------------------------------------------------------------------------

const restoreBootstrapDom = installGlobalDom(new MiniWindow(420, 800))
const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
restoreBootstrapDom()

const webMod = await import('../src/web/index.js')
const mapV2Mod = await import('../src/web/features/map-v2/index.js')
const mapV2CtrlMod = await import('../src/web/features/map-v2/map-v2-controller.js')
const { createSidecarAssembly } = await import('../src/server/assembly.js')
const { createSidecarServices } = await import('../src/server/services/index.js')
const { registerWebRoutes } = await import('../src/server/http/web-routes.js')

describe('阶段三 #03：原生探索地图 V2 像素卡片墙、规格容器视图与零抖动布局', () => {
  it('静态门禁：src/web/features/map-v2/ 零 JS 测量循环、零 import *.css、零跨层非法引入', () => {
    const files = listAllSourceFiles(MAP_V2_DIR)
    assert.ok(files.length >= 10, `map-v2 目录下源码文件应完整，实得 ${files.length}`)

    for (const abs of files) {
      const rel = path.relative(REPO_ROOT, abs).replace(/\\/g, '/')
      const src = fsSync.readFileSync(abs, 'utf8')
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

      assert.equal(/\bgetBoundingClientRect\b/.test(codeOnly), false, `${rel} 不得调用 getBoundingClientRect`)
      assert.equal(/\boffsetHeight\b/.test(codeOnly), false, `${rel} 不得读取 offsetHeight`)
      assert.equal(/\boffsetWidth\b/.test(codeOnly), false, `${rel} 不得读取 offsetWidth`)
      assert.equal(/\bclientWidth\b/.test(codeOnly), false, `${rel} 不得读取 clientWidth`)
      assert.equal(/\bclientHeight\b/.test(codeOnly), false, `${rel} 不得读取 clientHeight`)
      assert.equal(/\.style\.height\s*=/.test(codeOnly), false, `${rel} 不得写入 style.height`)
      assert.equal(/import\s+[^;]*\.css['"]/.test(codeOnly), false, `${rel} 不得导入 *.css`)
      assert.equal(/src\/client\//.test(codeOnly), false, `${rel} 不得引用 src/client/`)
      assert.equal(/src\/server\//.test(codeOnly), false, `${rel} 不得引用 src/server/`)
      assert.equal(/from\s+['"]node:/.test(codeOnly), false, `${rel} 不得引入 node:*`)
    }

    assert.equal(typeof mapV2Mod.MapV2Feature, 'function', '应具名导出 MapV2Feature')
    assert.equal(mapV2Mod.default, mapV2Mod.MapV2Feature, '应默认导出 MapV2Feature')
  })

  it('端到端覆盖：空态、map/spec 容器识别与切换、65 张混合子票一致性与排序、详情抽屉、deliverPrompt、刷新与切仓防串台', { timeout: 120_000 }, async (t) => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p3-t3-mapv2-'))
    const pluginRoot = path.join(tmpRoot, 'plugin-root')
    const dataDir = path.join(tmpRoot, 'plugin-data')
    const homeDir = path.join(tmpRoot, 'home')
    const wsAlpha = path.join(tmpRoot, 'ws-alpha')
    const wsBeta = path.join(tmpRoot, 'ws-beta')
    const wsEmpty = path.join(tmpRoot, 'ws-empty')

    await fsp.mkdir(path.join(pluginRoot, 'skills', 'wayfinder'), { recursive: true })
    await fsp.writeFile(path.join(pluginRoot, 'plugin.json'), JSON.stringify({ name: 'mattpocock-skills-deck', version: '2.0.0-p3-t3' }), 'utf8')
    await fsp.writeFile(path.join(pluginRoot, 'skills', 'wayfinder', 'SKILL.md'), '# wayfinder\n', 'utf8')
    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })

    for (const dir of [wsAlpha, wsBeta, wsEmpty]) {
      await fsp.mkdir(path.join(dir, '.scratch'), { recursive: true })
      await fsp.writeFile(path.join(dir, '.scratch', 'README.md'), `# ${path.basename(dir)}\n`, 'utf8')
      await fsp.mkdir(path.join(dir, 'docs', 'agents'), { recursive: true })
      await fsp.writeFile(
        path.join(dir, 'docs', 'agents', 'workspace.yaml'),
        `version: 2\nbackendId: markdown\npickedAt: ${Date.now()}\nsource: user\n`,
        'utf8',
      )
    }

    const assembly = await createSidecarAssembly({
      pluginRoot: REPO_ROOT,
      dataDir,
      homeDir,
      pluginVersion: '2.0.0-p3-t3',
    })
    const services = createSidecarServices(assembly)

    const win = new MiniWindow(420, 800)
    const restoreDom = installGlobalDom(win)
    let root: ReturnType<typeof ReactDOMClient.createRoot> | null = null

    let syncRef: ReturnType<typeof webMod.createSyncController> | null = null
    let apiRef: ReturnType<typeof webMod.createWebApiClient> | null = null
    let hostRef: ReturnType<typeof webMod.createSidecarHostBridge> | null = null
    let delayAlphaLiveGate: { promise: Promise<void>; release: () => void } | null = null
    const pendingFetches = new Set<Promise<unknown>>()

    t.after(async () => {
      delayAlphaLiveGate?.release()
      delayAlphaLiveGate = null
      syncRef?.stop()
      apiRef?.dispose()
      hostRef?.dispose()
      await Promise.allSettled(Array.from(pendingFetches))
      if (root) {
        await React.act(async () => {
          root?.unmount()
          await flushMicrotasks(8)
        })
      }
      await assembly.dispose()
      await flushMicrotasks(8)
      restoreDom()
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    })

    for (const dir of [wsAlpha, wsBeta, wsEmpty]) {
      const sel = await services.workspace.selectBackend({ cwd: dir, backendId: 'markdown' })
      assert.equal(sel.ok, true)
    }

    // 1. 在 wsAlpha 预置：
    //    (a) 规格容器 auth-spec（含 2 张实施子票：1 张开放 + 1 张已关闭）
    const specCreated = await services.tickets.create({
      cwd: wsAlpha,
      kind: 'spec',
      feature: 'auth-spec',
      title: 'Auth Spec Container',
      body: '# Auth Spec\n\nImplement auth flow.',
    })
    assert.equal(specCreated.ok, true, `specCreated 失败: ${JSON.stringify(specCreated)}`)
    const specChild1 = await assembly.deckTools.exec(
      'deck_issue_create',
      {
        kind: 'spec-ticket',
        feature: 'auth-spec',
        parentKey: specCreated.data.key,
        title: 'Spec task 1: token signer',
        body: 'Sign tokens cleanly',
      },
      { cwd: wsAlpha },
    )
    assert.equal(specChild1.status, 'ok', `specChild1 失败: ${JSON.stringify(specChild1)}`)
    const specChild2 = await assembly.deckTools.exec(
      'deck_issue_create',
      {
        kind: 'spec-ticket',
        feature: 'auth-spec',
        parentKey: specCreated.data.key,
        title: 'Spec task 2: legacy cleanup',
        body: 'Done already',
      },
      { cwd: wsAlpha },
    )
    assert.equal(specChild2.status, 'ok', `specChild2 失败: ${JSON.stringify(specChild2)}`)
    const specChild2Key = String(((specChild2 as { data?: { ticket?: { key?: unknown }; key?: unknown } }).data?.ticket?.key ?? (specChild2 as { data?: { key?: unknown } }).data?.key) || '')
    await services.tickets.patch({
      cwd: wsAlpha,
      key: specChild2Key,
      feature: 'auth-spec',
      patch: { close: true },
    })

    //    (b) 探索地图 big-map（含 65 张混合子票：35 张开放可接 + 15 张被阻塞 + 15 张已关闭）
    const bigMapCreated = await services.tickets.create({
      cwd: wsAlpha,
      kind: 'map',
      effort: 'big-map',
      title: 'Big 65 Exploration Map',
      body: '## Destination\nDeliver all 65 mixed sub-tickets cleanly.\n',
    })
    assert.equal(bigMapCreated.ok, true)
    const bigMapKey = bigMapCreated.data.key

    const childKeys: string[] = []
    for (let i = 1; i <= 65; i++) {
      const isBlocked = i >= 36 && i <= 50
      const label = i === 1 ? 'wayfinder:research' : 'wayfinder:task'
      const created = await services.tickets.create({
        cwd: wsAlpha,
        kind: 'map-ticket',
        effort: 'big-map',
        parentKey: bigMapKey,
        title: `Map sub-ticket #${String(i).padStart(2, '0')}`,
        body: `Detailed body for sub-ticket #${i}.`,
        label,
        ...(isBlocked ? { blockedBy: [childKeys[0]] } : {}),
      })
      assert.equal(created.ok, true, `创建第 ${i} 张子票失败: ${JSON.stringify(created)}`)
      childKeys.push(created.data.key)
    }
    for (let i = 50; i < 65; i++) {
      const closedRes = await services.tickets.patch({
        cwd: wsAlpha,
        key: childKeys[i],
        effort: 'big-map',
        patch: { close: true },
      })
      assert.equal(closedRes.ok, true)
    }

    // 2. 在 wsBeta 预置一个探索地图（含 2 张子票）
    const betaMap = await services.tickets.create({
      cwd: wsBeta,
      kind: 'map',
      effort: 'beta-map',
      title: 'Beta Workspace Map',
      body: '## Destination\nBeta workspace destination.\n',
    })
    assert.equal(betaMap.ok, true)
    for (const n of ['One', 'Two']) {
      const r = await services.tickets.create({
        cwd: wsBeta,
        kind: 'map-ticket',
        effort: 'beta-map',
        parentKey: betaMap.data.key,
        title: `Beta task ${n}`,
        label: 'wayfinder:task',
      })
      assert.equal(r.ok, true)
    }

    // 生成容器投影供 mode: 'projection' 即时返回
    assert.equal((await assembly.snapshotOps.handleSnapshot({ cwd: wsAlpha }) as { ok?: boolean }).ok, true)
    assert.equal((await assembly.snapshotOps.handleSnapshot({ cwd: wsBeta }) as { ok?: boolean }).ok, true)
    assert.equal((await assembly.snapshotOps.handleSnapshot({ cwd: wsEmpty }) as { ok?: boolean }).ok, true)

    // 3. 用 registerWebRoutes 组装真实进程内 HTTP 路由表与可延迟拦截的 fetchImpl
    const routeHandlers = new Map<string, (data: Record<string, unknown>, req?: { headers?: Record<string, string> }) => Promise<unknown>>()
    registerWebRoutes(
      {
        api(routePath, handler) {
          routeHandlers.set(routePath, handler as (data: Record<string, unknown>, req?: { headers?: Record<string, string> }) => Promise<unknown>)
        },
      },
      services,
    )

    const mapDetailCalls: Array<{ cwd: string; key: string; mode?: string }> = []

    const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
      const run = async (): Promise<Response> => {
        const pathname = new URL(input, 'http://127.0.0.1').pathname
        const handler = routeHandlers.get(pathname)
        if (!handler) {
          return new Response(JSON.stringify({ ok: false, error: { code: 'internal', message: `unknown route ${pathname}` } }), { status: 404 })
        }
        const payload = typeof init?.body === 'string' && init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {}
        const headerRec: Record<string, string> = {}
        new Headers(init?.headers || {}).forEach((v, k) => { headerRec[k] = v })

        if (pathname === '/api/v1/tickets.mapDetail') {
          mapDetailCalls.push({
            cwd: String(payload.cwd || ''),
            key: String(payload.key || ''),
            mode: payload.mode ? String(payload.mode) : undefined,
          })
          if (delayAlphaLiveGate && String(payload.cwd || '') === wsAlpha && payload.mode === 'live') {
            await delayAlphaLiveGate.promise
          }
        }

        const result = await handler(payload, { headers: headerRec }) as { ok: boolean }
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 400,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      const p = run()
      pendingFetches.add(p)
      try {
        return await p
      } finally {
        pendingFetches.delete(p)
      }
    }

    const store = webMod.createClientStore({ initialTab: 'map-v2' })
    const api = webMod.createWebApiClient({ fetchImpl })
    apiRef = api
    const host = webMod.createSidecarHostBridge({
      sidecarApi: {
        getWorkspaceUris: async () => [wsEmpty, wsAlpha, wsBeta],
      },
    })
    hostRef = host
    const sync = webMod.createSyncController({
      api,
      store,
      host,
      pollIntervalMs: 600_000,
      attentionIntervalMs: 600_000,
      windowObj: win,
      documentObj: win.document,
      ResizeObserverCtor: MiniResizeObserver as unknown as typeof ResizeObserver,
    })
    syncRef = sync

    const deliveredPrompts: Array<{ text: string; mode?: string; label?: string; cwd?: string }> = []
    const toasts: string[] = []

    function Harness() {
      const view = webMod.useClientStore(store, (s) => s.view)
      const translator = React.useMemo(() => webMod.createTranslator(view.prefs.locale), [view.prefs.locale])
      return React.createElement(mapV2Mod.MapV2Feature, {
        store,
        api,
        host,
        sync,
        locale: translator.locale,
        tr: translator.tr,
        renderPrompt: translator.renderPrompt,
        activeCwd: view.activeCwd,
        flashToast: (msg: string) => toasts.push(msg),
        deliverPrompt: async (text: string, opts) => {
          deliveredPrompts.push({ text, mode: opts?.mode, label: opts?.label, cwd: opts?.cwd })
          return { ok: true, via: 'message' }
        },
        navigateTab: (tab) => store.setActiveTab(tab),
      })
    }

    const rootEl = win.document.createElement('div')
    rootEl.id = 'root'
    win.document.body.appendChild(rootEl)
    root = ReactDOMClient.createRoot(rootEl as unknown as HTMLElement)

    await React.act(async () => {
      root!.render(React.createElement(Harness))
      await sync.start()
      await flushMicrotasks(10)
    })

    // -----------------------------------------------------------------------
    // A. 验证 wsEmpty 无容器空态
    // -----------------------------------------------------------------------
    await waitFor(
      () => rootEl.querySelector('[data-testid="map-v2-empty-containers"]'),
      React.act,
      'wsEmpty 应渲染无容器空态',
    )

    // -----------------------------------------------------------------------
    // B. 切到 wsAlpha：验证探索地图（map）与规格（spec）容器识别、切换及 data-container-kind 区分
    // -----------------------------------------------------------------------
    await React.act(async () => {
      await sync.switchWorkspace(wsAlpha)
      await flushMicrotasks(10)
    })

    const selector = await waitFor(
      () => {
        const el = rootEl.querySelector('[data-testid="map-v2-selector"]') as MiniSelectElement | null
        return el && el.options.length === 2 ? el : null
      },
      React.act,
      'wsAlpha 顶部容器选择器应列出 2 个容器（map + spec）',
    )

    const specOpt = selector.options.find((o) => o.getAttribute('data-container-kind') === 'spec')
    const mapOpt = selector.options.find((o) => o.getAttribute('data-container-kind') === 'map')
    assert.ok(specOpt && mapOpt, '容器选择器应同时包含 spec 与 map 选项')

    // 切换至 spec 容器
    await setReactControlValue(selector, specOpt.getAttribute('value')!, React.act)
    const specHeader = await waitFor(
      () => {
        const hd = rootEl.querySelector('[data-testid="map-v2-profile-header"]')
        return hd && hd.getAttribute('data-container-kind') === 'spec'
          && rootEl.querySelectorAll('article.ms-map-card').length === 2
          ? hd
          : null
      },
      React.act,
      '切换至规格容器后应展示 data-container-kind=spec 与 2 张实施票',
    )
    assert.equal(specHeader.getAttribute('data-container-kind'), 'spec')
    assert.equal(specHeader.className.includes('is-spec'), true, '规格容器头部应由双模语义类 is-spec 与 [data-container-kind="spec"] 驱动')
    assert.equal(rootEl.querySelector('[data-testid="map-v2-count-total"]')?.textContent.includes('2'), true)

    // 切换至 65 张子票的探索地图
    const callsBeforeBigMap = mapDetailCalls.length
    await setReactControlValue(selector, mapOpt.getAttribute('value')!, React.act)

    // -----------------------------------------------------------------------
    // C. 65 张混合子票大地图：验证两阶段请求、计数 100% 一致性与排序不变量
    // -----------------------------------------------------------------------
    const mapHeader = await waitFor(
      () => {
        const hd = rootEl.querySelector('[data-testid="map-v2-profile-header"]')
        const cards = rootEl.querySelectorAll('article.ms-map-card')
        const syncing = rootEl.querySelector('[data-testid="map-v2-live-syncing"]')
        return hd && hd.getAttribute('data-container-kind') === 'map' && cards.length === 65 && !syncing
          ? hd
          : null
      },
      React.act,
      '65 张子票大地图应完成两阶段加载并渲染全部 65 张卡片',
    )
    assert.equal(mapHeader.getAttribute('data-container-kind'), 'map')
    assert.equal(mapHeader.className.includes('is-map'), true, '探索地图头部应由双模语义类 is-map 与 [data-container-kind="map"] 驱动')

    const bigMapCalls = mapDetailCalls.slice(callsBeforeBigMap)
    assert.equal(bigMapCalls[0]?.mode, 'projection', '切换容器首跳应先发 mode=projection')
    assert.equal(bigMapCalls.some((c) => c.mode === 'live'), true, '随后应补发 mode=live')

    const renderedCards = rootEl.querySelectorAll('article.ms-map-card')
    assert.equal(renderedCards.length, 65, 'DOM 实际渲染卡片张数必须严格等于 65')
    assert.equal(rootEl.querySelector('[data-testid="map-v2-count-total"]')?.textContent.includes('65'), true)
    assert.equal(rootEl.querySelector('[data-testid="map-v2-count-ready"]')?.textContent.includes('35'), true)
    assert.equal(rootEl.querySelector('[data-testid="map-v2-count-blocked"]')?.textContent.includes('15'), true)
    assert.equal(rootEl.querySelector('[data-testid="map-v2-count-closed"]')?.textContent.includes('15'), true)

    // 校验排序不变量：ready 全部排在 blocked 之前，blocked 全部排在 closed 之前
    const statuses = renderedCards.map((el) => el.getAttribute('data-ticket-status'))
    const lastReadyIdx = statuses.lastIndexOf('ready')
    const firstBlockedIdx = statuses.indexOf('blocked')
    const lastBlockedIdx = statuses.lastIndexOf('blocked')
    const firstClosedIdx = statuses.indexOf('closed')
    assert.ok(lastReadyIdx >= 0 && firstBlockedIdx > lastReadyIdx, '所有开放可接票必须排在阻塞票之前')
    assert.ok(lastBlockedIdx >= firstBlockedIdx && firstClosedIdx > lastBlockedIdx, '所有已完成票必须衔接在阻塞票之后')

    // 校验阻塞票主按钮置灰、展示阻塞封条，点击封条点亮挡路卡
    const blockedKey = childKeys[35]
    const blockedMainBtn = rootEl.querySelector(`[data-testid="map-v2-card-main-${blockedKey}"]`)
    assert.equal(blockedMainBtn?.getAttribute('aria-disabled'), 'true', '阻塞票主动作按钮应置灰不可点')
    const blockedSealBtn = rootEl.querySelector(`[data-testid="map-v2-card-blocked-${blockedKey}"]`)
    assert.ok(blockedSealBtn, '阻塞票应渲染阻塞封条')
    await React.act(async () => {
      blockedSealBtn.click()
      await flushMicrotasks(2)
    })
    assert.equal(
      rootEl.querySelector(`[data-testid="map-v2-card-${childKeys[0]}"]`)?.getAttribute('data-lit'),
      '1',
      '点击阻塞封条应点亮对应挡路卡',
    )

    // -----------------------------------------------------------------------
    // D. 点击卡片打开详情抽屉、deliverPrompt 送达（卡片+抽屉）、点击刷新取回新增第 66 张子票
    // -----------------------------------------------------------------------
    const secondKey = childKeys[1]
    const cardMainBtn = rootEl.querySelector(`[data-testid="map-v2-card-main-${secondKey}"]`)
    assert.ok(cardMainBtn)
    await React.act(async () => {
      cardMainBtn.click()
      await flushMicrotasks(4)
    })
    assert.equal(deliveredPrompts.length, 1, '卡片主动作按钮应直接调用 deliverPrompt')
    const secondNum = String(Number(secondKey))
    assert.ok(
      deliveredPrompts[0].label?.includes(`#${secondNum}`) || deliveredPrompts[0].label?.includes(`#${secondKey}`),
      `label 应包含票号，实得: ${deliveredPrompts[0].label}`,
    )

    const firstKey = childKeys[0]
    const openBtn = rootEl.querySelector(`[data-testid="map-v2-card-open-${firstKey}"]`)
    assert.ok(openBtn)
    await React.act(async () => {
      openBtn.click()
      await flushMicrotasks(6)
    })

    await waitFor(
      () => {
        const body = rootEl.querySelector('[data-testid="map-v2-detail-body"]')
        return body && body.textContent.includes('Detailed body for sub-ticket #1.') ? body : null
      },
      React.act,
      '点击卡片应按需调用 tickets.detail 并展示完整正文',
    )

    const drawerActionBtn = rootEl.querySelector('[data-testid="map-v2-detail-action-auto"]')
    assert.ok(drawerActionBtn)
    await React.act(async () => {
      drawerActionBtn.click()
      await flushMicrotasks(4)
    })
    assert.equal(deliveredPrompts.length, 2, '详情抽屉动作应调用 deliverPrompt')
    const firstNum = String(Number(firstKey))
    assert.ok(
      deliveredPrompts[1].label?.includes(`#${firstNum}`)
      || deliveredPrompts[1].label?.includes(`#${firstKey}`)
      || deliveredPrompts[1].text.includes(firstKey),
      `详情动作送达应携带票号，实得: ${JSON.stringify(deliveredPrompts[1])}`,
    )

    const closeDrawerBtn = rootEl.querySelector('[data-testid="map-v2-detail-close-btn"]')
    assert.ok(closeDrawerBtn)
    await React.act(async () => {
      closeDrawerBtn.click()
      await flushMicrotasks(2)
    })
    assert.equal(Boolean(rootEl.querySelector('[data-testid="map-v2-detail-drawer"]')), false, '关闭抽屉后应退回卡片墙')

    // 新增第 66 张子票并点击手动刷新
    const added66 = await services.tickets.create({
      cwd: wsAlpha,
      kind: 'map-ticket',
      effort: 'big-map',
      parentKey: bigMapKey,
      title: 'Map sub-ticket #66 live added',
      body: 'Added before manual refresh',
      label: 'wayfinder:task',
    })
    assert.equal(added66.ok, true)

    const refreshBtn = rootEl.querySelector('[data-testid="map-v2-refresh-btn"]')
    assert.ok(refreshBtn)
    await React.act(async () => {
      refreshBtn.click()
      await flushMicrotasks(8)
    })

    await waitFor(
      () => (rootEl.querySelectorAll('article.ms-map-card').length === 66 ? rootEl : null),
      React.act,
      '点击刷新按钮后应拉取到最新第 66 张子票并同步更新卡片墙',
    )
    assert.equal(rootEl.querySelector('[data-testid="map-v2-count-total"]')?.textContent.includes('66'), true)

    // -----------------------------------------------------------------------
    // E. 并发切换工作区：挂起 wsAlpha 刷新请求 → 切到 wsBeta → 放行 wsAlpha 晚到响应 → 零串台
    // -----------------------------------------------------------------------
    let releaseAlpha!: () => void
    const gatePromise = new Promise<void>((resolve) => { releaseAlpha = resolve })
    delayAlphaLiveGate = { promise: gatePromise, release: releaseAlpha }

    // 触发一次 wsAlpha 的手动刷新，使 wsAlpha 的 live 请求挂在 gatePromise 上
    await React.act(async () => {
      refreshBtn.click()
      await flushMicrotasks(4)
    })

    // 立即并发切换至 wsBeta（推进 switchEpoch）
    await React.act(async () => {
      await sync.switchWorkspace(wsBeta)
      await flushMicrotasks(8)
    })

    await waitFor(
      () => {
        const title = rootEl.querySelector('[data-testid="map-v2-profile-title"]')
        const cards = rootEl.querySelectorAll('article.ms-map-card')
        return title && title.textContent.includes('Beta Workspace Map') && cards.length === 2 ? title : null
      },
      React.act,
      '切至 wsBeta 后应立即渲染 Beta Workspace Map（2 张卡片）',
    )

    // 现在放行旧工作区 wsAlpha 晚到的 66 张卡片响应
    delayAlphaLiveGate.release()
    delayAlphaLiveGate = null
    await React.act(async () => {
      await flushMicrotasks(12)
    })

    // 断言视图未被 wsAlpha 晚到响应覆盖（零串台）
    assert.equal(
      rootEl.querySelector('[data-testid="map-v2-profile-title"]')?.textContent.includes('Beta Workspace Map'),
      true,
      '旧仓 wsAlpha 晚到响应必须被 switchEpoch 丢弃，不得污染当前 wsBeta 视图',
    )
    assert.equal(rootEl.querySelectorAll('article.ms-map-card').length, 2)
  })

  it('单元测试：partitionContainersByArchiveState 严格分离 open 与 closed 容器并保持各自顺序', () => {
    const sample = [
      { id: 'e1:1', key: '1', effortId: 'e1', kind: 'map', title: 'Open Map 1', destination: '', state: 'open', url: '', stats: null, row: { title: 'Open Map 1' } },
      { id: 'e2:2', key: '2', effortId: 'e2', kind: 'map', title: 'Closed Map 2', destination: '', state: 'closed', url: '', stats: null, row: { title: 'Closed Map 2' } },
      { id: 's1:3', key: '3', effortId: 's1', kind: 'spec', title: 'Open Spec 3', destination: '', state: 'open', url: '', stats: null, row: { title: 'Open Spec 3' } },
      { id: 's2:4', key: '4', effortId: 's2', kind: 'spec', title: 'Closed Spec 4', destination: '', state: 'closed', url: '', stats: null, row: { title: 'Closed Spec 4' } },
    ] as const

    const partitioned = mapV2CtrlMod.partitionContainersByArchiveState(sample)
    assert.deepEqual(partitioned.active.map((c) => c.id), ['e1:1', 's1:3'])
    assert.deepEqual(partitioned.archived.map((c) => c.id), ['e2:2', 's2:4'])
    assert.equal(partitioned.active.every((c) => c.state === 'open'), true)
    assert.equal(partitioned.archived.every((c) => c.state === 'closed'), true)

    assert.equal(mapV2CtrlMod.isClosedContainerState('CLOSED'), true)
    assert.equal(mapV2CtrlMod.isClosedContainerState('merged'), true)
    assert.equal(mapV2CtrlMod.isClosedContainerState('open'), false)
    assert.equal(mapV2CtrlMod.findContainerByDraftKey(sample, 's2:4')?.id, 's2:4')
    assert.equal(mapV2CtrlMod.findContainerByDraftKey(sample, '2')?.id, 'e2:2')
  })

  it('端到端覆盖：进行中/已完成归档分流、全关收尾 AI 提示词、直跳已关闭容器与刷新后自动归档', { timeout: 45_000 }, async (t) => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p3-t3-mapv2-archive-'))
    const dataDir = path.join(tmpRoot, 'plugin-data')
    const homeDir = path.join(tmpRoot, 'home')
    const wsArchive = path.join(tmpRoot, 'ws-archive')

    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    await fsp.mkdir(path.join(wsArchive, '.scratch'), { recursive: true })
    await fsp.writeFile(path.join(wsArchive, '.scratch', 'README.md'), '# ws-archive\n', 'utf8')
    await fsp.mkdir(path.join(wsArchive, 'docs', 'agents'), { recursive: true })
    await fsp.writeFile(
      path.join(wsArchive, 'docs', 'agents', 'workspace.yaml'),
      `version: 2\nbackendId: markdown\npickedAt: ${Date.now()}\nsource: user\n`,
      'utf8',
    )

    const assembly = await createSidecarAssembly({
      pluginRoot: REPO_ROOT,
      dataDir,
      homeDir,
      pluginVersion: '2.0.0-p3-t3-archive',
    })
    const services = createSidecarServices(assembly)

    const win = new MiniWindow(420, 800)
    const restoreDom = installGlobalDom(win)
    let root: ReturnType<typeof ReactDOMClient.createRoot> | null = null
    let syncRef: ReturnType<typeof webMod.createSyncController> | null = null
    let apiRef: ReturnType<typeof webMod.createWebApiClient> | null = null
    let hostRef: ReturnType<typeof webMod.createSidecarHostBridge> | null = null
    const pendingFetches = new Set<Promise<unknown>>()

    t.after(async () => {
      syncRef?.stop()
      apiRef?.dispose()
      hostRef?.dispose()
      await Promise.allSettled(Array.from(pendingFetches))
      if (root) {
        await React.act(async () => {
          root?.unmount()
          await flushMicrotasks(8)
        })
      }
      await assembly.dispose()
      await flushMicrotasks(8)
      restoreDom()
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    })

    const sel = await services.workspace.selectBackend({ cwd: wsArchive, backendId: 'markdown' })
    assert.equal(sel.ok, true)

    // 1. 进行中探索地图（全部 2 张子票均已关闭 → 核对收尾 / complete 闭环）
    const openMap = await services.tickets.create({
      cwd: wsArchive,
      kind: 'map',
      effort: 'active-map',
      title: 'Active Done Map',
      body: '## Destination\nReady for AI completion review.\n',
    })
    assert.equal(openMap.ok, true)
    for (const idx of [1, 2]) {
      const child = await services.tickets.create({
        cwd: wsArchive,
        kind: 'map-ticket',
        effort: 'active-map',
        parentKey: openMap.data.key,
        title: `Active map child #${idx}`,
        label: 'wayfinder:task',
      })
      assert.equal(child.ok, true)
      const closed = await services.tickets.patch({
        cwd: wsArchive,
        key: child.data.key,
        effort: 'active-map',
        patch: { close: true },
      })
      assert.equal(closed.ok, true)
    }

    // 2. 进行中规格容器（全部实施票均已关闭 → 核对完成 / specComplete 闭环）
    const openSpec = await services.tickets.create({
      cwd: wsArchive,
      kind: 'spec',
      feature: 'active-spec',
      title: 'Active Done Spec',
      body: '# Active Done Spec\n\nAll implementation tickets closed.',
    })
    assert.equal(openSpec.ok, true)
    const openSpecChild = await assembly.deckTools.exec(
      'deck_issue_create',
      {
        kind: 'spec-ticket',
        feature: 'active-spec',
        parentKey: openSpec.data.key,
        title: 'Active spec task 1',
        body: 'Implemented cleanly',
      },
      { cwd: wsArchive },
    )
    assert.equal(openSpecChild.status, 'ok')
    const openSpecChildKey = String(((openSpecChild as { data?: { ticket?: { key?: unknown }; key?: unknown } }).data?.ticket?.key ?? (openSpecChild as { data?: { key?: unknown } }).data?.key) || '')
    assert.equal((await services.tickets.patch({ cwd: wsArchive, key: openSpecChildKey, feature: 'active-spec', patch: { close: true } })).ok, true)

    // 3. 已关闭归档探索地图
    const closedMap = await services.tickets.create({
      cwd: wsArchive,
      kind: 'map',
      effort: 'archived-map',
      title: 'Archived Old Map',
      body: '## Destination\nAlready concluded and closed.\n',
    })
    assert.equal(closedMap.ok, true)
    const closedMapChild = await services.tickets.create({
      cwd: wsArchive,
      kind: 'map-ticket',
      effort: 'archived-map',
      parentKey: closedMap.data.key,
      title: 'Archived map child #1',
      body: 'Archived sub-ticket detail body.',
      label: 'wayfinder:task',
    })
    assert.equal(closedMapChild.ok, true)
    assert.equal((await services.tickets.patch({ cwd: wsArchive, key: closedMapChild.data.key, effort: 'archived-map', patch: { close: true } })).ok, true)

    // 4. 已关闭归档规格容器（先以开放态建入首次快照，再闭环关闭并刷新快照模拟历史归档容器）
    const closedSpec = await services.tickets.create({
      cwd: wsArchive,
      kind: 'spec',
      feature: 'archived-spec',
      title: 'Archived Old Spec',
      body: '# Archived Spec\n\nDelivered and closed.',
    })
    assert.equal(closedSpec.ok, true)
    const closedSpecChild = await assembly.deckTools.exec(
      'deck_issue_create',
      {
        kind: 'spec-ticket',
        feature: 'archived-spec',
        parentKey: closedSpec.data.key,
        title: 'Archived spec task 1',
        body: 'Delivered cleanly',
      },
      { cwd: wsArchive },
    )
    assert.equal(closedSpecChild.status, 'ok')
    const closedSpecChildKey = String(((closedSpecChild as { data?: { ticket?: { key?: unknown }; key?: unknown } }).data?.ticket?.key ?? (closedSpecChild as { data?: { key?: unknown } }).data?.key) || '')
    assert.equal((await services.tickets.patch({ cwd: wsArchive, key: closedSpecChildKey, feature: 'archived-spec', patch: { close: true } })).ok, true)

    assert.equal((await assembly.snapshotOps.handleSnapshot({ cwd: wsArchive }) as { ok?: boolean }).ok, true)

    assert.equal((await services.tickets.patch({ cwd: wsArchive, key: closedMap.data.key, effort: 'archived-map', patch: { close: true } })).ok, true)
    const closeSpecRes = await assembly.deckTools.exec(
      'deck_issue_patch',
      {
        key: closedSpec.data.key,
        feature: 'archived-spec',
        close: true,
        comment: 'Verified all archived spec tickets.',
      },
      { cwd: wsArchive },
    )
    assert.equal(closeSpecRes.status, 'ok', `closeSpecRes failed: ${JSON.stringify(closeSpecRes)}`)
    assert.equal((await assembly.snapshotOps.handleRefresh({ cwd: wsArchive, force: true }) as { ok?: boolean }).ok, true)

    const routeHandlers = new Map<string, (data: Record<string, unknown>, req?: { headers?: Record<string, string> }) => Promise<unknown>>()
    registerWebRoutes(
      {
        api(routePath, handler) {
          routeHandlers.set(routePath, handler as (data: Record<string, unknown>, req?: { headers?: Record<string, string> }) => Promise<unknown>)
        },
      },
      services,
    )

    const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
      const run = async (): Promise<Response> => {
        const pathname = new URL(input, 'http://127.0.0.1').pathname
        const handler = routeHandlers.get(pathname)
        if (!handler) {
          return new Response(JSON.stringify({ ok: false, error: { code: 'internal', message: `unknown route ${pathname}` } }), { status: 404 })
        }
        const payload = typeof init?.body === 'string' && init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {}
        const headerRec: Record<string, string> = {}
        new Headers(init?.headers || {}).forEach((v, k) => { headerRec[k] = v })
        const result = await handler(payload, { headers: headerRec }) as { ok: boolean }
        return new Response(JSON.stringify(result), {
          status: result.ok ? 200 : 400,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      const p = run()
      pendingFetches.add(p)
      try {
        return await p
      } finally {
        pendingFetches.delete(p)
      }
    }

    const store = webMod.createClientStore({ initialTab: 'map-v2' })
    const api = webMod.createWebApiClient({ fetchImpl })
    apiRef = api
    const host = webMod.createSidecarHostBridge({
      sidecarApi: {
        getWorkspaceUris: async () => [wsArchive],
      },
    })
    hostRef = host
    const sync = webMod.createSyncController({
      api,
      store,
      host,
      pollIntervalMs: 600_000,
      attentionIntervalMs: 600_000,
      windowObj: win,
      documentObj: win.document,
      ResizeObserverCtor: MiniResizeObserver as unknown as typeof ResizeObserver,
    })
    syncRef = sync

    const deliveredPrompts: Array<{ text: string; mode?: string; label?: string; cwd?: string }> = []
    function Harness() {
      const view = webMod.useClientStore(store, (s) => s.view)
      const translator = React.useMemo(() => webMod.createTranslator(view.prefs.locale), [view.prefs.locale])
      return React.createElement(mapV2Mod.MapV2Feature, {
        store,
        api,
        host,
        sync,
        locale: translator.locale,
        tr: translator.tr,
        renderPrompt: translator.renderPrompt,
        activeCwd: view.activeCwd,
        flashToast: () => {},
        deliverPrompt: async (text: string, opts) => {
          deliveredPrompts.push({ text, mode: opts?.mode, label: opts?.label, cwd: opts?.cwd })
          return { ok: true, via: 'message' }
        },
        navigateTab: (tab) => store.setActiveTab(tab),
      })
    }

    const rootEl = win.document.createElement('div')
    rootEl.id = 'root'
    win.document.body.appendChild(rootEl)
    root = ReactDOMClient.createRoot(rootEl as unknown as HTMLElement)

    await React.act(async () => {
      root!.render(React.createElement(Harness))
      await sync.start()
      await flushMicrotasks(10)
    })

    // A. 默认「进行中」模式：仅含 2 个 open 容器，绝对不含任何 closed 容器
    const selector = await waitFor(
      () => {
        const el = rootEl.querySelector('[data-testid="map-v2-selector"]') as MiniSelectElement | null
        return el && el.options.length === 2 ? el : null
      },
      React.act,
      '默认进行中模式下应列出 2 个未关闭容器',
    )
    const tabActive = rootEl.querySelector('[data-testid="map-v2-tab-active"]')
    const tabArchived = rootEl.querySelector('[data-testid="map-v2-tab-archived"]')
    assert.equal(tabActive?.getAttribute('aria-pressed'), 'true')
    assert.equal(tabActive?.textContent.includes('2'), true, `tabActive=${tabActive?.textContent}, tabArchived=${tabArchived?.textContent}`)
    assert.equal(tabArchived?.textContent.includes('2'), true, `tabActive=${tabActive?.textContent}, tabArchived=${tabArchived?.textContent}`)
    assert.equal(
      selector.options.some((o) => o.textContent.includes('Archived Old')),
      false,
      '默认进行中下拉菜单绝对不能包含任何已关闭归档容器',
    )
    assert.equal(
      selector.options.every((o) => o.getAttribute('data-container-state') === 'open'),
      true,
    )

    // 验证全关子票的进行中地图保留「核对收尾」（complete 模板）
    const activeMapOpt = selector.options.find((o) => o.textContent.includes('Active Done Map'))
    const activeSpecOpt = selector.options.find((o) => o.textContent.includes('Active Done Spec'))
    assert.ok(activeMapOpt && activeSpecOpt)

    await setReactControlValue(selector, activeMapOpt.getAttribute('value')!, React.act)
    await waitFor(
      () => {
        const hd = rootEl.querySelector('[data-testid="map-v2-profile-header"]')
        const btn = rootEl.querySelector('[data-testid="map-v2-container-action-btn"]')
        return hd && hd.getAttribute('data-archived') === '0' && btn?.textContent.includes('核对收尾') ? btn : null
      },
      React.act,
      '全关子票的进行中地图应保留「核对收尾」主按钮',
    )
    assert.equal(rootEl.querySelector('[data-testid="map-v2-archived-badge"]'), null)
    await React.act(async () => {
      rootEl.querySelector('[data-testid="map-v2-container-action-btn"]')?.click()
      await flushMicrotasks(4)
    })
    assert.equal(deliveredPrompts.length, 1)
    assert.equal(deliveredPrompts[0].text.includes('/wayfinder'), true, '地图全关应投递 complete 模板提示词')
    assert.equal(deliveredPrompts[0].text.includes('完成核对'), true)

    // 验证全关实施票的进行中规格保留「核对完成」（specComplete 模板）
    await setReactControlValue(selector, activeSpecOpt.getAttribute('value')!, React.act)
    await waitFor(
      () => {
        const btn = rootEl.querySelector('[data-testid="map-v2-container-action-btn"]')
        return btn && btn.textContent.includes('核对完成') ? btn : null
      },
      React.act,
      '全关实施票的进行中规格应保留「核对完成」主按钮',
    )
    await React.act(async () => {
      rootEl.querySelector('[data-testid="map-v2-container-action-btn"]')?.click()
      await flushMicrotasks(4)
    })
    assert.equal(deliveredPrompts.length, 2)
    assert.equal(deliveredPrompts[1].text.includes('deck_issue_patch'), true, '规格全关应投递 specComplete 模板提示词')

    // B. 切换到「已完成归档」：仅列 2 个 closed 容器、显示「已归档」徽章并隐藏推进按钮
    await React.act(async () => {
      tabArchived?.click()
      await flushMicrotasks(8)
    })
    const archivedSelector = await waitFor(
      () => {
        const el = rootEl.querySelector('[data-testid="map-v2-selector"]') as MiniSelectElement | null
        return el && el.options.length === 2 && el.options.every((o) => o.getAttribute('data-container-state') === 'closed')
          ? el
          : null
      },
      React.act,
      '切到已完成归档后应仅列出 2 个已关闭容器',
    )
    assert.equal(tabArchived?.getAttribute('aria-pressed'), 'true')
    assert.equal(archivedSelector.options.some((o) => o.textContent.includes('Active Done')), false)

    const closedMapOpt = archivedSelector.options.find((o) => o.textContent.includes('Archived Old Map'))
    const closedSpecOpt = archivedSelector.options.find((o) => o.textContent.includes('Archived Spec'))
    assert.ok(
      closedMapOpt && closedSpecOpt,
      `已完成归档选择器应包含 Archived Old Map 与 Archived Spec，实际选项: ${JSON.stringify(archivedSelector.options.map((o) => ({ val: o.getAttribute('value'), kind: o.getAttribute('data-container-kind'), text: o.textContent })))}`,
    )
    const closedSpecIdFromDom = closedSpecOpt.getAttribute('value')!
    await setReactControlValue(archivedSelector, closedMapOpt.getAttribute('value')!, React.act)

    await waitFor(
      () => {
        const badge = rootEl.querySelector('[data-testid="map-v2-archived-badge"]')
        const title = rootEl.querySelector('[data-testid="map-v2-profile-title"]')
        const cards = rootEl.querySelectorAll('article.ms-map-card')
        return badge && title?.textContent.includes('Archived Old Map') && cards.length === 1 ? badge : null
      },
      React.act,
      '已归档视图应展示已归档徽章并加载只读子票卡片',
    )
    assert.equal(rootEl.querySelector('[data-testid="map-v2-archived-badge"]')?.textContent.trim(), '已归档')
    assert.equal(rootEl.querySelector('[data-testid="map-v2-container-action-btn"]'), null, '已归档容器不得展示推进主动作按钮')
    assert.ok(rootEl.querySelector('[data-testid="map-v2-container-archive-btn"]'), '已归档容器仍应保留档案按钮')

    // 点击已归档地图子票仍可打开只读详情抽屉
    await React.act(async () => {
      rootEl.querySelector(`[data-testid="map-v2-card-open-${closedMapChild.data.key}"]`)?.click()
      await flushMicrotasks(6)
    })
    await waitFor(
      () => {
        const body = rootEl.querySelector('[data-testid="map-v2-detail-body"]')
        return body && body.textContent.includes('Archived sub-ticket detail body.') ? body : null
      },
      React.act,
      '已归档容器子票应可正常打开详情抽屉',
    )

    // C. 切回进行中后，模拟任务板直跳已关闭规格容器 → 自动切入「已完成归档」并精准选中它
    await React.act(async () => {
      tabActive?.click()
      await flushMicrotasks(6)
    })
    assert.equal(tabActive?.getAttribute('aria-pressed'), 'true')

    const closedSpecContainerId = closedSpecIdFromDom
    await React.act(async () => {
      store.updateWorkspaceDraft(wsArchive, { selectedContainerKey: closedSpecContainerId })
      await flushMicrotasks(8)
    })
    await waitFor(
      () => {
        const title = rootEl.querySelector('[data-testid="map-v2-profile-title"]')
        const selEl = rootEl.querySelector('[data-testid="map-v2-selector"]') as MiniSelectElement | null
        const archivedTabEl = rootEl.querySelector('[data-testid="map-v2-tab-archived"]')
        return title
          && title.textContent.includes('Archived Spec')
          && selEl?.value === closedSpecContainerId
          && archivedTabEl?.getAttribute('aria-pressed') === 'true'
          ? title
          : null
      },
      React.act,
      () => {
        const title = rootEl.querySelector('[data-testid="map-v2-profile-title"]')?.textContent
        const selEl = rootEl.querySelector('[data-testid="map-v2-selector"]') as MiniSelectElement | null
        const archivedTabEl = rootEl.querySelector('[data-testid="map-v2-tab-archived"]')
        return `任务板直跳已关闭容器失败: expected=${closedSpecContainerId} (data.key=${closedSpec.data.key}), actualSel=${selEl?.value}, title=${title}, archivedPressed=${archivedTabEl?.getAttribute('aria-pressed')}`
      },
    )

    // D. 切回进行中，随后关闭全部进行中容器并点击刷新 → 自动移出主下拉并展示「查看已完成归档 (4)」引导
    await React.act(async () => {
      tabActive?.click()
      await flushMicrotasks(6)
    })
    assert.equal((await services.tickets.patch({ cwd: wsArchive, key: openMap.data.key, effort: 'active-map', patch: { close: true, comment: 'All exploration tasks verified.' } })).ok, true)
    assert.equal((await assembly.deckTools.exec('deck_issue_patch', { key: openSpec.data.key, feature: 'active-spec', close: true, comment: 'All spec implementation tickets verified.' }, { cwd: wsArchive })).status, 'ok')

    await React.act(async () => {
      rootEl.querySelector('[data-testid="map-v2-refresh-btn"]')?.click()
      await flushMicrotasks(10)
    })

    const emptyActiveGuide = await waitFor(
      () => rootEl.querySelector('[data-testid="map-v2-empty-active"]'),
      React.act,
      '全部进行中容器关闭刷新后应自动移出主下拉并展示空态引导',
    )
    const selAfterClose = rootEl.querySelector('[data-testid="map-v2-selector"]') as MiniSelectElement
    assert.equal(selAfterClose.disabled, true, '进行中为 0 时主下拉框应置灰')
    assert.equal(selAfterClose.options.some((o) => o.textContent.includes('Active Done')), false, '关闭后的容器绝不能继续留在进行中下拉中')
    assert.equal(tabActive?.textContent.includes('0'), true)
    assert.equal(tabArchived?.textContent.includes('4'), true)

    const gotoArchivedBtn = emptyActiveGuide.querySelector('[data-testid="map-v2-goto-archived-btn"]')
    assert.ok(gotoArchivedBtn, '进行中为空且存在已归档容器时应提供查看已完成归档快捷按钮')
    assert.equal(gotoArchivedBtn.textContent.includes('4'), true)

    await React.act(async () => {
      gotoArchivedBtn.click()
      await flushMicrotasks(8)
    })
    await waitFor(
      () => {
        const el = rootEl.querySelector('[data-testid="map-v2-selector"]') as MiniSelectElement | null
        return el && !el.disabled && el.options.length === 4 ? el : null
      },
      React.act,
      '点击查看已完成归档快捷按钮后应切换至归档视图并列出全部 4 个已关闭容器',
    )
  })
})
