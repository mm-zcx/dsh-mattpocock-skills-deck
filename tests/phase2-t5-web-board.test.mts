/**
 * tests/phase2-t5-web-board.test.mts
 *
 * 阶段二票 #05 原生任务板完整闭环验收测试（React 19 真实渲染 + 真实 startSidecarDaemon 守护进程 + 临时 Markdown 工作区）：
 *   1. 快照投影与多维筛选：探索地图（--ms-map-purple）、规格容器（--ms-spec-blue）、普通票/缺陷票投影，
 *      快捷筛选胶囊与计数（全部/可接/故障/待诊断）、状态/多选标签/关键字筛选、手动刷新及切仓切回保留筛选与草稿；
 *   2. 单票详情、评论提交与状态/标签调整：加载正文与评论、草稿撰写并调用 tickets.comments(add) 立即回显并清空草稿，
 *      快捷切换 triage 标签与关闭/重开状态后即时合入投影；
 *   3. 新建工单向导：在禁用后台轮询周期的前提下新建 bug 与 issue，通过 sync.applyWriteRev 即时出现在列表中并触发 toast；
 *   4. 智能体动作送达：卡片与详情页按钮基于 YAML renderPrompt 正确触发 deliverPrompt（send / context / new-session）；
 *   5. 标签配色管理：通过 /api/v1/workspace.labelColors.list 载入全量标签并修改配色，保存至 /api/v1/workspace.labelColors.save 并持久化落盘。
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

// 注册测试内 .tsx 即时转译钩子，使 Node 24 可直接运行 React 19 组件树与 React.lazy 懒加载分包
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
          // 忽略非 file: 协议上下文，回落默认解析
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
// 轻量零依赖 DOM 夹具（对齐 #04 夹具，并补全 React 19 受控 <input>/<textarea> prototype setter 触发）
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
  readonly style: MiniStyle & Record<string, string>
  private readonly attrs = new Map<string, string>()

  get disabled(): boolean { return this.hasAttribute('disabled') }
  set disabled(v: boolean) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled') }

  constructor(tagName: string, doc: MiniDocument) {
    super(1, tagName.toUpperCase(), doc)
    this.tagName = tagName.toUpperCase()
    this.style = new MiniStyle(() => {
      this.ownerDocument?._notifyAttributeMutation(this, 'style')
    }) as MiniStyle & Record<string, string>
  }

  get classList() {
    const el = this
    return {
      add: (...names: string[]) => {
        const set = new Set((el.getAttribute('class') || '').split(/\s+/).filter(Boolean))
        for (const n of names) set.add(n)
        el.setAttribute('class', Array.from(set).join(' '))
      },
      remove: (...names: string[]) => {
        const set = new Set((el.getAttribute('class') || '').split(/\s+/).filter(Boolean))
        for (const n of names) set.delete(n)
        el.setAttribute('class', Array.from(set).join(' '))
      },
      toggle: (name: string, force?: boolean) => {
        const set = new Set((el.getAttribute('class') || '').split(/\s+/).filter(Boolean))
        const next = force !== undefined ? force : !set.has(name)
        if (next) set.add(name); else set.delete(name)
        el.setAttribute('class', Array.from(set).join(' '))
        return next
      },
      contains: (name: string) => (el.getAttribute('class') || '').split(/\s+/).includes(name),
    }
  }

  get namespaceURI(): string { return 'http://www.w3.org/1999/xhtml' }
  get id(): string { return this.getAttribute('id') || '' }
  set id(v: string) { this.setAttribute('id', v) }
  get className(): string { return this.getAttribute('class') || '' }
  set className(v: string) { this.setAttribute('class', v) }
  get children(): MiniElement[] { return this.childNodes.filter((c): c is MiniElement => c.nodeType === 1) }

  get innerHTML(): string {
    return this.childNodes.map((c) => {
      if (c.nodeType === 3) return c.textContent
      if (c instanceof MiniElement) return `<${c.tagName.toLowerCase()}>${c.innerHTML}</${c.tagName.toLowerCase()}>`
      return ''
    }).join('')
  }
  set innerHTML(val: string) { this.textContent = val === '' ? '' : String(val) }

  setAttribute(name: string, value: string): void {
    const k = String(name).toLowerCase()
    this.attrs.set(k, String(value))
    this.ownerDocument?._notifyAttributeMutation(this, k)
  }

  getAttribute(name: string): string | null {
    const k = String(name).toLowerCase()
    if (k === 'style') return this.style.cssText || null
    return this.attrs.get(k) ?? null
  }

  removeAttribute(name: string): void {
    const k = String(name).toLowerCase()
    this.attrs.delete(k)
    this.ownerDocument?._notifyAttributeMutation(this, k)
  }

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
  private static readonly active = new Set<MiniResizeObserver>()
  private readonly cb: (entries: Array<{ target: unknown }>) => void
  private readonly targets = new Set<Element>()

  constructor(cb: (entries: Array<{ target: unknown }>) => void) { this.cb = cb; MiniResizeObserver.active.add(this) }
  observe(el: Element): void { this.targets.add(el) }
  unobserve(el: Element): void { this.targets.delete(el) }
  disconnect(): void { this.targets.clear(); MiniResizeObserver.active.delete(this) }
  static triggerAll(): void {
    for (const obs of Array.from(MiniResizeObserver.active)) {
      if (obs.targets.size > 0) obs.cb(Array.from(obs.targets).map((target) => ({ target })))
    }
  }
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

  constructor(width = 400, height = 760) {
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

  getComputedStyle = (el: MiniElement) => {
    const docRoot = this.document.documentElement
    const resolveVar = (raw: string): string => {
      const m = raw.match(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^)]+))?\)/)
      return !m ? raw : (docRoot.style.getPropertyValue(m[1]) || (m[2]?.trim() ?? ''))
    }
    return {
      getPropertyValue: (prop: string) => resolveVar(el.style.getPropertyValue(prop) || ''),
      get color() { return resolveVar(el.style.getPropertyValue('color') || '') },
    }
  }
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

// 使用原生 prototype value setter 写入受控输入值，并同时派发 input 与 change 以便 React 19 捕获更新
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
  maxWaitMs = 4000,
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

async function apiPost<T = Record<string, unknown>>(
  baseUrl: string,
  token: string,
  route: string,
  body: unknown,
): Promise<T> {
  const res = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Sidecar-Token': token,
      Connection: 'close',
    },
    body: JSON.stringify(body),
  })
  const parsed = (await res.json()) as { ok: boolean; data?: T; error?: { message: string } }
  assert.equal(parsed.ok, true, `${route} 失败：${parsed.error?.message ?? res.status}`)
  return parsed.data as T
}

function findCardByTitle(root: MiniElement, titlePart: string): MiniElement | undefined {
  return root.querySelectorAll('article.ms-pixel-card').find((el) => el.textContent.includes(titlePart))
}

// ---------------------------------------------------------------------------
// 动态加载 React 19、Web 壳层及真实 Sidecar Daemon
// ---------------------------------------------------------------------------

// 导入 react-dom/client 前先临时挂载 MiniWindow/MiniDocument（含 oninput 属性），确保 canUseDOM 与 isInputEventSupported 为真
const restoreBootstrapDom = installGlobalDom(new MiniWindow(400, 760))
const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
restoreBootstrapDom()
const webMod = await import('../src/web/index.js')
const { startSidecarDaemon } = await import('../src/server/sidecar-main.js')

describe('阶段二 #05 原生任务板完整闭环验收测试', () => {
  it('覆盖快照投影与多维筛选、切仓草稿保留、详情评论改态、新建向导即时合入、动作送达与标签配色保存', { timeout: 30_000 }, async (t) => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p2-t5-board-'))
    const pluginRoot = path.join(tmpRoot, 'plugin-root')
    const dataDir = path.join(tmpRoot, 'plugin-data')
    const homeDir = path.join(tmpRoot, 'home')
    const wsA = path.join(tmpRoot, 'ws-alpha')
    const wsB = path.join(tmpRoot, 'ws-beta')

    await fsp.mkdir(path.join(pluginRoot, 'skills', 'wayfinder'), { recursive: true })
    await fsp.writeFile(path.join(pluginRoot, 'plugin.json'), JSON.stringify({ name: 'mattpocock-skills-deck', version: '2.0.0-p2-t5' }), 'utf8')
    await fsp.writeFile(path.join(pluginRoot, 'skills', 'wayfinder', 'SKILL.md'), '# wayfinder\n', 'utf8')
    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })

    for (const dir of [wsA, wsB]) {
      await fsp.mkdir(path.join(dir, '.scratch'), { recursive: true })
      await fsp.writeFile(path.join(dir, '.scratch', 'README.md'), `# ${path.basename(dir)}\n`, 'utf8')
      await fsp.mkdir(path.join(dir, 'docs', 'agents'), { recursive: true })
      await fsp.writeFile(
        path.join(dir, 'docs', 'agents', 'workspace.yaml'),
        `version: 2\nbackendId: markdown\npickedAt: ${Date.now()}\nsource: user\n`,
        'utf8',
      )
    }

    const webToken = 'test-web-token-p2-t5'
    const isolatedEnv: Record<string, string | undefined> = { ...process.env }
    delete isolatedEnv.ANTIGRAVITY_LS_ADDRESS
    delete isolatedEnv.ANTIGRAVITY_CSRF_TOKEN
    delete isolatedEnv.ANTIGRAVITY_PROJECT_ID

    const daemon = await startSidecarDaemon({
      standalone: true,
      pluginRoot,
      dataDir,
      homeDir,
      env: isolatedEnv,
      webPort: 0,
      webToken,
      installSignalHandlers: false,
      stderrWrite: () => {},
      stdoutWrite: () => {},
    })
    assert.ok(daemon.webPort && daemon.webPort > 0, 'startSidecarDaemon standalone 模式应监听真实 webPort')
    const baseUrl = `http://127.0.0.1:${daemon.webPort}`

    const win = new MiniWindow(400, 760)
    const restoreDom = installGlobalDom(win)
    let root: ReturnType<typeof ReactDOMClient.createRoot> | null = null

    t.after(async () => {
      if (root) {
        await React.act(async () => {
          root?.unmount()
          await flushMicrotasks(2)
        })
      }
      restoreDom()
      await daemon.close()
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    })

    // 预置 wsA 与 wsB 的 Markdown 票据：探索地图、规格容器、缺陷票、可接票、待诊断票与已关闭票
    const mapContainer = await apiPost<{ key: string }>(baseUrl, webToken, '/api/v1/tickets.create', {
      cwd: wsA,
      kind: 'map',
      title: 'Alpha Exploration Map',
      effort: 'alpha-map',
      body: 'Map overview text',
    })
    await apiPost(baseUrl, webToken, '/api/v1/tickets.create', {
      cwd: wsA,
      kind: 'spec',
      title: 'Auth Spec Container',
      feature: 'auth-spec',
      body: 'Spec overview text',
    })
    await apiPost(baseUrl, webToken, '/api/v1/tickets.create', {
      cwd: wsA,
      kind: 'bug',
      effort: 'board-items',
      title: 'Fix sidebar crash on empty map',
      body: 'Detailed bug repro steps line 1',
    })
    const readyIssue = await apiPost<{ key: string }>(baseUrl, webToken, '/api/v1/tickets.create', {
      cwd: wsA,
      kind: 'issue',
      effort: 'board-items',
      title: 'Implement login cache',
      labels: ['ready-for-agent', 'frontend'],
      body: 'Detail body for login cache implementation.',
    })
    const triageIssue = await apiPost<{ key: string }>(baseUrl, webToken, '/api/v1/tickets.create', {
      cwd: wsA,
      kind: 'issue',
      effort: 'board-items',
      title: 'Clarify auth token expiry',
      body: 'Needs info from backend owner.',
    })
    await apiPost(baseUrl, webToken, '/api/v1/tickets.patch', {
      cwd: wsA,
      key: triageIssue.key,
      effort: 'board-items',
      patch: { addLabels: ['needs-info'] },
    })
    const closedSubticket = await apiPost<{ key: string }>(baseUrl, webToken, '/api/v1/tickets.create', {
      cwd: wsA,
      kind: 'map-ticket',
      effort: 'alpha-map',
      parentKey: mapContainer.key,
      label: 'wayfinder:task',
      title: 'Legacy closed migration',
      body: 'Already closed long ago.',
    })
    await apiPost(baseUrl, webToken, '/api/v1/tickets.patch', {
      cwd: wsA,
      key: closedSubticket.key,
      effort: 'alpha-map',
      patch: { close: true },
    })

    await apiPost(baseUrl, webToken, '/api/v1/tickets.create', {
      cwd: wsB,
      kind: 'issue',
      title: 'Beta workspace unique task',
      labels: ['ready-for-agent'],
      body: 'Beta workspace body',
    })

    // 将默认发送模式设为 send，以便同时验证 mode='auto'->send 与显式 context / new-session
    await apiPost(baseUrl, webToken, '/api/v1/prefs.set', {
      key: webMod.PREF_KEY_SEND_MODE,
      value: 'send',
    })

    // 捕获请求记录（区分后台轮询与显式业务写读）与宿主动作送达记录
    const requestLog: Array<{ url: string; bgPoll: boolean; body?: string; resp?: string }> = []
    const trackedFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers || {})
      headers.set('Connection', 'close')
      const resp = await globalThis.fetch(input, { ...(init || {}), headers })
      const entry: { url: string; bgPoll: boolean; body?: string; resp?: string } = {
        url: input,
        bgPoll: headers.get('X-Sidecar-Background-Poll') === '1',
      }
      if (input.includes('tickets.patch')) {
        const text = await resp.text()
        entry.body = typeof init?.body === 'string' ? init.body : undefined
        entry.resp = text
        requestLog.push(entry)
        return new Response(text, { status: resp.status, statusText: resp.statusText, headers: resp.headers })
      }
      requestLog.push(entry)
      return resp
    }

    const sentMessages: Array<{ text: string; convId?: string }> = []
    const addedContexts: Array<{ comment: string; label?: string; uri?: string }> = []
    const startedSessions: Array<{ message: string; title?: string }> = []

    const store = webMod.createClientStore()
    const api = webMod.createWebApiClient({
      baseUrl,
      token: webToken,
      fetchImpl: trackedFetch,
    })
    const host = webMod.createSidecarHostBridge({
      sidecarApi: {
        getWorkspaceUris: async () => [wsA, wsB],
        agent: {
          sendMessage: async (text, conversationId) => {
            sentMessages.push({ text, convId: conversationId })
          },
          startConversation: async (message, title) => {
            startedSessions.push({ message, title })
            return `conv-${startedSessions.length}`
          },
        },
        ui: {
          addArtifactComment: (payload) => {
            addedContexts.push({ comment: payload.comment, label: payload.pageTitle, uri: payload.uri })
          },
          replaceArtifactComment: (payload) => {
            addedContexts.push({ comment: payload.comment, label: payload.pageTitle, uri: payload.uri })
          },
        },
      },
    })
    // 将后台轮询周期拉长到 600s，严格证明后续新建/编辑不依赖后台轮询即时生效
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
    t.after(() => {
      sync.stop()
      api.dispose()
      host.dispose()
    })

    const rootEl = win.document.createElement('div')
    rootEl.id = 'root'
    win.document.body.appendChild(rootEl)
    root = ReactDOMClient.createRoot(rootEl as unknown as HTMLElement)

    await React.act(async () => {
      root!.render(React.createElement(webMod.AppShell, { store, api, sync, host }))
      await sync.start()
      await flushMicrotasks(10)
    })

    // -----------------------------------------------------------------------
    // 1. 快照投影、探索地图/规格边框令牌、多维筛选、手动刷新与切仓保留草稿
    // -----------------------------------------------------------------------
    await waitFor(
      () => (findCardByTitle(rootEl, 'Implement login cache') ? rootEl : null),
      React.act,
      '等待 wsA 初始任务板列表渲染',
    )

    const mapCard = findCardByTitle(rootEl, 'Alpha Exploration Map')
    const specCard = findCardByTitle(rootEl, 'Auth Spec Container')
    const bugCard = findCardByTitle(rootEl, 'Fix sidebar crash on empty map')
    const readyCard = findCardByTitle(rootEl, 'Implement login cache')
    const triageCard = findCardByTitle(rootEl, 'Clarify auth token expiry')
    assert.ok(mapCard, '应投影出探索地图卡片')
    assert.ok(specCard, '应投影出规格容器卡片')
    assert.ok(bugCard && readyCard && triageCard, '应投影出开放的故障/可接/待诊断工单')
    assert.equal(mapCard.style.getPropertyValue('border-color'), 'var(--ms-map-purple)', '探索地图应使用 --ms-map-purple')
    assert.equal(specCard.style.getPropertyValue('border-color'), 'var(--ms-spec-blue)', '规格容器应使用 --ms-spec-blue')
    assert.equal(Boolean(findCardByTitle(rootEl, 'Legacy closed migration')), false, '默认 open 状态不应展示已关闭工单')

    // 验证快捷筛选胶囊计数与切换
    const allCapsule = rootEl.querySelector('[data-testid="quick-filter-all"]')
    const readyCapsule = rootEl.querySelector('[data-testid="quick-filter-ready"]')
    const bugCapsule = rootEl.querySelector('[data-testid="quick-filter-bug"]')
    const triageCapsule = rootEl.querySelector('[data-testid="quick-filter-triage"]')
    assert.ok(allCapsule && readyCapsule && bugCapsule && triageCapsule)
    assert.ok(allCapsule.textContent.includes('5'), `全部开放项应为 5，实得：${allCapsule.textContent}`)

    await React.act(async () => { bugCapsule.click(); await flushMicrotasks(2) })
    assert.ok(findCardByTitle(rootEl, 'Fix sidebar crash on empty map'))
    assert.equal(Boolean(findCardByTitle(rootEl, 'Implement login cache')), false, '故障筛选不应展示非故障票')

    await React.act(async () => { triageCapsule.click(); await flushMicrotasks(2) })
    assert.ok(findCardByTitle(rootEl, 'Clarify auth token expiry'))

    await React.act(async () => { readyCapsule.click(); await flushMicrotasks(2) })
    assert.ok(findCardByTitle(rootEl, 'Implement login cache'))
    assert.equal(Boolean(findCardByTitle(rootEl, 'Fix sidebar crash on empty map')), false)

    await React.act(async () => { allCapsule.click(); await flushMicrotasks(2) })

    // 验证状态筛选（open / closed / all）
    const closedBtn = rootEl.querySelector('[data-testid="state-filter-closed"]')
    const allStateBtn = rootEl.querySelector('[data-testid="state-filter-all"]')
    const openStateBtn = rootEl.querySelector('[data-testid="state-filter-open"]')
    assert.ok(closedBtn && allStateBtn && openStateBtn)

    await React.act(async () => { closedBtn.click(); await flushMicrotasks(2) })
    assert.ok(findCardByTitle(rootEl, 'Legacy closed migration'), 'closed 筛选应展示已关闭工单')
    assert.equal(Boolean(findCardByTitle(rootEl, 'Implement login cache')), false)

    await React.act(async () => { allStateBtn.click(); await flushMicrotasks(2) })
    assert.ok(findCardByTitle(rootEl, 'Legacy closed migration'))
    assert.ok(findCardByTitle(rootEl, 'Implement login cache'))

    await React.act(async () => { openStateBtn.click(); await flushMicrotasks(2) })

    // 验证多选标签筛选与关键字搜索
    const frontendLabelChip = rootEl.querySelector('[data-testid="label-filter-frontend"]')
    assert.ok(frontendLabelChip, '标签筛选栏应渲染 frontend 标签')
    await React.act(async () => { frontendLabelChip.click(); await flushMicrotasks(2) })
    assert.ok(findCardByTitle(rootEl, 'Implement login cache'))
    assert.equal(Boolean(findCardByTitle(rootEl, 'Clarify auth token expiry')), false)

    const clearFilterBtn = rootEl.querySelector('[data-testid="board-clear-filters-btn"]')
    assert.ok(clearFilterBtn)
    await React.act(async () => { clearFilterBtn.click(); await flushMicrotasks(2) })

    const searchInput = rootEl.querySelector('[data-testid="board-search-input"]')
    assert.ok(searchInput)
    await setReactControlValue(searchInput, 'sidebar', React.act)
    assert.ok(findCardByTitle(rootEl, 'Fix sidebar crash on empty map'), `搜索 sidebar 未匹配故障票，当前卡片：${rootEl.querySelectorAll('article.ms-pixel-card').map((c) => c.textContent).join(' | ')}`)
    assert.equal(Boolean(findCardByTitle(rootEl, 'Implement login cache')), false)

    // 测试手动刷新按钮触发 snapshot.refresh
    const prevReqLen = requestLog.length
    const refreshBtn = rootEl.querySelector('[data-testid="board-refresh-btn"]')
    assert.ok(refreshBtn)
    await React.act(async () => { refreshBtn.click() })
    await waitFor(
      () => (requestLog.slice(prevReqLen).some((r) => r.url.endsWith('/api/v1/snapshot.refresh')) ? rootEl : null),
      React.act,
      '点击手动刷新应触发 /api/v1/snapshot.refresh',
    )

    // 先清搜索并设置工作区 A 的筛选 + 选中详情 + 评论草稿，然后切仓 wsB 再切回 wsA 核验保留
    await setReactControlValue(searchInput, 'login', React.act)
    const loginCardTitleBtn = rootEl.querySelector(`[data-testid="ticket-open-${readyIssue.key}"]`)
    assert.ok(loginCardTitleBtn)
    await React.act(async () => { loginCardTitleBtn.click(); await flushMicrotasks(6) })

    await waitFor(
      () => (rootEl.querySelector('[data-testid="detail-title"]')?.textContent.includes('Implement login cache') ? rootEl : null),
      React.act,
      '等待打开 wsA 单票详情',
    )
    const commentInput = rootEl.querySelector('[data-testid="detail-comment-input"]') as MiniTextAreaElement | null
    assert.ok(commentInput)
    await setReactControlValue(commentInput, 'Draft note preserved across switch', React.act)

    // 切到 wsB
    await React.act(async () => { await sync.switchWorkspace(wsB) })
    await waitFor(
      () => (findCardByTitle(rootEl, 'Beta workspace unique task') ? rootEl : null),
      React.act,
      '等待切换到 wsB 后展示 Beta 工单',
    )
    assert.equal(Boolean(rootEl.querySelector('[data-testid="ticket-detail"]')), false, 'wsB 不应继承 wsA 的选中详情')
    assert.equal((rootEl.querySelector('[data-testid="board-search-input"]') as MiniInputElement | null)?.value, '')

    // 切回 wsA，核验搜索词、选中详情与评论草稿完整保留
    await React.act(async () => { await sync.switchWorkspace(wsA) })
    const restoredCommentInput = await waitFor(
      () => {
        const el = rootEl.querySelector('[data-testid="detail-comment-input"]') as MiniTextAreaElement | null
        return el && el.value === 'Draft note preserved across switch' ? el : null
      },
      React.act,
      '切回 wsA 应恢复详请与评论草稿',
    )
    assert.equal(store.getWorkspaceDraft(wsA).searchQuery, 'login')
    assert.equal(restoredCommentInput.value, 'Draft note preserved across switch')

    // -----------------------------------------------------------------------
    // 2. 单票详情评论提交立即回显并清空草稿，调整标签与状态后即时反映到列表
    // -----------------------------------------------------------------------
    await waitFor(
      () => (rootEl.querySelector('[data-testid="detail-body"]')?.textContent.includes('Detail body for login cache implementation.') ? rootEl : null),
      React.act,
      '详情页应加载真实工单正文',
    )

    const cmtSubmit = rootEl.querySelector('[data-testid="detail-comment-submit"]') as MiniElement
    assert.ok(cmtSubmit && !cmtSubmit.disabled)
    await React.act(async () => { cmtSubmit.click(); await flushMicrotasks(8) })

    await waitFor(
      () => (rootEl.querySelector('[data-testid="detail-comments-list"]')?.textContent.includes('Draft note preserved across switch') ? rootEl : null),
      React.act,
      '提交评论后详情页应立即回显新评论',
    )
    assert.equal((rootEl.querySelector('[data-testid="detail-comment-input"]') as MiniTextAreaElement | null)?.value, '', '提交评论后草稿应被清空')

    // 切换 triage 标签与关闭/重开状态
    const needsInfoBtn = rootEl.querySelector('[data-testid="detail-triage-needs-info"]')
    assert.ok(needsInfoBtn)
    await React.act(async () => { needsInfoBtn.click(); await flushMicrotasks(8) })
    await waitFor(
      () => {
        const lbl = rootEl.querySelector('[data-testid="detail-label-needs-info"]')
        const btn = rootEl.querySelector('[data-testid="detail-toggle-state-btn"]') as MiniElement | null
        return lbl && btn && !btn.disabled ? lbl : null
      },
      React.act,
      '点击 triage 按钮后应更新标签为 needs-info 并结束 patch',
    )
    const toggleStateBtn = rootEl.querySelector('[data-testid="detail-toggle-state-btn"]') as MiniElement
    assert.ok(toggleStateBtn && !toggleStateBtn.disabled)
    await React.act(async () => { toggleStateBtn.click(); await flushMicrotasks(8) })
    await waitFor(
      () => {
        const detail = rootEl.querySelector('[data-testid="ticket-detail"]')
        const btn = rootEl.querySelector('[data-testid="detail-toggle-state-btn"]') as MiniElement | null
        return detail && btn && !btn.disabled && (detail.textContent.includes('重开') || detail.textContent.includes('Reopen'))
          ? detail
          : null
      },
      React.act,
      () => `关闭工单后详情页状态与按钮应切换为已关闭/重开；patches=${JSON.stringify(requestLog.filter((r) => r.url.includes('tickets.patch')))} | detailText=${rootEl.querySelector('[data-testid="ticket-detail"]')?.textContent ?? '<none>'}`,
    )
    // 复原状态并退回列表视图
    await React.act(async () => { rootEl.querySelector('[data-testid="detail-toggle-state-btn"]')?.click(); await flushMicrotasks(8) })
    await waitFor(
      () => {
        const btn = rootEl.querySelector('[data-testid="detail-toggle-state-btn"]') as MiniElement | null
        return btn && !btn.disabled && (btn.textContent.includes('关闭') || btn.textContent.includes('Close')) ? btn : null
      },
      React.act,
      '重开工单后按钮应恢复为关闭并结束 patch',
    )
    await React.act(async () => { rootEl.querySelector('[data-testid="detail-triage-ready-for-agent"]')?.click(); await flushMicrotasks(8) })
    await waitFor(
      () => {
        const toggleBtn = rootEl.querySelector('[data-testid="detail-toggle-state-btn"]') as MiniElement | null
        return rootEl.querySelector('[data-testid="detail-label-ready-for-agent"]') && toggleBtn && !toggleBtn.disabled ? toggleBtn : null
      },
      React.act,
      '恢复 ready-for-agent 标签后等待同步完成',
    )
    await React.act(async () => { rootEl.querySelector('[data-testid="detail-back-btn"]')?.click(); await flushMicrotasks(4) })

    // 清除搜索词，确保新建结果直接可见
    await React.act(async () => { rootEl.querySelector('[data-testid="board-clear-filters-btn"]')?.click(); await flushMicrotasks(2) })

    // -----------------------------------------------------------------------
    // 3. 新建工单向导创建 bug 与 issue，不等待后台轮询即时出现并弹出 toast
    // -----------------------------------------------------------------------
    const reqsBeforeCreate = requestLog.length
    await React.act(async () => { rootEl.querySelector('[data-testid="board-open-create-btn"]')?.click(); await flushMicrotasks(2) })
    const createBugBtn = rootEl.querySelector('[data-testid="create-kind-bug"]')
    const createTitleInput = rootEl.querySelector('[data-testid="create-title-input"]')
    const createBodyInput = rootEl.querySelector('[data-testid="create-body-input"]')
    assert.ok(createBugBtn && createTitleInput && createBodyInput)
    await React.act(async () => { createBugBtn.click() })
    await setReactControlValue(createTitleInput, 'Wizard created instant bug', React.act)
    await setReactControlValue(createBodyInput, 'Created from web create wizard', React.act)
    const createSubmit = rootEl.querySelector('[data-testid="create-submit-btn"]') as MiniElement
    assert.ok(createSubmit && !createSubmit.disabled)
    await React.act(async () => { createSubmit.click(); await flushMicrotasks(10) })

    await waitFor(
      () => (findCardByTitle(rootEl, 'Wizard created instant bug') ? rootEl : null),
      React.act,
      '新建缺陷票后无需等待后台轮询应立即出现在列表',
    )
    assert.equal(
      requestLog.slice(reqsBeforeCreate).some((r) => r.bgPoll),
      false,
      '即时合入不得依赖 X-Sidecar-Background-Poll 后台轮询',
    )
    assert.ok(rootEl.querySelector('.ms-toast')?.textContent.includes('Wizard created instant bug'), '创建成功应弹出 toast')

    // 再创建一张普通 issue
    await React.act(async () => { rootEl.querySelector('[data-testid="board-open-create-btn"]')?.click(); await flushMicrotasks(2) })
    await React.act(async () => { rootEl.querySelector('[data-testid="create-kind-issue"]')?.click() })
    await setReactControlValue(rootEl.querySelector('[data-testid="create-title-input"]')!, 'Wizard created normal issue', React.act)
    await React.act(async () => { rootEl.querySelector('[data-testid="create-submit-btn"]')?.click(); await flushMicrotasks(10) })
    await waitFor(
      () => (findCardByTitle(rootEl, 'Wizard created normal issue') ? rootEl : null),
      React.act,
      '新建普通票后应立即出现在列表',
    )

    // -----------------------------------------------------------------------
    // 4. 智能体动作送达（YAML renderPrompt -> send / context / new-session）
    // -----------------------------------------------------------------------
    const actionAuto = rootEl.querySelector(`[data-testid="ticket-action-auto-${readyIssue.key}"]`)
    const actionContext = rootEl.querySelector(`[data-testid="ticket-action-context-${readyIssue.key}"]`)
    const actionNewSession = rootEl.querySelector(`[data-testid="ticket-action-new-session-${readyIssue.key}"]`)
    assert.ok(actionAuto && actionContext && actionNewSession)

    await React.act(async () => { actionAuto.click(); await flushMicrotasks(4) })
    await React.act(async () => { actionContext.click(); await flushMicrotasks(4) })
    await React.act(async () => { actionNewSession.click(); await flushMicrotasks(4) })

    assert.equal(sentMessages.length, 1, 'prefs.sendMode=send 时主动作应调用 sendMessage')
    assert.ok(sentMessages[0].text.includes(readyIssue.key) || sentMessages[0].text.includes('implement'), '发送的提示词应由 YAML renderPrompt 渲染')
    assert.equal(addedContexts.length, 1, '附上下文按钮应调用 addArtifactComment')
    assert.ok(addedContexts[0].label?.includes(`#${readyIssue.key}`))
    assert.equal(startedSessions.length, 1, '新会话按钮应调用 startConversation')
    assert.ok(startedSessions[0].message.startsWith(`[#${readyIssue.key}]`), '新会话首行标题应清晰可读')

    // -----------------------------------------------------------------------
    // 5. 标签配色面板：读取默认色表、修改颜色并保存至 /api/v1/workspace.labelColors.save
    // -----------------------------------------------------------------------
    const reqsBeforeSaveColors = requestLog.length
    await React.act(async () => { rootEl.querySelector('[data-testid="board-open-label-colors-btn"]')?.click(); await flushMicrotasks(8) })
    const bugColorInput = await waitFor(
      () => rootEl.querySelector('[data-testid="label-color-input-bug"]') as MiniInputElement | null,
      React.act,
      '等待标签配色抽屉加载 bug 标签色值输入项',
    )

    await setReactControlValue(bugColorInput, '12ab34', React.act)
    const saveColorsBtn = rootEl.querySelector('[data-testid="label-colors-save-btn"]') as MiniElement
    assert.ok(saveColorsBtn && !saveColorsBtn.disabled, '修改有效六位十六进制色值后保存按钮应可用')
    await React.act(async () => { saveColorsBtn.click(); await flushMicrotasks(10) })

    assert.ok(
      requestLog.slice(reqsBeforeSaveColors).some((r) => r.url.endsWith('/api/v1/workspace.labelColors.save')),
      '应调用 /api/v1/workspace.labelColors.save 保存色值',
    )
    const listedColors = await apiPost<{ rows: Array<{ name: string; color: string }> }>(
      baseUrl,
      webToken,
      '/api/v1/workspace.labelColors.list',
      { cwd: wsA },
    )
    const updatedBugRow = listedColors.rows.find((r) => r.name.toLowerCase() === 'bug')
    assert.equal(updatedBugRow?.color, '12ab34', '修改后的标签颜色应已真实写入磁盘并可通过 list 接口读回')
  })
})
