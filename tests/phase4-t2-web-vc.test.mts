/**
 * tests/phase4-t2-web-vc.test.mts —— 阶段四波次二 #02 端到端集成测试
 *
 * 验证范围：
 *   1. 静态门禁：src/web/features/vc/ 零 JS 几何测量、零 import *.css、零跨层引用、强制消费中央常量 VC_TASK_POLL_INTERVAL_MS；
 *   2. 非 Git 目录空态 + 克隆向导（vc.clone.check -> vc.task.start）+ 400ms 轮询（携带 X-Sidecar-Background-Poll: 1）
 *      + 0x0 隐藏态暂停轮询 + 恢复可见补查 + 终态自动停表与真实 git clone 落盘；
 *   3. 真实临时 git init 仓库完整工作流（首屏 -> 刷新新文件 -> 预览 diff -> 两步签票暂存 -> 两步签票提交
 *      -> 历史检索与撤销预检 -> 分支预检创建与切换 -> 工作树与贮藏 -> 进阶工具诊断）；
 *   4. 并发切换工作区时旧仓晚到首屏响应被 switchEpoch 丢弃，保证零串台。
 */

import * as assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { transformSync } from 'esbuild'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const VC_WEB_DIR = path.join(REPO_ROOT, 'src', 'web', 'features', 'vc')
const WEB_TOKEN = 'test-web-sidecar-token-phase4-t2'

// 安装轻量 ESM 钩子，使测试能直接通过 Node 24 加载 src/web/*.tsx 源码
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.endsWith('.js') &&
      (specifier.startsWith('./') || specifier.startsWith('../') || specifier.startsWith('file:')) &&
      context.parentURL
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL))
      const target = specifier.startsWith('file:')
        ? fileURLToPath(specifier)
        : path.resolve(parentDir, specifier)
      if (!target.includes(`${path.sep}node_modules${path.sep}`)) {
        const tsxCandidate = target.slice(0, -'.js'.length) + '.tsx'
        if (fsSync.existsSync(tsxCandidate)) {
          return { url: pathToFileURL(tsxCandidate).href, shortCircuit: true }
        }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.tsx')) {
      const filePath = fileURLToPath(url)
      const source = fsSync.readFileSync(filePath, 'utf8')
      const transformed = transformSync(source, {
        loader: 'tsx',
        jsx: 'automatic',
        format: 'esm',
        target: 'node22',
        sourcefile: filePath,
      })
      return { format: 'module', source: transformed.code, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

// ---------------------------------------------------------------------------
// 轻量 DOM 夹具（供 React 19 createRoot 在零浏览器下真渲染）
// ---------------------------------------------------------------------------

class MiniEvent {
  readonly type: string
  readonly bubbles: boolean
  readonly cancelable: boolean
  defaultPrevented = false
  propagationStopped = false
  immediateStopped = false
  target: unknown = null
  currentTarget: unknown = null

  constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean } = {}) {
    this.type = type
    this.bubbles = Boolean(init.bubbles)
    this.cancelable = Boolean(init.cancelable)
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
}

class MiniKeyboardEvent extends MiniEvent {
  readonly key: string
  readonly code: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean

  constructor(type: string, init: Record<string, unknown> = {}) {
    super(type, { bubbles: init.bubbles !== false, cancelable: init.cancelable !== false })
    this.key = String(init.key ?? '')
    this.code = String(init.code ?? '')
    this.ctrlKey = Boolean(init.ctrlKey)
    this.metaKey = Boolean(init.metaKey)
    this.altKey = Boolean(init.altKey)
    this.shiftKey = Boolean(init.shiftKey)
  }

  getModifierState(): boolean {
    return false
  }
}

class MiniStyle {
  private readonly props = new Map<string, string>()
  private readonly onChange: () => void

  constructor(onChange: () => void) {
    this.onChange = onChange
    return new Proxy(this, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && !(prop in target)) {
          return target.getPropertyValue(prop)
        }
        return Reflect.get(target, prop, receiver)
      },
      set(target, prop, val, receiver) {
        if (typeof prop === 'string' && !(prop in target)) {
          target.setProperty(prop, val == null ? '' : String(val))
          return true
        }
        return Reflect.set(target, prop, val, receiver)
      },
    })
  }

  get cssText(): string {
    return Array.from(this.props.entries())
      .map(([k, v]) => `${k}: ${v}`)
      .join('; ')
  }

  set cssText(val: string) {
    this.props.clear()
    for (const part of String(val ?? '').split(';')) {
      const idx = part.indexOf(':')
      if (idx > 0) {
        const k = part.slice(0, idx).trim()
        const v = part.slice(idx + 1).trim()
        if (k && v) this.props.set(k, v)
      }
    }
    this.onChange()
  }

  setProperty(name: string, val: string): void {
    const key = String(name)
    if (val === '') this.props.delete(key)
    else this.props.set(key, String(val))
    this.onChange()
  }

  getPropertyValue(name: string): string {
    return this.props.get(String(name)) ?? ''
  }

  removeProperty(name: string): string {
    const old = this.getPropertyValue(name)
    this.props.delete(String(name))
    this.onChange()
    return old
  }
}

class MiniNode {
  readonly nodeType: number
  readonly nodeName: string
  ownerDocument: MiniDocument | null
  parentNode: MiniNode | null = null
  childNodes: MiniNode[] = []
  private readonly listeners = new Map<string, Array<{ fn: (e: MiniEvent) => void; capture: boolean }>>()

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
    while (cur) {
      chain.push(cur)
      cur = cur.parentNode
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      if (event.propagationStopped) break
      const node = chain[i]
      event.currentTarget = node
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (entry.capture) {
          entry.fn.call(node, event)
          if (event.immediateStopped) break
        }
      }
    }
    for (let i = 0; i < chain.length; i++) {
      if (event.propagationStopped) break
      if (i > 0 && !event.bubbles) break
      const node = chain[i]
      event.currentTarget = node
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (!entry.capture) {
          entry.fn.call(node, event)
          if (event.immediateStopped) break
        }
      }
    }
    return !event.defaultPrevented
  }
}

