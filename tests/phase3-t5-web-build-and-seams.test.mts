/**
 * tests/phase3-t5-web-build-and-seams.test.mts
 *
 * 阶段三波次三票 #05《应用壳层接线、任务板直跳地图与经典脚本 5 页签分包构建》端到端终验测试：
 *   1. 经典脚本 5 页签分包构建产物门禁：
 *      - 校验 `sidecars/deck_pane/web/` 产出全部 5 个零内容哈希经典 IIFE 分包
 *        （`tab-board.js`、`tab-map-v2.js`、`tab-skills.js`、`tab-checks.js`、`tab-settings.js`）；
 *      - `index.html < 5 KiB`、零 `type="module"`、零 `__esbuild_` 残留、零 ESM `import` 泄漏；
 *      - 挂载 `window.__MSD_RUNTIME__` 后在独立 `vm` 上下文真实执行 5 个分包，确认全部注册至 `window.__MSD_TABS__`；
 *      - 校验 `src/web/styles/pixel-cards.css` 补齐 `ms-map-*` 与 `ms-skills-*` 容器查询/Grid 样式且零 `!important`。
 *   2. 隔离安装与运行态热覆盖门禁：
 *      - 隔离目录运行 `scripts/install-plugin.mts --target=...` 并启动安装态 `sidecars/deck_pane/main.mjs --standalone`；
 *      - 验证全部 5 个页签分包路由（`/assets/chunks/tab-{board,map-v2,skills,checks,settings}.js`）返回 200 +
 *        `Cache-Control: no-cache` + `application/javascript; charset=utf-8`；
 *      - 不重启 Sidecar 就地热覆盖 `tab-map-v2.js` 与 `tab-skills.js`，立即返回新内容且全程零 404。
 *   3. 真实 `AppShell` + 真实 Sidecar 服务端端到端集成：
 *      - 5 页签均直接懒加载原生组件，壳层零 `TransitionPanel` 与零 `/legacy` 跳转入口；
 *      - 从任务板点击第二个探索地图/规格卡片的 `[data-testid="open-map-v2-btn"]`，自动将 `selectedContainerKey` 写入草稿并直跳 `map-v2` 选中对应容器。
 */

import * as assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import { registerHooks } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as vm from 'node:vm'
import * as esbuild from 'esbuild'

import { buildNativeWebBundle, hasContentHashOrTempChunkName } from '../scripts/lib/web-bundle.mts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAX_INDEX_HTML_BYTES = 5 * 1024
const EXPECTED_TAB_CHUNKS = [
  { id: 'board', file: 'assets/chunks/tab-board.js' },
  { id: 'map-v2', file: 'assets/chunks/tab-map-v2.js' },
  { id: 'skills', file: 'assets/chunks/tab-skills.js' },
  { id: 'checks', file: 'assets/chunks/tab-checks.js' },
  { id: 'settings', file: 'assets/chunks/tab-settings.js' },
] as const

// 注册测试内 .tsx 即时转译钩子，使 Node 24 可直接动态加载 AppShell.tsx 与 React.lazy 业务页签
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
// 轻量零依赖 DOM 夹具（支持 React 19 createRoot + act + URLSearchParams 保留查询参数）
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
    this.insertBefore(newChild, oldChild)
    this.removeChild(oldChild)
    return oldChild
  }

  remove(): void { this.parentNode?.removeChild(this) }

  contains(other: MiniNode | null): boolean {
    let cur: MiniNode | null = other
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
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

  querySelector(selector: string): MiniElement | null { return this.querySelectorAll(selector)[0] ?? null }
  click(): void { this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true })) }
  focus(): void {}
  blur(): void {}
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

class MiniHTMLIFrameElement extends MiniElement {}

class MiniWindow {
  innerWidth = 420
  innerHeight = 760
  readonly document: MiniDocument
  readonly _listeners = new Map<string, Array<{ fn: (e: MiniEvent) => void; capture: boolean }>>()
  readonly location: {
    href: string
    search: string
    assignUrls: string[]
    assign: (url: string) => void
  }
  readonly openedWindows: Array<{ url: string; target?: string; features?: string }> = []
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
  MutationObserver = MiniMutationObserver
  ResizeObserver = MiniResizeObserver