class MiniText extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) {
    super(3, '#text', doc)
    this.data = String(data)
  }
  get nodeValue(): string {
    return this.data
  }
  set nodeValue(v: string) {
    this.data = String(v)
  }
}

class MiniComment extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) {
    super(8, '#comment', doc)
    this.data = String(data)
  }
}

class MiniDocumentFragment extends MiniNode {
  constructor(doc: MiniDocument) {
    super(11, '#document-fragment', doc)
  }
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
  const parts = selector.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return false
  if (!matchesSimpleSelector(el, parts[parts.length - 1])) return false
  let cur = el.parentElement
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
  tabIndex = -1

  constructor(tagName: string, doc: MiniDocument) {
    super(1, tagName.toUpperCase(), doc)
    this.tagName = tagName.toUpperCase()
    this.style = new MiniStyle(() => {
      if (!this.syncingStyle) {
        const txt = this.style.cssText
        if (txt) this.attributes.set('style', txt)
        else this.attributes.delete('style')
        this.ownerDocument?._notifyAttributeMutation(this, 'style')
      }
    })
  }

  get id(): string {
    return this.getAttribute('id') ?? ''
  }
  set id(v: string) {
    if (v) this.setAttribute('id', v)
    else this.removeAttribute('id')
  }

  get className(): string {
    return this.getAttribute('class') ?? ''
  }
  set className(v: string) {
    if (v) this.setAttribute('class', v)
    else this.removeAttribute('class')
  }

  get disabled(): boolean {
    return this.hasAttribute('disabled')
  }
  set disabled(v: boolean) {
    if (v) this.setAttribute('disabled', '')
    else this.removeAttribute('disabled')
  }

  get hidden(): boolean {
    return this.hasAttribute('hidden')
  }
  set hidden(v: boolean) {
    if (v) this.setAttribute('hidden', '')
    else this.removeAttribute('hidden')
  }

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

  getAttribute(name: string): string | null {
    return this.attributes.get(String(name).toLowerCase()) ?? null
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(String(name).toLowerCase())
  }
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
  get innerHTML(): string {
    return this.textContent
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
    if (this.disabled) return
    const ev = new MiniEvent('click', { bubbles: true, cancelable: true })
    this.dispatchEvent(ev)
    if (
      !ev.defaultPrevented &&
      this.tagName === 'BUTTON' &&
      (this.getAttribute('type') || 'submit').toLowerCase() === 'submit'
    ) {
      let cur: MiniElement | null = this.parentElement
      while (cur && cur.tagName !== 'FORM') cur = cur.parentElement
      if (cur) {
        cur.dispatchEvent(new MiniEvent('submit', { bubbles: true, cancelable: true }))
      }
    }
  }

  focus(): void {}
  blur(): void {}
}

class MiniInputElement extends MiniElement {
  private _value = ''
  private _checked = false
  readOnly = false
  get value(): string {
    return this._value
  }
  set value(v: string) {
    this._value = v == null ? '' : String(v)
  }
  get checked(): boolean {
    return this._checked
  }
  set checked(v: boolean) {
    this._checked = Boolean(v)
  }
  get type(): string {
    return this.getAttribute('type') || 'text'
  }
  set type(v: string) {
    this.setAttribute('type', v)
  }
  override click(): void {
    if (this.disabled) return
    if (this.type === 'checkbox' || this.type === 'radio') {
      this._checked = !this._checked
    }
    super.click()
  }
}

class MiniTextAreaElement extends MiniElement {
  private _value = ''
  readOnly = false
  get value(): string {
    return this._value
  }
  set value(v: string) {
    this._value = v == null ? '' : String(v)
  }
}

class MiniSelectElement extends MiniElement {
  private _value = ''
  get options(): MiniElement[] {
    return this.querySelectorAll('option')
  }
  get value(): string {
    if (this._value) return this._value
    const selected = this.options.find((o) => o.hasAttribute('selected'))
    const first = selected ?? this.options[0]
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
  get value(): string {
    return this._value ?? this.getAttribute('value') ?? this.textContent
  }
  set value(v: string) {
    this._value = String(v)
    this.setAttribute('value', String(v))
  }
  get selected(): boolean {
    return this.hasAttribute('selected')
  }
  set selected(v: boolean) {
    if (v) this.setAttribute('selected', 'selected')
    else this.removeAttribute('selected')
  }
}

class MiniMutationObserver {
  private readonly cb: (records: Array<{ type: string; attributeName: string; target: unknown }>) => void
  private target: MiniNode | null = null
  private attrFilter: Set<string> | null = null
  private queued = false
  private records: Array<{ type: string; attributeName: string; target: unknown }> = []

  constructor(cb: (records: Array<{ type: string; attributeName: string; target: unknown }>) => void) {
    this.cb = cb
  }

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

class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement
  readonly head: MiniElement
  readonly body: MiniElement
  readonly defaultView: MiniWindow
  hidden = false
  readyState = 'complete'
  oninput: unknown = null
  onchange: unknown = null
  onsubmit: unknown = null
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

  get activeElement(): MiniElement | null {
    return this.body
  }
  get visibilityState(): 'visible' | 'hidden' {
    return this.hidden ? 'hidden' : 'visible'
  }

  createElement(tag: string): MiniElement {
    const lower = String(tag).toLowerCase()
    if (lower === 'input') return new MiniInputElement(lower, this)
    if (lower === 'textarea') return new MiniTextAreaElement(lower, this)
    if (lower === 'select') return new MiniSelectElement(lower, this)
    if (lower === 'option') return new MiniOptionElement(lower, this)
    return new MiniElement(lower, this)
  }

  createElementNS(_ns: string, tag: string): MiniElement {
    return this.createElement(tag)
  }
  createTextNode(data: string): MiniText {
    return new MiniText(data, this)
  }
  createComment(data: string): MiniComment {
    return new MiniComment(data, this)
  }
  createDocumentFragment(): MiniDocumentFragment {
    return new MiniDocumentFragment(this)
  }
  getElementById(id: string): MiniElement | null {
    return this.documentElement.querySelector(`#${id}`)
  }
  querySelector(selector: string): MiniElement | null {
    return this.documentElement.querySelector(selector)
  }
  querySelectorAll(selector: string): MiniElement[] {
    return this.documentElement.querySelectorAll(selector)
  }

  _registerObserver(obs: MiniMutationObserver): void {
    this.observers.add(obs)
  }
  _unregisterObserver(obs: MiniMutationObserver): void {
    this.observers.delete(obs)
  }
  _notifyAttributeMutation(target: MiniElement, attrName: string): void {
    for (const obs of this.observers) obs._enqueueIfMatches(target, attrName)
  }
}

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

  dispatchEvent(event: MiniEvent): boolean {
    event.target = this
    event.currentTarget = this
    for (const entry of [...(this._listeners.get(event.type) ?? [])]) {
      entry.fn.call(this, event)
      if (event.immediateStopped) break
    }
    return !event.defaultPrevented
  }

  open = () => null
  matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  getComputedStyle = (el: MiniElement) => ({
    getPropertyValue: (prop: string) => el.style.getPropertyValue(prop) || '',
    get color() {
      return el.style.getPropertyValue('color') || ''
    },
  })
}

function installGlobalDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const keys = [
    'window',
    'document',
    'Node',
    'Element',
    'HTMLElement',
    'SVGElement',
    'HTMLIFrameElement',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'HTMLSelectElement',
    'HTMLOptionElement',
    'Event',
    'KeyboardEvent',
    'MutationObserver',
    'ResizeObserver',
    'getComputedStyle',
    'IS_REACT_ACT_ENVIRONMENT',
    'localStorage',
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
    getItem() {
      throw new Error('localStorage is disabled')
    },
    setItem() {
      throw new Error('localStorage is disabled')
    },
    removeItem() {
      throw new Error('localStorage is disabled')
    },
    clear() {
      throw new Error('localStorage is disabled')
    },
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
    const proto =
      el instanceof MiniTextAreaElement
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
  maxWaitMs = 8000,
): Promise<T> {
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline) {
    let val: T | null | false | undefined
    await ReactAct(async () => {
      await flushMicrotasks(4)
      val = check()
    })
    if (val) return val
    await new Promise((r) => setTimeout(r, 20))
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

function runGitCli(cwd: string, args: string[]): string {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    },
  })
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} 失败 (exit=${res.status}): ${res.stderr || res.stdout}`)
  }
  return (res.stdout || '').trim()
}

async function initGitRepo(repoDir: string, branch = 'main', initialMsg = 'chore: initial commit'): Promise<void> {
  await fsp.mkdir(repoDir, { recursive: true })
  runGitCli(repoDir, ['init', '-b', branch])
  runGitCli(repoDir, ['config', 'user.name', 'Phase4 T2 Tester'])
  runGitCli(repoDir, ['config', 'user.email', 'phase4-t2@example.com'])
  await fsp.writeFile(path.join(repoDir, 'README.md'), `# ${path.basename(repoDir)}\nhello vc\n`, 'utf8')
  runGitCli(repoDir, ['add', 'README.md'])
  runGitCli(repoDir, ['commit', '-m', initialMsg])
}

// ---------------------------------------------------------------------------
// 装载 React 19、Web 壳层接口、VcFeature 与真实 Sidecar HTTP 服务端组件
// ---------------------------------------------------------------------------

const restoreBootstrapDom = installGlobalDom(new MiniWindow(420, 800))
const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
restoreBootstrapDom()

const webMod = await import('../src/web/index.js')
const vcFeatureMod = await import('../src/web/features/vc/index.js')
const { VC_TASK_POLL_INTERVAL_MS } = await import('../src/shared/time-config/src/values.js')
const { createSidecarAssembly } = await import('../src/server/assembly.js')
const { createSidecarServices } = await import('../src/server/services/index.js')
const { createWebRouteHandler } = await import('../src/server/http/web-routes.js')

interface ObservedHttpCall {
  readonly path: string
  readonly body: Record<string, unknown>
  readonly backgroundPollHeader: string | undefined
}