  constructor(search = '') {
    this.document = new MiniDocument(this)
    this.location = {
      href: `http://127.0.0.1:0/${search}`,
      search,
      assignUrls: [],
      assign: (url: string) => { this.location.assignUrls.push(url) },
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

  open = (url: string, target?: string, features?: string) => {
    this.openedWindows.push({ url, target, features })
    return null
  }

  getComputedStyle = (el: MiniElement) => ({
    getPropertyValue: (prop: string) => el.style.getPropertyValue(prop) || '',
  })

  matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
}

function installGlobalDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const keys = [
    'window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'HTMLIFrameElement',
    'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLOptionElement',
    'Event', 'MutationObserver', 'ResizeObserver', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT',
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
  assignGlobal('MutationObserver', MiniMutationObserver)
  assignGlobal('ResizeObserver', MiniResizeObserver)
  assignGlobal('getComputedStyle', win.getComputedStyle)
  assignGlobal('IS_REACT_ACT_ENVIRONMENT', true)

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

// ---------------------------------------------------------------------------
// 辅助函数：分包扫描、安装态 Sidecar 启动
// ---------------------------------------------------------------------------

interface StandaloneSidecarProc {
  readonly ipcPort: number
  readonly webPort: number
  readonly instanceId: string
  stop(): Promise<void>
}

async function listRelFiles(dirAbs: string): Promise<string[]> {
  if (!fsSync.existsSync(dirAbs)) return []
  const out: string[] = []
  const walk = async (cur: string): Promise<void> => {
    const entries = await fsp.readdir(cur, { withFileTypes: true })
    for (const ent of entries) {
      const abs = path.join(cur, ent.name)
      if (ent.isDirectory()) await walk(abs)
      else if (ent.isFile()) out.push(path.relative(dirAbs, abs).replace(/\\/g, '/'))
    }
  }
  await walk(dirAbs)
  return out.sort()
}

function collectRelativeJsImports(code: string): string[] {
  const out: string[] = []
  const re = /(?:from\s*|import\s*\(\s*)(['"])(\.\.?\/[^'"]+\.js)\1/g
  let m: RegExpExecArray | null
  while ((m = re.exec(code)) !== null) out.push(m[2])
  return out
}

async function spawnInstalledSidecar(params: {
  installTarget: string
  dataDir: string
  homeDir: string
}): Promise<StandaloneSidecarProc> {
  const sidecarEntry = path.join(params.installTarget, 'sidecars', 'deck_pane', 'main.mjs')
  const sidecarCwd = path.join(params.installTarget, 'sidecars', 'deck_pane')
  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )

  const child = spawn(
    process.execPath,
    [sidecarEntry, '--standalone', `--data-dir=${params.dataDir}`, `--home-dir=${params.homeDir}`],
    {
      cwd: sidecarCwd,
      env: { ...cleanEnv, PLUGIN_DATA: params.dataDir },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      windowsHide: true,
    },
  )

  let stderrBuf = ''
  child.stderr?.on('data', (chunk: Buffer) => { stderrBuf += chunk.toString('utf8') })

  let exited = false
  const exitPromise = new Promise<void>((resolveExit) => {
    child.once('exit', () => { exited = true; resolveExit() })
  })

  const ready = await new Promise<{ ipcPort: number; webPort: number; instanceId: string }>(
    (resolveReady, rejectReady) => {
      let stdoutBuf = ''
      const timer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        rejectReady(new Error(`安装态 Sidecar 启动超时；stderr=${stderrBuf}`))
      }, 15_000)

      const onEarlyExit = (code: number | null) => {
        clearTimeout(timer)
        rejectReady(new Error(`安装态 Sidecar 提前退出 (code=${code})；stderr=${stderrBuf}`))
      }
      child.once('exit', onEarlyExit)

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8')
        let nl = stdoutBuf.indexOf('\n')
        while (nl >= 0) {
          const line = stdoutBuf.slice(0, nl).trim()
          stdoutBuf = stdoutBuf.slice(nl + 1)
          if (line.startsWith('SIDECAR_READY:')) {
            clearTimeout(timer)
            child.off('exit', onEarlyExit)
            resolveReady(JSON.parse(line.slice('SIDECAR_READY:'.length)) as {
              ipcPort: number
              webPort: number
              instanceId: string
            })
            return
          }
          nl = stdoutBuf.indexOf('\n')
        }
      })
    },
  )

  return {
    ipcPort: ready.ipcPort,
    webPort: ready.webPort,
    instanceId: ready.instanceId,
    async stop() {
      if (!exited && child.exitCode === null && child.signalCode === null) {
        if (process.platform === 'win32') {
          try { child.send('shutdown') } catch { child.kill('SIGTERM') }
        } else {
          child.kill('SIGTERM')
        }
      }
      await Promise.race([
        exitPromise,
        new Promise<void>((resolve) => setTimeout(() => {
          if (!exited && child.exitCode === null) {
            try { child.kill('SIGKILL') } catch {}
          }
          resolve()
        }, 5000)),
      ])
    },
  }
}

// ---------------------------------------------------------------------------
// 动态加载 React 19 与源码模块
// ---------------------------------------------------------------------------

const React = (await import('react')).default as typeof import('react')
const ReactJsxRuntime = await import('react/jsx-runtime')
const ReactDOMClient = await import('react-dom/client')
const webMod = await import('../src/web/index.js')
const { createSidecarAssembly } = await import('../src/server/assembly.js')
const { createSidecarServices } = await import('../src/server/services/index.js')
const { createWebRouteHandler } = await import('../src/server/http/web-routes.js')

describe('阶段三 #05 壳层接线、任务板直跳地图与经典脚本 5 页签分包终验', () => {
  it('1. 5 页签经典 IIFE 分包构建校验：零哈希、零 ESM import、注册 __MSD_TABS__ 与零全局强制覆盖样式', async (t) => {
    const webDir = path.join(REPO_ROOT, 'sidecars', 'deck_pane', 'web')
    const webFiles = await listRelFiles(webDir)

    for (const reqFile of ['index.html', 'assets/app.js', 'assets/app.css', ...EXPECTED_TAB_CHUNKS.map((c) => c.file)]) {
      assert.equal(webFiles.includes(reqFile), true, `sidecars/deck_pane/web 缺少产物：${reqFile}`)
    }
    for (const rel of webFiles) {
      assert.equal(hasContentHashOrTempChunkName(rel), false, `产物文件名不得包含内容哈希或临时名：${rel}`)
    }

    const indexStat = await fsp.stat(path.join(webDir, 'index.html'))
    assert.ok(indexStat.size > 0 && indexStat.size < MAX_INDEX_HTML_BYTES, `index.html 体积 ${indexStat.size} B 必须 < 5 KiB`)
    const indexHtml = await fsp.readFile(path.join(webDir, 'index.html'), 'utf8')
    assert.equal(indexHtml.includes('type="module"'), false, 'index.html 严禁使用 type="module"')
    assert.ok(indexHtml.includes('<script src="/preload.js"></script>'))
    assert.ok(indexHtml.includes('/assets/app.js?v='))

    // 在隔离 vm 上下文挂载共享 React 运行时，逐个执行 5 个经典 IIFE 分包验证都能注册至 window.__MSD_TABS__
    const sandboxWindow: {
      __MSD_RUNTIME__: { react: typeof React; jsxRuntime: typeof ReactJsxRuntime }
      __MSD_TABS__: Record<string, unknown>
    } = {
      __MSD_RUNTIME__: { react: React, jsxRuntime: ReactJsxRuntime },
      __MSD_TABS__: {},
    }
    const vmContext = vm.createContext({
      window: sandboxWindow,
      globalThis: sandboxWindow,
      self: sandboxWindow,
      document: undefined,
      navigator: { userAgent: 'node-vm' },
      console,
      setTimeout,
      clearTimeout,
    })

    for (const jsRel of webFiles.filter((f) => f.endsWith('.js'))) {
      const code = await fsp.readFile(path.join(webDir, ...jsRel.split('/')), 'utf8')
      assert.equal(code.includes('__esbuild_'), false, `${jsRel} 残留了 __esbuild_`)
      assert.equal(collectRelativeJsImports(code).length, 0, `${jsRel} 严禁残留 ESM import`)
    }

    for (const chunk of EXPECTED_TAB_CHUNKS) {
      const code = await fsp.readFile(path.join(webDir, ...chunk.file.split('/')), 'utf8')
      assert.ok(code.includes('__MSD_TABS__'), `${chunk.file} 必须注册至 window.__MSD_TABS__`)
      vm.runInContext(code, vmContext, { filename: chunk.file })
      assert.equal(
        typeof sandboxWindow.__MSD_TABS__[chunk.id],
        'function',
        `${chunk.file} 执行后必须在 window.__MSD_TABS__[${JSON.stringify(chunk.id)}] 注册 React 组件`,
      )
    }

    // 验证 buildNativeWebBundle 隔离构建同样输出全部 5 个经典分包
    const tempOut = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p3-t5-bundle-'))
    t.after(async () => {
      await fsp.rm(tempOut, { recursive: true, force: true }).catch(() => {})
    })
    const bundleRes = await buildNativeWebBundle({
      rootDir: REPO_ROOT,
      outDir: tempOut,
      buildId: 'p3-t5-5chunks',
      minify: true,
    })
    assert.equal(bundleRes.chunks.length, 5, 'buildNativeWebBundle 必须精确产出 5 个业务页签分包')
    assert.deepEqual(
      bundleRes.chunks.map((c) => c.path).sort(),
      EXPECTED_TAB_CHUNKS.map((c) => c.file).sort(),
    )

    // 校验 src/web/styles/*.css 全目录补齐 ms-map-* / ms-skills-* 容器查询与 Grid 样式且零 !important
    const stylesDir = path.join(REPO_ROOT, 'src', 'web', 'styles')
    const cssFiles = (await fsp.readdir(stylesDir)).filter((f) => f.endsWith('.css')).sort()
    assert.ok(cssFiles.length > 0, 'src/web/styles 目录不应为空')
    let allStylesCss = ''
    for (const fileName of cssFiles) {
      const css = await fsp.readFile(path.join(stylesDir, fileName), 'utf8')
      assert.equal(css.includes('!important'), false, `${fileName} 严禁包含 !important`)
      allStylesCss += `\n/* ${fileName} */\n${css}`
    }
    for (const expectedCssToken of [
      '.ms-map-v2-root',
      '.ms-map-wall',
      '@container ms-map-pane',
      'data-container-kind="map"',
      'data-container-kind="spec"',
      '.ms-skills-root',
      '.ms-skills-reader-body',
      '.ms-skills-toc',
      '[data-importance="core"]',
      '[data-importance="common"]',
      '[data-importance="rare"]',
    ]) {
      assert.ok(allStylesCss.includes(expectedCssToken), `src/web/styles/*.css 缺少预期样式规则：${expectedCssToken}`)
    }
  })

  it('2. 隔离安装与运行态 5 页签路由、Cache-Control: no-cache 及 tab-map-v2/tab-skills 就地热覆盖零 404', async (t) => {
    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p3-t5-install-'))
    const installTarget = path.join(tempRoot, 'installed-plugin')
    const dataDir = path.join(tempRoot, 'plugin-data')
    const homeDir = path.join(tempRoot, 'fake-home')
    let sidecar: StandaloneSidecarProc | null = null

    t.after(async () => {
      if (sidecar) await sidecar.stop().catch(() => {})
      await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {})
    })

    const installRun = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'install-plugin.mts'), `--target=${installTarget}`],
      { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true },
    )
    assert.equal(installRun.status, 0, `install-plugin.mts 失败：${installRun.stdout}\n${installRun.stderr}`)
    assert.ok(installRun.stdout.includes('5 chunks:'), `安装输出应列出 5 个分包：${installRun.stdout}`)