async function createRealHttpEnv() {
  const rootDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p4-t2-web-vc-'))
  const pluginRoot = path.join(rootDir, 'plugin-root')
  const dataDir = path.join(rootDir, 'plugin-data')
  const homeDir = path.join(rootDir, 'home')
  const nonGitDir = path.join(rootDir, 'empty-non-git')
  const seedRepoDir = path.join(rootDir, 'seed-repo')
  const bareRepoDir = path.join(rootDir, 'upstream-bare.git')
  const mainRepoDir = path.join(rootDir, 'main-repo')
  const alphaRepoDir = path.join(rootDir, 'alpha-repo')
  const betaRepoDir = path.join(rootDir, 'beta-repo')

  await fsp.mkdir(path.join(pluginRoot, 'skills', 'wayfinder'), { recursive: true })
  await fsp.writeFile(
    path.join(pluginRoot, 'plugin.json'),
    JSON.stringify({ name: 'mattpocock-skills-deck', version: '2.0.0-p4-t2' }),
    'utf8',
  )
  await fsp.writeFile(path.join(pluginRoot, 'skills', 'wayfinder', 'SKILL.md'), '# wayfinder\n', 'utf8')
  await fsp.mkdir(dataDir, { recursive: true })
  await fsp.mkdir(homeDir, { recursive: true })
  await fsp.mkdir(nonGitDir, { recursive: true })

  await initGitRepo(seedRepoDir, 'main', 'chore: seed upstream bare')
  runGitCli(rootDir, ['clone', '--bare', seedRepoDir, bareRepoDir])
  await initGitRepo(mainRepoDir, 'main', 'chore: main repo init')
  await initGitRepo(alphaRepoDir, 'alpha-branch', 'chore: alpha unique init')
  await initGitRepo(betaRepoDir, 'beta-branch', 'chore: beta unique init')

  const assembly = await createSidecarAssembly({
    pluginRoot,
    dataDir,
    homeDir,
    pluginVersion: '2.0.0-p4-t2',
    stderrWrite: () => {},
  })
  const services = createSidecarServices(assembly)
  const handleWeb = createWebRouteHandler(services, { webToken: WEB_TOKEN })

  const observedCalls: ObservedHttpCall[] = []
  let holdTaskInRunningForTest = false
  let delayFirstScreenGate: { cwd: string; promise: Promise<void>; release: () => void } | null = null

  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = (req.url || '/').split('?')[0]
      const chunks: Buffer[] = []
      await new Promise<void>((resolve, reject) => {
        req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
        req.on('end', () => resolve())
        req.on('error', reject)
      })
      const rawBody = Buffer.concat(chunks).toString('utf8')
      let parsedBody: Record<string, unknown> = {}
      if (rawBody.trim()) {
        try {
          parsedBody = JSON.parse(rawBody) as Record<string, unknown>
        } catch {
          parsedBody = {}
        }
      }
      observedCalls.push({
        path: urlPath,
        body: parsedBody,
        backgroundPollHeader:
          typeof req.headers['x-sidecar-background-poll'] === 'string'
            ? req.headers['x-sidecar-background-poll']
            : undefined,
      })

      if (delayFirstScreenGate && urlPath === '/api/v1/vc.firstScreen' && parsedBody.cwd === delayFirstScreenGate.cwd) {
        await delayFirstScreenGate.promise
      }

      // 重新打包可读流给 createWebRouteHandler，以完整保留真实 HTTP 解析链
      const replayReq = Object.assign(
        (async function* () {
          if (chunks.length > 0) yield Buffer.concat(chunks)
        })(),
        {
          method: req.method,
          url: req.url,
          headers: req.headers,
          socket: req.socket,
        },
      ) as unknown as http.IncomingMessage

      // 若测试要求短时保持任务处于 running，截获响应 JSON 后改写任务 status 为 running，确保跨过 400ms 轮询与 0x0 暂停观察窗口
      if (holdTaskInRunningForTest && urlPath === '/api/v1/vc.task.query') {
        const origEnd = res.end.bind(res)
        const origWriteHead = res.writeHead.bind(res)
        let statusCode = 200
        let headersObj: http.OutgoingHttpHeaders = {}
        res.writeHead = ((code: number, headers?: unknown) => {
          statusCode = code
          if (headers && typeof headers === 'object') headersObj = headers as http.OutgoingHttpHeaders
          return res
        }) as typeof res.writeHead
        res.end = ((chunk?: unknown) => {
          const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : typeof chunk === 'string' ? chunk : '{}'
          try {
            const payload = JSON.parse(text) as {
              ok?: boolean
              data?: { tasks?: Array<Record<string, unknown>>; task?: Record<string, unknown> }
            }
            if (payload?.data?.tasks && Array.isArray(payload.data.tasks)) {
              for (const t of payload.data.tasks) {
                t.status = 'running'
                t.state = 'running'
                t.message = 'Cloning repository objects (holding for poll test)...'
              }
            }
            if (payload?.data?.task) {
              payload.data.task.status = 'running'
              payload.data.task.state = 'running'
            }
            const nextBuf = Buffer.from(JSON.stringify(payload), 'utf8')
            origWriteHead(statusCode, { ...headersObj, 'content-length': String(nextBuf.length) })
            return origEnd(nextBuf)
          } catch {
            origWriteHead(statusCode, headersObj)
            return origEnd(chunk as string)
          }
        }) as typeof res.end
      }

      if (await handleWeb(replayReq, res)) return
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'Not Found' } }))
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, error: String(err) }))
      }
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    rootDir,
    nonGitDir,
    bareRepoDir,
    mainRepoDir,
    alphaRepoDir,
    betaRepoDir,
    observedCalls,
    setHoldTaskInRunning: (v: boolean) => {
      holdTaskInRunningForTest = v
    },
    setDelayFirstScreenGate: (gate: { cwd: string; promise: Promise<void>; release: () => void } | null) => {
      delayFirstScreenGate = gate
    },
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await assembly.dispose()
      await fsp.rm(rootDir, { recursive: true, force: true }).catch(() => {})
    },
  }
}