    const installedWebDir = path.join(installTarget, 'sidecars', 'deck_pane', 'web')
    for (const chunk of EXPECTED_TAB_CHUNKS) {
      assert.equal(
        fsSync.existsSync(path.join(installedWebDir, ...chunk.file.split('/'))),
        true,
        `安装目录缺少分包：${chunk.file}`,
      )
    }

    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    sidecar = await spawnInstalledSidecar({ installTarget, dataDir, homeDir })
    const webBase = `http://127.0.0.1:${sidecar.webPort}`

    for (const chunk of EXPECTED_TAB_CHUNKS) {
      const route = `/${chunk.file}?v=p3-t5`
      const resp = await fetch(`${webBase}${route}`)
      assert.equal(resp.status, 200, `${route} 应返回 200，实际 ${resp.status}`)
      assert.equal(resp.headers.get('cache-control'), 'no-cache', `${route} 必须返回 Cache-Control: no-cache`)
      assert.equal(
        resp.headers.get('content-type'),
        'application/javascript; charset=utf-8',
        `${route} MIME 类型错误`,
      )
      const body = await resp.text()
      const diskBody = await fsp.readFile(path.join(installedWebDir, ...chunk.file.split('/')), 'utf8')
      assert.equal(body, diskBody, `${route} 响应体应与安装目录完全一致`)
    }

    // 运行中不重启 Sidecar，就地热覆盖 tab-map-v2.js 与 tab-skills.js，立即生效零 404
    const hotMapJs = 'window.__MSD_TABS__=window.__MSD_TABS__||{};window.__MSD_TABS__["map-v2"]=function HotMap(){return null;};/*hot-map*/\n'
    const hotSkillsJs = 'window.__MSD_TABS__=window.__MSD_TABS__||{};window.__MSD_TABS__["skills"]=function HotSkills(){return null;};/*hot-skills*/\n'
    const mapDisk = path.join(installedWebDir, 'assets', 'chunks', 'tab-map-v2.js')
    const skillsDisk = path.join(installedWebDir, 'assets', 'chunks', 'tab-skills.js')

    await fsp.writeFile(mapDisk, hotMapJs, 'utf8')
    await fsp.writeFile(skillsDisk, hotSkillsJs, 'utf8')
    const future = new Date(Date.now() + 2000)
    await fsp.utimes(mapDisk, future, future)
    await fsp.utimes(skillsDisk, future, future)

    const mapHotResp = await fetch(`${webBase}/assets/chunks/tab-map-v2.js`)
    assert.equal(mapHotResp.status, 200)
    assert.equal(mapHotResp.headers.get('cache-control'), 'no-cache')
    assert.equal(await mapHotResp.text(), hotMapJs)