describe('阶段四 #02：原生 Git 版本管理前端全功能视图与 400ms 轮询', () => {
  it('静态门禁：零几何测量循环、零 CSS 导入、零跨层引用且严格消费 VC_TASK_POLL_INTERVAL_MS', () => {
    const files = listAllSourceFiles(VC_WEB_DIR)
    assert.ok(files.length >= 10, `vc 目录下应拆分完整子模块，实得 ${files.length}`)

    let referencesPollConstant = false

    for (const abs of files) {
      const rel = path.relative(REPO_ROOT, abs).replace(/\\/g, '/')
      const src = fsSync.readFileSync(abs, 'utf8')
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')

      assert.equal(/\bgetBoundingClientRect\b/.test(codeOnly), false, `${rel} 禁止调用 getBoundingClientRect`)
      assert.equal(/\boffsetHeight\b/.test(codeOnly), false, `${rel} 禁止读取 offsetHeight`)
      assert.equal(/\boffsetWidth\b/.test(codeOnly), false, `${rel} 禁止读取 offsetWidth`)
      assert.equal(/\bclientWidth\b/.test(codeOnly), false, `${rel} 禁止读取 clientWidth`)
      assert.equal(/\bclientHeight\b/.test(codeOnly), false, `${rel} 禁止读取 clientHeight`)
      assert.equal(/\.style\.height\s*=/.test(codeOnly), false, `${rel} 禁止写入 style.height`)
      assert.equal(/\.style\.width\s*=/.test(codeOnly), false, `${rel} 禁止写入 style.width`)
      assert.equal(/import\s+[^;]*\.css['"]/.test(codeOnly), false, `${rel} 禁止导入 *.css`)
      assert.equal(/src\/client\//.test(codeOnly), false, `${rel} 禁止引用 src/client/`)
      assert.equal(/src\/server\//.test(codeOnly), false, `${rel} 禁止引用 src/server/`)
      assert.equal(/src\/host\//.test(codeOnly), false, `${rel} 禁止引用 src/host/`)
      assert.equal(/from\s+['"]node:/.test(codeOnly), false, `${rel} 禁止引入 node:*`)
      assert.equal(/setInterval\([^,]+,\s*400\b/.test(codeOnly), false, `${rel} 禁止硬编码 400ms 轮询间隔`)

      if (codeOnly.includes('VC_TASK_POLL_INTERVAL_MS')) {
        referencesPollConstant = true
      }
    }

    assert.equal(referencesPollConstant, true, 'useVcController.ts 必须直接消费中央常量 VC_TASK_POLL_INTERVAL_MS')
    assert.equal(VC_TASK_POLL_INTERVAL_MS, 400)
    assert.equal(typeof vcFeatureMod.VcFeature, 'function', '应具名导出 VcFeature')
    assert.equal(vcFeatureMod.default, vcFeatureMod.VcFeature, '应默认导出 VcFeature')
  })

  it(
    '非 Git 目录克隆向导 + 400ms 长任务轮询 (X-Sidecar-Background-Poll: 1) + 0x0 隐藏态暂停与恢复终态',
    { timeout: 30_000 },
    async (t) => {
      const env = await createRealHttpEnv()
      const win = new MiniWindow(420, 800)
      const restoreDom = installGlobalDom(win)
      let root: ReturnType<typeof ReactDOMClient.createRoot> | null = null

      const fetchImpl: typeof globalThis.fetch = async (input, init) => {
        const target =
          typeof input === 'string' && input.startsWith('/') ? `${env.baseUrl}${input}` : String(input)
        const hdrs = new Headers(init?.headers || {})
        hdrs.set('X-Sidecar-Token', WEB_TOKEN)
        return await globalThis.fetch(target, { ...init, headers: hdrs })
      }

      const store = webMod.createClientStore({ initialTab: 'vc' })
      const api = webMod.createWebApiClient({ fetchImpl, baseUrl: env.baseUrl })
      const host = webMod.createSidecarHostBridge({
        sidecarApi: { getWorkspaceUris: async () => [env.nonGitDir] },
      })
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

      t.after(async () => {
        sync.stop()
        api.dispose()
        host.dispose()
        if (root) {
          await React.act(async () => {
            root?.unmount()
            await flushMicrotasks(8)
          })
        }
        restoreDom()
        await env.close()
      })

      function Harness() {
        const view = webMod.useClientStore(store, (s) => s.view)
        const translator = React.useMemo(() => webMod.createTranslator(view.prefs.locale), [view.prefs.locale])
        return React.createElement(vcFeatureMod.VcFeature, {
          store,
          api,
          host,
          sync,
          locale: translator.locale,
          tr: translator.tr,
          renderPrompt: translator.renderPrompt,
          activeCwd: view.activeCwd,
          flashToast: () => {},
          deliverPrompt: async () => ({ ok: true, via: 'message' }),
          navigateTab: (tab) => store.setActiveTab(tab),
        })
      }

      const rootEl = win.document.createElement('div')
      win.document.body.appendChild(rootEl)
      root = ReactDOMClient.createRoot(rootEl as unknown as HTMLElement)

      await React.act(async () => {
        root!.render(React.createElement(Harness))
        await sync.start()
        await flushMicrotasks(8)
      })

      await waitFor(
        () => rootEl.querySelector('[data-testid="vc-clone-wizard"]'),
        React.act,
        '非 Git 目录应渲染克隆向导空态',
      )

      const urlInput = rootEl.querySelector('[data-testid="vc-clone-url-input"]') as MiniInputElement
      const dirInput = rootEl.querySelector('[data-testid="vc-clone-dir-input"]') as MiniInputElement
      const submitBtn = rootEl.querySelector('[data-testid="vc-clone-submit-btn"]')!

      await setReactControlValue(urlInput, env.bareRepoDir, React.act)
      await setReactControlValue(dirInput, 'cloned-demo', React.act)

      env.setHoldTaskInRunning(true)

      await React.act(async () => {
        submitBtn.click()
        await flushMicrotasks(8)
      })

      // 确认调用了预检 vc.clone.check 与任务启动 vc.task.start
      await waitFor(
        () =>
          env.observedCalls.some((c) => c.path === '/api/v1/vc.clone.check') &&
          env.observedCalls.some((c) => c.path === '/api/v1/vc.task.start') &&
          rootEl.querySelector('[data-testid="vc-task-bar"]'),
        React.act,
        () =>
          `克隆向导应走 vc.clone.check + vc.task.start 并弹出底部进度条; calls=${JSON.stringify(env.observedCalls.map((c) => c.path))}; err=${rootEl.querySelector('[data-testid="vc-clone-error"]')?.textContent ?? ''}; url=${urlInput.value}; dir=${dirInput.value}`,
      )

      // 等待至少一次 400ms 轮询真实发往服务端，并核对 X-Sidecar-Background-Poll: 1
      await waitFor(
        () => {
          const poll = env.observedCalls.find((c) => c.path === '/api/v1/vc.task.query')
          return poll && poll.backgroundPollHeader === '1' ? poll : null
        },
        React.act,
        '长任务轮询应携带 X-Sidecar-Background-Poll: 1 请求 /api/v1/vc.task.query',
        3000,
      )

      // 模拟侧栏折叠为 0x0 隐藏态，验证轮询立即停止发送
      await React.act(async () => {
        win.innerWidth = 0
        win.innerHeight = 0
        win.dispatchEvent(new MiniEvent('resize'))
        await flushMicrotasks(4)
      })

      const pollCountBeforeHide = env.observedCalls.filter((c) => c.path === '/api/v1/vc.task.query').length
      await new Promise((r) => setTimeout(r, VC_TASK_POLL_INTERVAL_MS * 2 + 120))
      const pollCountAfterHide = env.observedCalls.filter((c) => c.path === '/api/v1/vc.task.query').length
      assert.equal(
        pollCountAfterHide,
        pollCountBeforeHide,
        `0x0 隐藏态期间禁止发送任何 vc.task.query 轮询，隐藏前=${pollCountBeforeHide}，隐藏后=${pollCountAfterHide}`,
      )
      assert.ok(rootEl.querySelector('[data-testid="vc-task-paused-badge"]'), '隐藏态应显示已暂停轮询徽章')

      // 取消运行态保持并恢复窗口尺寸，验证立即补查并停留在终态不再轮询
      env.setHoldTaskInRunning(false)
      await React.act(async () => {
        win.innerWidth = 420
        win.innerHeight = 800
        win.dispatchEvent(new MiniEvent('resize'))
        await flushMicrotasks(8)
      })

      await waitFor(
        () => {
          const status = rootEl.querySelector('[data-testid="vc-task-status"]')?.textContent?.trim().toLowerCase()
          return status === 'succeeded' || status === 'done' || status === 'completed' ? status : null
        },
        React.act,
        '恢复可见性后应补查并接收克隆终态',
        6000,
      )

      const pollCountAtTerminal = env.observedCalls.filter((c) => c.path === '/api/v1/vc.task.query').length
      await new Promise((r) => setTimeout(r, VC_TASK_POLL_INTERVAL_MS * 2 + 100))
      const pollCountLongAfterTerminal = env.observedCalls.filter((c) => c.path === '/api/v1/vc.task.query').length
      assert.equal(pollCountLongAfterTerminal, pollCountAtTerminal, '任务进入终态后必须彻底停止轮询')

      // 确认克隆产物的确在真实磁盘上落盘成功
      assert.equal(fsSync.existsSync(path.join(env.nonGitDir, 'cloned-demo', 'README.md')), true)
    },
  )

  it(
    '真实仓库全流程：状态横幅 -> 新增未跟踪文件 -> Diff -> 签票暂存 -> 签票提交 -> 历史 -> 切换新建分支 -> 工作树与工具',
    { timeout: 30_000 },
    async (t) => {
      const env = await createRealHttpEnv()
      const win = new MiniWindow(380, 760)
      const restoreDom = installGlobalDom(win)
      let root: ReturnType<typeof ReactDOMClient.createRoot> | null = null

      const fetchImpl: typeof globalThis.fetch = async (input, init) => {
        const target =
          typeof input === 'string' && input.startsWith('/') ? `${env.baseUrl}${input}` : String(input)
        const hdrs = new Headers(init?.headers || {})
        hdrs.set('X-Sidecar-Token', WEB_TOKEN)
        return await globalThis.fetch(target, { ...init, headers: hdrs })
      }

      const store = webMod.createClientStore({ initialTab: 'vc' })
      const api = webMod.createWebApiClient({ fetchImpl, baseUrl: env.baseUrl })
      const host = webMod.createSidecarHostBridge({
        sidecarApi: { getWorkspaceUris: async () => [env.mainRepoDir] },
      })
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

      t.after(async () => {
        sync.stop()
        api.dispose()
        host.dispose()
        if (root) {
          await React.act(async () => {
            root?.unmount()
            await flushMicrotasks(8)
          })
        }
        restoreDom()
        await env.close()
      })

      function Harness() {
        const view = webMod.useClientStore(store, (s) => s.view)
        const translator = React.useMemo(() => webMod.createTranslator(view.prefs.locale), [view.prefs.locale])
        return React.createElement(vcFeatureMod.VcFeature, {
          store,
          api,
          host,
          sync,
          locale: translator.locale,
          tr: translator.tr,
          renderPrompt: translator.renderPrompt,
          activeCwd: view.activeCwd,
          flashToast: () => {},
          deliverPrompt: async () => ({ ok: true, via: 'message' }),
          navigateTab: (tab) => store.setActiveTab(tab),
        })
      }

      const rootEl = win.document.createElement('div')
      win.document.body.appendChild(rootEl)
      root = ReactDOMClient.createRoot(rootEl as unknown as HTMLElement)

      await React.act(async () => {
        root!.render(React.createElement(Harness))
        await sync.start()
        await flushMicrotasks(8)
      })

      await waitFor(
        () => {
          const branchBadge = rootEl.querySelector('[data-testid="vc-current-branch"]')
          return branchBadge && branchBadge.textContent.includes('main') ? branchBadge : null
        },
        React.act,
        '首屏状态横幅应渲染当前 main 分支',
      )

      // 1) 在磁盘修改已跟踪 README.md 并新建未跟踪文件 notes.txt，点击刷新后出现并预览 Diff
      await fsp.writeFile(path.join(env.mainRepoDir, 'README.md'), '# main-repo\nhello vc\nline beta\n', 'utf8')
      await fsp.writeFile(path.join(env.mainRepoDir, 'notes.txt'), 'line alpha\n', 'utf8')
      const refreshBtn = rootEl.querySelector('[data-testid="vc-refresh-btn"]')!
      await React.act(async () => {
        refreshBtn.click()
        await flushMicrotasks(8)
      })

      const readmeDiffBtn = await waitFor(
        () => rootEl.querySelector('[data-testid="vc-diff-btn-unstaged-README.md"]'),
        React.act,
        '刷新后未暂存区域应列出 README.md',
      )
      await waitFor(
        () => rootEl.querySelector('[data-testid="vc-diff-btn-untracked-notes.txt"]'),
        React.act,
        '刷新后未跟踪区域应列出 notes.txt',
      )

      await React.act(async () => {
        readmeDiffBtn.click()
        await flushMicrotasks(8)
      })

      await waitFor(
        () => {
          const diffContent = rootEl.querySelector('[data-testid="vc-diff-content"]')
          return diffContent && diffContent.textContent.includes('line beta') ? diffContent : null
        },
        React.act,
        () => `点击文件应加载 /api/v1/vc.diff 并渲染差异行; panel=${rootEl.querySelector('[data-testid="vc-diff-panel"]')?.textContent ?? ''}`,
      )

      // 2) 点击全量暂存：严格验证走 vc.changes.check -> vc.changes.write，且 README.md 与 notes.txt 均进入 staged 列表
      const stageAllBtn = rootEl.querySelector('[data-testid="vc-stage-all-btn"]')!
      await React.act(async () => {
        stageAllBtn.click()
        await flushMicrotasks(10)
      })

      await waitFor(
        () =>
          rootEl.querySelector('[data-testid="vc-unstage-btn-notes.txt"]') &&
          rootEl.querySelector('[data-testid="vc-unstage-btn-README.md"]'),
        React.act,
        '暂存后 notes.txt 与 README.md 应移入已暂存区域',
      )
      assert.ok(env.observedCalls.some((c) => c.path === '/api/v1/vc.changes.check' && c.body.op === 'stage-all'))
      assert.ok(env.observedCalls.some((c) => c.path === '/api/v1/vc.changes.write' && c.body.op === 'stage-all'))

      // 3) 填写提交说明并提交：验证 vc.write.check -> vc.commit 且真实 git log 生效
      const msgInput = rootEl.querySelector('[data-testid="vc-commit-message-input"]') as MiniTextAreaElement
      await setReactControlValue(msgInput, 'feat: add notes via web vc', React.act)
      const commitBtn = rootEl.querySelector('[data-testid="vc-commit-submit-btn"]')!
      await React.act(async () => {
        commitBtn.click()
        await flushMicrotasks(10)
      })

      await waitFor(
        () => {
          const statusSummary = rootEl.querySelector('[data-testid="vc-counts-summary"]')
          const hasStaged = rootEl.querySelector('[data-testid="vc-unstage-btn-notes.txt"]')
          return statusSummary && !hasStaged && runGitCli(env.mainRepoDir, ['log', '-1', '--pretty=%s']) === 'feat: add notes via web vc'
            ? statusSummary
            : null
        },
        React.act,
        '提交成功后工作区应清零并写入真实 Git 提交记录',
      )
      assert.ok(env.observedCalls.some((c) => c.path === '/api/v1/vc.write.check' && c.body.op === 'commit'))
      assert.ok(env.observedCalls.some((c) => c.path === '/api/v1/vc.commit'))

      // 4) 切到「历史」：看到新提交并触发 Revert 安全预检
      await React.act(async () => {
        rootEl.querySelector('[data-testid="vc-subtab-history"]')!.click()
        await flushMicrotasks(6)
      })

      await waitFor(
        () => {
          const histList = rootEl.querySelector('[data-testid="vc-history-list"]')
          return histList && histList.textContent.includes('feat: add notes via web vc') ? histList : null
        },
        React.act,
        '历史视图应展示新提交 feat: add notes via web vc',
      )

      const headShort = runGitCli(env.mainRepoDir, ['rev-parse', '--short=7', 'HEAD'])
      const revertPrecheckBtn = await waitFor(
        () => {
          const btn = rootEl.querySelector(`[data-testid="vc-revert-btn-${headShort}"]`)
          return btn && !btn.disabled ? btn : null
        },
        React.act,
        `应渲染且可点击提交 ${headShort} 的 Revert 预检按钮`,
      )
      await React.act(async () => {
        revertPrecheckBtn.click()
        await flushMicrotasks(8)
      })
      await waitFor(
        () => rootEl.querySelector('[data-testid="vc-confirm-card"]'),
        React.act,
        () =>
          `点击 Revert 应先经过 vc.undo.check 展示影响预检确认卡片; err=${rootEl.querySelector('[data-testid="vc-banner-error"]')?.textContent ?? ''}; calls=${JSON.stringify(env.observedCalls.slice(-5).map((c) => c.path))}`,
      )
      await React.act(async () => {
        rootEl.querySelector('[data-testid="vc-confirm-cancel-btn"]')!.click()
        await flushMicrotasks(2)
      })

      // 5) 切到「分支」：经预检签票创建并切换新分支 feat/web-vc，随后切回 main 覆盖 switch 动作
      await React.act(async () => {
        rootEl.querySelector('[data-testid="vc-subtab-branches"]')!.click()
        await flushMicrotasks(8)
      })
      await waitFor(
        () => rootEl.querySelector('[data-testid="vc-branch-list"]'),
        React.act,
        '分支子视图应加载本地分支列表',
      )

      const branchInput = rootEl.querySelector('[data-testid="vc-branch-create-input"]') as MiniInputElement
      await setReactControlValue(branchInput, 'feat/web-vc', React.act)
      const createBranchBtn = await waitFor(
        () => {
          const btn = rootEl.querySelector('[data-testid="vc-branch-create-btn"]')
          return btn && !btn.disabled ? btn : null
        },
        React.act,
        '创建分支按钮应就绪',
      )
      await React.act(async () => {
        createBranchBtn.click()
        await flushMicrotasks(10)
      })

      // branch.create 在 Git >= 2.23 上直接 git switch -c 创建并切至 feat/web-vc
      await waitFor(
        () => {
          const cur = rootEl.querySelector('[data-testid="vc-current-branch"]')?.textContent || ''
          const switchMainBtn = rootEl.querySelector('[data-testid="vc-branch-switch-main"]')
          return cur.includes('feat/web-vc') &&
            switchMainBtn &&
            !switchMainBtn.disabled &&
            runGitCli(env.mainRepoDir, ['branch', '--show-current']) === 'feat/web-vc'
            ? switchMainBtn
            : null
        },
        React.act,
        '创建分支后顶部横幅与真实 Git HEAD 均应切至 feat/web-vc 并出现切回 main 按钮',
      )

      const switchMainBtn = rootEl.querySelector('[data-testid="vc-branch-switch-main"]')!
      await React.act(async () => {
        switchMainBtn.click()
        await flushMicrotasks(10)
      })

      await waitFor(
        () => {
          const cur = rootEl.querySelector('[data-testid="vc-current-branch"]')?.textContent || ''
          return cur.includes('main') && runGitCli(env.mainRepoDir, ['branch', '--show-current']) === 'main'
            ? cur
            : null
        },
        React.act,
        '切换分支后顶部横幅与真实 Git HEAD 均应切回 main',
      )
      assert.ok(env.observedCalls.some((c) => c.path === '/api/v1/vc.branch.check' && c.body.op === 'create'))
      assert.ok(env.observedCalls.some((c) => c.path === '/api/v1/vc.branch.write' && c.body.op === 'create'))
      assert.ok(env.observedCalls.some((c) => c.path === '/api/v1/vc.branch.check' && c.body.op === 'switch'))
      assert.ok(env.observedCalls.some((c) => c.path === '/api/v1/vc.branch.write' && c.body.op === 'switch'))

      // 6) 切到「工作树」与「进阶工具」正常加载渲染
      await React.act(async () => {
        rootEl.querySelector('[data-testid="vc-subtab-worktrees"]')!.click()
        await flushMicrotasks(4)
      })
      assert.ok(rootEl.querySelector('[data-testid="vc-worktrees-section"]'))
      assert.ok(rootEl.querySelector('[data-testid="vc-stashes-section"]'))

      await React.act(async () => {
        rootEl.querySelector('[data-testid="vc-subtab-tools"]')!.click()
        await flushMicrotasks(4)
      })
      assert.ok(rootEl.querySelector('[data-testid="vc-view-tools"]'))
      await React.act(async () => {
        rootEl.querySelector('[data-testid="vc-tool-tab-diagnostics"]')!.click()
        await flushMicrotasks(4)
      })
      assert.ok(rootEl.querySelector('[data-testid="vc-tool-panel-diagnostics"]'))
    },
  )

  it('并发切换工作区：旧仓 alpha 晚到首屏响应必须被 switchEpoch 丢弃且零串台', { timeout: 25_000 }, async (t) => {
    const env = await createRealHttpEnv()
    const win = new MiniWindow(420, 800)
    const restoreDom = installGlobalDom(win)
    let root: ReturnType<typeof ReactDOMClient.createRoot> | null = null

    const fetchImpl: typeof globalThis.fetch = async (input, init) => {
      const target =
        typeof input === 'string' && input.startsWith('/') ? `${env.baseUrl}${input}` : String(input)
      const hdrs = new Headers(init?.headers || {})
      hdrs.set('X-Sidecar-Token', WEB_TOKEN)
      return await globalThis.fetch(target, { ...init, headers: hdrs })
    }

    const store = webMod.createClientStore({ initialTab: 'vc' })
    const api = webMod.createWebApiClient({ fetchImpl, baseUrl: env.baseUrl })
    const host = webMod.createSidecarHostBridge({
      sidecarApi: { getWorkspaceUris: async () => [env.alphaRepoDir, env.betaRepoDir] },
    })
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

    let releaseAlpha!: () => void
    t.after(async () => {
      releaseAlpha?.()
      env.setDelayFirstScreenGate(null)
      sync.stop()
      api.dispose()
      host.dispose()
      if (root) {
        await React.act(async () => {
          root?.unmount()
          await flushMicrotasks(8)
        })
      }
      restoreDom()
      await env.close()
    })

    function Harness() {
      const view = webMod.useClientStore(store, (s) => s.view)
      const translator = React.useMemo(() => webMod.createTranslator(view.prefs.locale), [view.prefs.locale])
      return React.createElement(vcFeatureMod.VcFeature, {
        store,
        api,
        host,
        sync,
        locale: translator.locale,
        tr: translator.tr,
        renderPrompt: translator.renderPrompt,
        activeCwd: view.activeCwd,
        flashToast: () => {},
        deliverPrompt: async () => ({ ok: true, via: 'message' }),
        navigateTab: (tab) => store.setActiveTab(tab),
      })
    }

    const rootEl = win.document.createElement('div')
    win.document.body.appendChild(rootEl)
    root = ReactDOMClient.createRoot(rootEl as unknown as HTMLElement)

    await React.act(async () => {
      root!.render(React.createElement(Harness))
      await sync.start()
      await flushMicrotasks(8)
    })

    await waitFor(
      () => {
        const badge = rootEl.querySelector('[data-testid="vc-current-branch"]')
        return badge && badge.textContent.includes('alpha-branch') ? badge : null
      },
      React.act,
      '初始挂载应显示 alpha-branch',
    )

    // 挂起 alpha 的刷新请求，随后立刻并发切到 beta
    const alphaGatePromise = new Promise<void>((resolve) => {
      releaseAlpha = resolve
    })
    env.setDelayFirstScreenGate({ cwd: env.alphaRepoDir, promise: alphaGatePromise, release: releaseAlpha })

    await React.act(async () => {
      rootEl.querySelector('[data-testid="vc-refresh-btn"]')!.click()
      await flushMicrotasks(4)
    })

    await React.act(async () => {
      await sync.switchWorkspace(env.betaRepoDir)
      await flushMicrotasks(8)
    })

    await waitFor(
      () => {
        const badge = rootEl.querySelector('[data-testid="vc-current-branch"]')
        return badge && badge.textContent.includes('beta-branch') ? badge : null
      },
      React.act,
      '切至 betaRepo 后应立即显示 beta-branch',
    )

    // 放行旧仓 alpha 晚到的 vc.firstScreen 响应
    releaseAlpha()
    env.setDelayFirstScreenGate(null)
    await React.act(async () => {
      await flushMicrotasks(12)
    })

    assert.equal(
      rootEl.querySelector('[data-testid="vc-current-branch"]')?.textContent.includes('beta-branch'),
      true,
      '旧仓 alpha 晚到响应必须被 switchEpoch 丢弃，不能覆写 beta-branch',
    )
    assert.equal(rootEl.querySelector('[data-testid="vc-current-branch"]')?.textContent.includes('alpha-branch'), false)
  })
})