    const skillsHotResp = await fetch(`${webBase}/assets/chunks/tab-skills.js`)
    assert.equal(skillsHotResp.status, 200)
    assert.equal(skillsHotResp.headers.get('cache-control'), 'no-cache')
    assert.equal(await skillsHotResp.text(), hotSkillsJs)
  })

  it('3. 真实 AppShell：map-v2/skills 全原生渲染、零 TransitionPanel/零 /legacy 与任务板直跳指定容器', async (t) => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p3-t5-shell-'))
    const dataDir = path.join(tmpRoot, 'plugin-data')
    const homeDir = path.join(tmpRoot, 'home')
    const wsDir = path.join(tmpRoot, 'ws-board-to-map')

    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    await fsp.mkdir(path.join(wsDir, '.scratch'), { recursive: true })
    await fsp.writeFile(path.join(wsDir, '.scratch', 'README.md'), '# Board to Map Workspace\n', 'utf8')
    await fsp.mkdir(path.join(wsDir, 'docs', 'agents'), { recursive: true })
    await fsp.writeFile(
      path.join(wsDir, 'docs', 'agents', 'workspace.yaml'),
      `version: 2\nbackendId: markdown\npickedAt: ${Date.now()}\nsource: user\n`,
      'utf8',
    )

    // 使用真实仓库 pluginRoot 以读取真实的 27 个双语技能
    const assembly = await createSidecarAssembly({
      pluginRoot: REPO_ROOT,
      dataDir,
      homeDir,
      pluginVersion: '2.0.0-p3-t5',
      stderrWrite: () => {},
    })
    const services = createSidecarServices(assembly)
    const selRes = await services.workspace.selectBackend({ cwd: wsDir, backendId: 'markdown' })
    assert.equal(selRes.ok, true)

    // 通过真实 tickets 服务创建两个容器（Alpha 探索地图 + Beta 规格容器），验证点击第二张卡片直跳 map-v2 选中 Beta
    const alphaMap = await services.tickets.create({
      cwd: wsDir,
      kind: 'map',
      effort: 'alpha-effort',
      title: 'Alpha 探索地图',
      body: '## Destination\nAlpha 目标终点\n',
    })
    assert.equal(alphaMap.ok, true, `alphaMap 创建失败：${JSON.stringify(alphaMap)}`)
    const alphaChild = await services.tickets.create({
      cwd: wsDir,
      kind: 'map-ticket',
      effort: 'alpha-effort',
      parentKey: alphaMap.data.key,
      title: 'Alpha 子任务',
      body: 'Alpha 子任务详情。',
      label: 'wayfinder:task',
    })
    assert.equal(alphaChild.ok, true)

    const betaSpec = await services.tickets.create({
      cwd: wsDir,
      kind: 'spec',
      feature: 'beta-spec',
      title: 'Beta 规格容器',
      body: '# Beta Spec\n\nBeta 目标终点。',
    })
    assert.equal(betaSpec.ok, true, `betaSpec 创建失败：${JSON.stringify(betaSpec)}`)
    const betaChildRes = await assembly.deckTools.exec(
      'deck_issue_create',
      {
        kind: 'spec-ticket',
        feature: 'beta-spec',
        parentKey: betaSpec.data.key,
        title: 'Beta 专属子任务',
        body: 'Beta 专属子任务详情。',
      },
      { cwd: wsDir },
    )
    assert.equal(betaChildRes.status, 'ok', `betaChild 创建失败：${JSON.stringify(betaChildRes)}`)
    const betaKey = betaSpec.data.key
    const betaChildKey = String(
      ((betaChildRes as { data?: { ticket?: { key?: unknown }; key?: unknown } }).data?.ticket?.key
        ?? (betaChildRes as { data?: { key?: unknown } }).data?.key)
      || '',
    )
    assert.ok(betaChildKey, 'betaChildKey 不得为空')
    const webToken = 'sec-tok-99'
    const handleWeb = createWebRouteHandler(services, { webToken })
    const http = await import('node:http')
    const server = http.createServer(async (req, res) => {
      if (await handleWeb(req, res)) return
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end('{"ok":false}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as { port: number }).port
    const baseUrl = `http://127.0.0.1:${port}`

    const win = new MiniWindow(`?token=${webToken}&conversationId=conv-xyz`)
    const restoreDom = installGlobalDom(win)
    let cleanupReact: (() => Promise<void>) | null = null

    t.after(async () => {
      if (cleanupReact) await cleanupReact()
      restoreDom()
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await assembly.dispose()
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    })

    const store = webMod.createClientStore()
    const api = webMod.createWebApiClient({
      baseUrl,
      token: webToken,
      fetchImpl: (input, init) => globalThis.fetch(input, init),
    })
    const host = webMod.createSidecarHostBridge({
      sidecarApi: {
        conversationId: 'conv-xyz',
        getWorkspaceUris: async () => [wsDir],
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

    await React.act(async () => {
      root.render(
        React.createElement(webMod.AppShell, {
          store,
          api,
          host,
          sync,
        }),
      )
      await sync.start()
      await sleep(60)
      await flushMicrotasks(12)
    })

    assert.equal(store.getState().view.activeTab, 'board')
    assert.ok(rootEl.querySelector('[data-feature-tab="board"]'), '首屏应渲染原生任务板')

    // 1. 验证任务板探索地图与规格卡片均存在直跳按钮，点击第二个容器（Beta 规格容器）应直跳 map-v2 并选中 Beta 容器
    const alphaCard = rootEl.querySelector(`[data-ticket-id="alpha-effort:${alphaMap.data.key}"]`)
    assert.ok(alphaCard, `任务板应渲染 Alpha 探索地图卡片 alpha-effort:${alphaMap.data.key}`)
    assert.ok(alphaCard.querySelector('[data-testid="open-map-v2-btn"]'), '探索地图卡片上必须提供 data-testid="open-map-v2-btn" 按钮')

    const betaCard = rootEl.querySelector(`[data-ticket-id="beta-spec:${betaKey}"]`)
    assert.ok(betaCard, `任务板应渲染 Beta 规格容器卡片 beta-spec:${betaKey}`)
    const openMapBtn = betaCard.querySelector('[data-testid="open-map-v2-btn"]')
    assert.ok(openMapBtn, '规格容器卡片上必须提供 data-testid="open-map-v2-btn" 按钮')

    let sawJumpContainerKey = ''
    const unsubDraft = store.subscribe(() => {
      const k = store.getWorkspaceDraft(wsDir).selectedContainerKey ?? ''
      if (k) sawJumpContainerKey = k
    })

    await React.act(async () => {
      openMapBtn.click()
      await sleep(80)
      await flushMicrotasks(16)
    })
    unsubDraft()

    assert.equal(store.getState().view.activeTab, 'map-v2', '点击卡片墙按钮后应切换至 map-v2 页签')
    assert.equal(
      sawJumpContainerKey,
      `beta-spec:${betaKey}`,
      '直跳时应先将精确容器键写入当前工作区草稿 selectedContainerKey（随后由 map-v2 消费选中）',
    )
    assert.equal(rootEl.querySelector('[data-transition-tab="map-v2"]'), null, 'map-v2 不得再出现过渡面板')
    const mapRoot = rootEl.querySelector('[data-feature-tab="map-v2"]')
    assert.ok(mapRoot, 'map-v2 应直接挂载原生 MapV2Feature 组件')
    const waitDeadline = Date.now() + 3000
    while (
      (!mapRoot.querySelector(`[data-testid="map-v2-card-${betaChildKey}"]`)
        || !(mapRoot.querySelector('[data-testid="map-v2-profile-title"]')?.textContent ?? '').includes('Beta Spec'))
      && Date.now() < waitDeadline
    ) {
      await React.act(async () => {
        await sleep(30)
        await flushMicrotasks(8)
      })
    }
    const profileTitle = mapRoot.querySelector('[data-testid="map-v2-profile-title"]')?.textContent ?? ''
    assert.ok(profileTitle.includes('Beta Spec'), `直跳应直接选中 Beta 容器，实际标题：${profileTitle}`)
    assert.ok(
      mapRoot.querySelector(`[data-testid="map-v2-card-${betaChildKey}"]`),
      `Beta 容器卡片墙应渲染专属子票 #${betaChildKey}`,
    )

    // 2. 验证 skills 页签直接懒加载原生双语技能组件（无过渡视图）
    await React.act(async () => {
      rootEl.querySelector('[data-tab-id="skills"]')?.click()
      await sleep(60)
      await flushMicrotasks(16)
    })
    assert.equal(rootEl.querySelector('[data-transition-tab="skills"]'), null, 'skills 不得再出现过渡面板')
    const skillsRoot = rootEl.querySelector('[data-feature-tab="skills"]')
    assert.ok(skillsRoot, 'skills 应直接挂载原生 SkillsFeature 组件')
    assert.equal(skillsRoot.querySelectorAll('[data-skill-name]').length, 27, '原生技能页签应列出全部 27 个技能')

    // 3. 验证全壳层零 vc 页签、零 TransitionPanel 与零 /legacy 跳转按钮
    assert.equal(rootEl.querySelector('[data-tab-id="vc"]'), null, 'vc 页签应已移除')
    assert.equal(rootEl.querySelector('[data-transition-tab]'), null, '壳层不得保留任何 TransitionPanel')
    assert.equal(rootEl.querySelector('[data-testid="legacy-self-btn"]'), null, '壳层不得出现 /legacy 按钮')
    assert.equal(rootEl.querySelector('[data-testid="legacy-blank-btn"]'), null, '壳层不得出现新窗口打开经典版按钮')
  })
})
