/**
 * tests/phase2-t4-web-foundation.test.mts
 *
 * 阶段二票 #04 原生模块化 Sidecar 前端底座验收测试（React 19 真实渲染 + 真实 Sidecar HTTP 服务）：
 *   1. 并发切仓防串台：慢仓 A 与快仓 B 连续切换时中止旧仓请求、丢弃晚到回包，且切回保留工作区草稿/筛选；
 *   2. 0x0 隐藏态停询与唤醒即刷：document.hidden=false 但视口 0x0 时立即暂停 snapshot.changes（带 X-Sidecar-Background-Poll: 1）
 *      与 workspace.attention，恢复非零宽高瞬间立即补刷与补报；
 *   3. 主题亮度探针与三层样式契约：#rgb/#rrggbb 与 rgb()/rgba() 派生 data-theme + MutationObserver 实时同步，
 *      tokens.css 零 !important 且 #root 显式声明主字体；
 *   4. 真实 Sidecar HTTP + 禁用 localStorage + 偏好闭环 + 全 5 页签原生切换 + 断连退避健康探测重同步 + 快捷键礼让 + React.lazy；
 *   5. window.sidecar.* 原生宿主桥（900ms 超时竞速、replaceArtifactComment 防堆叠、setTabTitle、首行标题新会话）与 i18n。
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

import { buildNativeWebBundle } from '../scripts/lib/web-bundle.mts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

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
// 轻量零依赖 DOM 夹具（专供 Node 24 下运行真实 React 19 createRoot + act）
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
  readonly repeat: boolean
  readonly isComposing = false
  readonly keyCode: number

  constructor(
    type: string,
    init: {
      key?: string
      code?: string
      ctrlKey?: boolean
      metaKey?: boolean
      altKey?: boolean
      shiftKey?: boolean
      repeat?: boolean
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
    this.repeat = Boolean(init.repeat)
    this.keyCode = this.key ? this.key.charCodeAt(0) : 0
  }

  getModifierState(): boolean {
    return false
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

    // Capture phase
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

    // Bubble phase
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

  // 提取标签名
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
    this.style = new MiniStyle(() => {
      this.ownerDocument?._notifyAttributeMutation(this, 'style')
    })

    const el = this
    this.dataset = new Proxy<Record<string, string>>({}, {
      get(_t, prop) {
        const attr = 'data-' + camelToKebab(String(prop))
        return el.attrs.get(attr)
      },
      set(_t, prop, value) {
        const attr = 'data-' + camelToKebab(String(prop))
        el.setAttribute(attr, String(value))
        return true
      },
      deleteProperty(_t, prop) {
        const attr = 'data-' + camelToKebab(String(prop))
        el.removeAttribute(attr)
        return true
      },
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

  get innerHTML(): string {
    return this.childNodes.map((c) => {
      if (c.nodeType === 3) return c.textContent
      if (c instanceof MiniElement) return `<${c.tagName.toLowerCase()}>${c.innerHTML}</${c.tagName.toLowerCase()}>`
      return ''
    }).join('')
  }

  set innerHTML(val: string) {
    this.textContent = val === '' ? '' : String(val)
  }

  setAttribute(name: string, value: string): void {
    const k = String(name).toLowerCase()
    const v = String(value)
    this.attrs.set(k, v)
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
    this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }))
  }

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
    for (const obs of this.observers) {
      obs._enqueueIfMatches(target, attrName)
    }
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
  private static readonly active = new Set<MiniResizeObserver>()
  private readonly cb: (entries: Array<{ target: unknown }>) => void
  private readonly targets = new Set<Element>()

  constructor(cb: (entries: Array<{ target: unknown }>) => void) {
    this.cb = cb
    MiniResizeObserver.active.add(this)
  }

  observe(el: Element): void {
    this.targets.add(el)
  }

  unobserve(el: Element): void {
    this.targets.delete(el)
  }

  disconnect(): void {
    this.targets.clear()
    MiniResizeObserver.active.delete(this)
  }

  static triggerAll(): void {
    for (const obs of Array.from(MiniResizeObserver.active)) {
      if (obs.targets.size > 0) {
        obs.cb(Array.from(obs.targets).map((target) => ({ target })))
      }
    }
  }
}

class MiniHTMLIFrameElement extends MiniElement {}

class MiniWindow {
  innerWidth: number
  innerHeight: number
  readonly document: MiniDocument
  readonly _listeners = new Map<string, Array<{ fn: (e: MiniEvent) => void; capture: boolean }>>()
  readonly location = {
    href: 'http://127.0.0.1:0/',
    assignUrls: [] as string[],
    assign: (url: string) => {
      this.location.assignUrls.push(url)
    },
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
  KeyboardEvent = MiniKeyboardEvent
  MutationObserver = MiniMutationObserver
  ResizeObserver = MiniResizeObserver
  sidecar: unknown = undefined

  constructor(width = 420, height = 760) {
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

  open = (url: string, target?: string, features?: string) => {
    this.openedWindows.push({ url, target, features })
    return null
  }

  getComputedStyle = (el: MiniElement) => {
    const docRoot = this.document.documentElement
    const resolveVar = (raw: string): string => {
      const m = raw.match(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^)]+))?\)/)
      if (!m) return raw
      const val = docRoot.style.getPropertyValue(m[1]) || (m[2]?.trim() ?? '')
      return val
    }
    return {
      getPropertyValue: (prop: string) => resolveVar(el.style.getPropertyValue(prop) || ''),
      get color() {
        return resolveVar(el.style.getPropertyValue('color') || '')
      },
    }
  }

  matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })

  setViewport(width: number, height: number): void {
    this.innerWidth = width
    this.innerHeight = height
    MiniResizeObserver.triggerAll()
    for (const item of [...(this._listeners.get('resize') ?? [])]) {
      item.fn(new MiniEvent('resize'))
    }
  }

  setDocumentHidden(hidden: boolean): void {
    this.document.hidden = hidden
    this.document.dispatchEvent(new MiniEvent('visibilitychange', { bubbles: true }))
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
  for (const k of keys) {
    prev.set(k, Object.getOwnPropertyDescriptor(g, k))
  }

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

  // 故意让 localStorage 访问抛错，验证整个原生前端底座绝不依赖沙箱 localStorage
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

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setTimeout(r, 0))
  }
}

function setReactInputValue(el: MiniElement, nextVal: string, ReactAct: (cb: () => Promise<void> | void) => Promise<void>): Promise<void> {
  return ReactAct(async () => {
    if (el instanceof MiniSelectElement || el instanceof MiniInputElement || el instanceof MiniTextAreaElement) {
      el.value = nextVal
    }
    el.dispatchEvent(new MiniEvent('change', { bubbles: true }))
  })
}

// ---------------------------------------------------------------------------
// 动态导入 React 19 与被测 src/web 模块（挂在 test 文件内 tsx 钩子之后）
// ---------------------------------------------------------------------------

const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
const webMod = await import('../src/web/index.js')
const { createSidecarAssembly } = await import('../src/server/assembly.js')
const { createSidecarServices } = await import('../src/server/services/index.js')
const { createWebRouteHandler } = await import('../src/server/http/web-routes.js')

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('阶段二 #04 原生模块化 Sidecar 前端底座验收测试', () => {
  it('1. 并发切仓防串台：慢仓 A 晚到回包被丢弃且切回保留工作区私有筛选/草稿与跟随/固定切换', async (t) => {
    const win = new MiniWindow(420, 760)
    const restoreDom = installGlobalDom(win)
    let cleanupReact: (() => Promise<void>) | null = null
    t.after(async () => {
      if (cleanupReact) await cleanupReact()
      restoreDom()
    })

    const wsA = 'D:\\Repos\\alpha-slow'
    const wsB = 'D:\\Repos\\beta-fast'
    const wsC = 'D:\\Repos\\gamma-host'

    let resolveSlowSnapA: ((res: Response) => void) | null = null
    let slowSnapAHeld = false
    const snapshotAbortedSignals: boolean[] = []
    let workspaceListener: ((uris: string[]) => void) | null = null

    const fetchMock = async (url: string, init?: RequestInit): Promise<Response> => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      const jsonResp = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

      if (url === '/api/v1/prefs.get') return jsonResp({ ok: true, data: { prefs: {} } })
      if (url === '/api/v1/workspace.list') {
        const list = [
          { cwd: wsA, name: 'alpha-slow', backendId: 'markdown', active: true },
          { cwd: wsB, name: 'beta-fast', backendId: 'markdown', active: false },
          { cwd: wsC, name: 'gamma-host', backendId: 'markdown', active: false },
        ]
        const rawFirst = Array.isArray(body.workspaceUris) && body.workspaceUris[0]
          ? String(body.workspaceUris[0])
          : wsA
        const matched = list.find((item) => webMod.canonicalizeWorkspaceCwd(item.cwd) === webMod.canonicalizeWorkspaceCwd(rawFirst))
        return jsonResp({ ok: true, data: { workspaces: list, resolvedCwd: matched ? matched.cwd : rawFirst } })
      }
      if (url === '/api/v1/workspace.attention') return jsonResp({ ok: true, data: { activeRoots: [], maxActiveRoots: 2 } })
      if (url === '/api/v1/checks.list') {
        return jsonResp({ ok: true, data: { cwd: String(body.cwd || ''), backendId: 'markdown', items: [], passed: 2, total: 2 } })
      }
      if (url === '/api/v1/workspace.labelColors.list') {
        return jsonResp({ ok: true, data: { cwd: String(body.cwd || ''), backendId: 'markdown', rows: [] } })
      }
      if (url === '/api/v1/snapshot.read') {
        const cwd = String(body.cwd || '')
        if (webMod.canonicalizeWorkspaceCwd(cwd) === webMod.canonicalizeWorkspaceCwd(wsA)) {
          if (!slowSnapAHeld) {
            slowSnapAHeld = true
            init?.signal?.addEventListener('abort', () => snapshotAbortedSignals.push(true), { once: true })
            return new Promise<Response>((resolve) => {
              resolveSlowSnapA = resolve
            })
          }
          return jsonResp({
            ok: true,
            data: {
              cwd: wsA,
              backendId: 'markdown',
              rev: 22,
              updatedAt: Date.now(),
              snapshot: { issues: [{ key: 'A-1', title: 'Alpha Fresh Issue', state: 'OPEN', labels: ['ready-for-agent'] }], maps: [] },
            },
          })
        }
        return jsonResp({
          ok: true,
          data: {
            cwd: wsB,
            backendId: 'markdown',
            rev: 88,
            updatedAt: Date.now(),
            snapshot: {
              issues: [{ key: 'B-1', title: 'Beta Fast Issue', state: 'OPEN', labels: ['ready-for-agent'] }],
              maps: [],
            },
          },
        })
      }
      return jsonResp({ ok: true, data: {} })
    }

    const store = webMod.createClientStore()
    const api = webMod.createWebApiClient({ fetchImpl: fetchMock })
    const host = webMod.createSidecarHostBridge({
      sidecarApi: {
        getWorkspaceUris: async () => [`file:///${wsA.replace(/\\/g, '/')}`],
        onWorkspaceChange: (fn) => { workspaceListener = fn; return () => { workspaceListener = null } },
        ui: { setTabTitle: () => {} },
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
      root.render(React.createElement(webMod.AppShell, { store, api, host, sync }))
      await flushMicrotasks()
    })

    // 启动切到慢仓 A（此时 A 的 snapshot.read 挂起未回），立即切换到快仓 B
    let startPromise!: Promise<void>
    await React.act(async () => {
      startPromise = sync.start()
      await flushMicrotasks()
    })
    assert.equal(store.getState().view.activeCwd, wsA)
    const epochA = store.getState().view.switchEpoch

    await React.act(async () => {
      await sync.switchWorkspace(wsB)
      await flushMicrotasks()
    })

    const epochB = store.getState().view.switchEpoch
    assert.ok(epochB > epochA, '切仓必须单调递增 switchEpoch')
    assert.ok(snapshotAbortedSignals.length >= 1, '切仓时必须中止上一仓在途 AbortController')
    assert.equal(store.getState().view.activeCwd, wsB)
    assert.equal(store.getState().view.mode, 'pinned')
    assert.equal(store.getWorkspaceBucket(wsB)?.rev, 88)

    // 故意让慢仓 A 在 AbortSignal 已被中止的情况下仍然晚到 resolve 一份旧快照，验证按代次彻底丢弃
    assert.ok(resolveSlowSnapA, '慢仓 A 请求应在途挂起')
    await React.act(async () => {
      resolveSlowSnapA!(
        new Response(
          JSON.stringify({
            ok: true,
            data: {
              cwd: wsA,
              backendId: 'markdown',
              rev: 11,
              updatedAt: Date.now(),
              snapshot: {
                issues: [{ key: 'A-99', title: 'Stale Alpha Issue', state: 'OPEN', labels: ['bug'] }],
                maps: [],
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      await startPromise
      await flushMicrotasks()
    })

    assert.equal(store.getState().view.activeCwd, wsB, '慢仓 A 晚到回包绝对不得把 activeCwd 覆写回 A')
    assert.equal(store.getWorkspaceBucket(wsA)?.snapshot, null, '旧代次晚到回包必须被静默丢弃，不得写入 A 桶')
    assert.equal(store.getWorkspaceBucket(wsB)?.rev, 88)
    assert.ok(rootEl.textContent.includes('rev:88'), 'DOM 应稳定显示快仓 B 的 rev:88')
    assert.equal(rootEl.textContent.includes('rev:11'), false, 'DOM 不得闪回旧仓 A 数据')

    // 验证两仓草稿/筛选隔离：切回 A 后仍保留 A 的草稿，B 保持独立
    store.updateWorkspaceDraft(wsA, {
      searchQuery: 'auth-flow',
      filterState: 'closed',
      filterLabels: ['bug'],
      selectedTicketKey: 'A-1',
      commentDraft: 'Alpha draft text',
      quickFilter: 'bug',
    })
    store.updateWorkspaceDraft(wsB, {
      searchQuery: 'beta-only',
      commentDraft: 'Beta draft text',
    })

    // 切回 A 时，因 A 恰好等于宿主工作区，自动恢复 follow 且保留 A 的私有草稿；再切回 B 进入 pinned
    await React.act(async () => {
      await sync.switchWorkspace(wsA)
      await flushMicrotasks()
    })
    assert.equal(store.getState().view.mode, 'follow', '切回与宿主相同的目录应自动恢复 follow 模式')
    assert.deepEqual(store.getWorkspaceDraft(wsA), {
      searchQuery: 'auth-flow',
      filterState: 'closed',
      filterLabels: ['bug'],
      selectedTicketKey: 'A-1',
      commentDraft: 'Alpha draft text',
      quickFilter: 'bug',
      selectedContainerKey: '',
    })
    assert.equal(store.getWorkspaceDraft(wsB).searchQuery, 'beta-only')

    await React.act(async () => {
      await sync.switchWorkspace(wsB)
      await flushMicrotasks()
    })
    assert.equal(store.getState().view.mode, 'pinned')

    // 处于 pinned 模式时宿主推送 wsC 不得抢切；点击「已固定 · 恢复跟随」后恢复 follow 并切到 wsC
    await React.act(async () => {
      workspaceListener?.([wsC])
      await flushMicrotasks()
    })
    assert.equal(store.getState().view.activeCwd, wsB, 'pinned 状态下宿主切仓不应抢走当前视图')

    const followBtn = rootEl.querySelector('[data-testid="follow-toggle"]')
    assert.ok(followBtn)
    await React.act(async () => {
      followBtn.click()
      await flushMicrotasks()
    })
    assert.equal(store.getState().view.mode, 'follow')
    assert.equal(store.getState().view.activeCwd, wsC)
  })

  it('2. 0x0 隐藏态停询与唤醒即刷：document.hidden=false 且视口 0x0 时停轮询与视野心跳，恢复非零宽高瞬间补刷', async (t) => {
    const win = new MiniWindow(400, 700)
    const restoreDom = installGlobalDom(win)
    t.after(restoreDom)

    const wsA = 'D:\\Repos\\visibility-check'
    let serverRev = 5
    const pollCalls: Array<{ pollHeader: string | null; sinceRev: number; etag?: string }> = []
    const attentionCalls: Array<{ cwd: string | null; visible: boolean }> = []

    const fetchMock = async (url: string, init?: RequestInit): Promise<Response> => {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      const headers = new Headers(init?.headers || {})
      const jsonResp = (data: unknown) =>
        new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } })

      if (url === '/api/v1/prefs.get') return jsonResp({ ok: true, data: { prefs: {} } })
      if (url === '/api/v1/workspace.list') {
        return jsonResp({
          ok: true,
          data: { workspaces: [{ cwd: wsA, name: 'vis', backendId: 'markdown', active: true }], resolvedCwd: wsA },
        })
      }
      if (url === '/api/v1/workspace.attention') {
        attentionCalls.push({ cwd: (body.cwd as string | null) ?? null, visible: Boolean(body.visible) })
        return jsonResp({ ok: true, data: { activeRoots: [wsA], maxActiveRoots: 2 } })
      }
      if (url === '/api/v1/checks.list') return jsonResp({ ok: true, data: { cwd: wsA, backendId: 'markdown', items: [], passed: 1, total: 1 } })
      if (url === '/api/v1/workspace.labelColors.list') return jsonResp({ ok: true, data: { cwd: wsA, backendId: 'markdown', rows: [] } })
      if (url === '/api/v1/snapshot.read') {
        return jsonResp({
          ok: true,
          data: {
            cwd: wsA,
            backendId: 'markdown',
            rev: serverRev,
            updatedAt: Date.now(),
            snapshot: { issues: [{ key: 'V-1', title: 'Visible Ticket', state: 'OPEN', labels: ['ready-for-agent'] }], maps: [] },
          },
        })
      }
      if (url === '/api/v1/snapshot.changes') {
        pollCalls.push({
          pollHeader: headers.get('X-Sidecar-Background-Poll'),
          sinceRev: Number(body.sinceRev),
          etag: typeof body.etag === 'string' ? body.etag : undefined,
        })
        if (Number(body.sinceRev) < serverRev) {
          return jsonResp({
            ok: true,
            data: {
              cwd: wsA,
              rev: serverRev,
              changed: true,
              unchanged: false,
              full: false,
              etag: `etag-${serverRev}`,
              snapshot: {
                version: serverRev,
                full: false,
                changed: [{ key: 'V-2', title: 'Woken Up Issue', state: 'OPEN', labels: ['bug'] }],
                missing: [],
              },
            },
          })
        }
        return jsonResp({
          ok: true,
          data: { cwd: wsA, rev: serverRev, changed: false, unchanged: true, etag: `etag-${serverRev}` },
        })
      }
      return jsonResp({ ok: true, data: {} })
    }

    const store = webMod.createClientStore()
    const api = webMod.createWebApiClient({ fetchImpl: fetchMock })
    const host = webMod.createSidecarHostBridge({
      sidecarApi: { getWorkspaceUris: async () => [wsA] },
    })
    const sync = webMod.createSyncController({
      api,
      store,
      host,
      pollIntervalMs: 30,
      attentionIntervalMs: 35,
      windowObj: win,
      documentObj: win.document,
      ResizeObserverCtor: MiniResizeObserver as unknown as typeof ResizeObserver,
    })

    t.after(() => {
      sync.stop()
      api.dispose()
      host.dispose()
    })

    await sync.start()
    await sleep(90)
    assert.ok(pollCalls.length >= 1, '可见态应周期发起 snapshot.changes 轮询')
    assert.equal(pollCalls[0].pollHeader, '1', 'snapshot.changes 必须透传 X-Sidecar-Background-Poll: 1')
    assert.ok(attentionCalls.length >= 1, '可见态应发送 workspace.attention 心跳')

    // 关键断网/隐藏场景：document.hidden 仍为 false，但宿主将 iframe 缩成 0x0
    assert.equal(win.document.hidden, false)
    win.setViewport(0, 0)
    assert.equal(webMod.isPaneVisible(win, win.document), false)
    assert.equal(store.getState().view.isPaneVisible, false)

    const pollsAtHide = pollCalls.length
    const attentionsAtHide = attentionCalls.length
    serverRev = 9

    await sleep(160)
    assert.equal(pollCalls.length, pollsAtHide, '0x0 隐藏态下绝对禁止继续轮询 snapshot.changes')
    assert.equal(attentionCalls.length, attentionsAtHide, '0x0 隐藏态下绝对禁止继续发送 workspace.attention')

    // 恢复非零宽高瞬间，应立刻补发一次增量同步并补报视野
    win.setViewport(380, 720)
    await flushMicrotasks()
    await sleep(15)

    assert.ok(pollCalls.length >= pollsAtHide + 1, '恢复可见瞬间必须立即补发一次 snapshot.changes')
    assert.equal(pollCalls[pollsAtHide].pollHeader, '1')
    assert.ok(attentionCalls.length >= attentionsAtHide + 1, '恢复可见瞬间必须立即补报 workspace.attention')
    assert.equal(store.getWorkspaceBucket(wsA)?.rev, 9, '唤醒补刷后的增量数据应平滑合入 rev=9')
    const mergedIssues = (store.getWorkspaceBucket(wsA)?.snapshot?.issues as Array<{ key: string }>) || []
    assert.equal(mergedIssues.some((x) => x.key === 'V-2'), true, '增量合入应包含唤醒后拉回的新增票 V-2')
  })

  it('3. 主题亮度探针与三层样式契约：#hex 与 rgb()/rgba() 派生 data-theme、零 !important 且 #root 覆盖 body 字体', async (t) => {
    const win = new MiniWindow(420, 760)
    const restoreDom = installGlobalDom(win)
    t.after(restoreDom)

    // 模拟 preload.js 在 DOMContentLoaded 写入 document.body 的内联字体
    win.document.body.style.fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'

    const seenThemes: Array<'light' | 'dark'> = []
    win.document.documentElement.style.setProperty('--background', '#ffffff')
    const probe = webMod.startThemeProbe({
      documentObj: win.document,
      windowObj: win as unknown as Window,
      MutationObserverCtor: MiniMutationObserver as unknown as typeof MutationObserver,
      onThemeChange: (theme) => seenThemes.push(theme),
    })
    t.after(() => probe.dispose())

    assert.equal(probe.getTheme(), 'light')
    assert.equal(win.document.documentElement.getAttribute('data-theme'), 'light')

    const themeCases: Array<{ bg: string; expected: 'light' | 'dark' }> = [
      { bg: '#151517', expected: 'dark' },
      { bg: 'rgb(245, 245, 245)', expected: 'light' },
      { bg: 'rgb(24, 26, 32)', expected: 'dark' },
      { bg: '#fff', expected: 'light' },
      { bg: 'rgba(18, 20, 26, 0.92)', expected: 'dark' },
    ]

    for (const tc of themeCases) {
      win.document.documentElement.style.setProperty('--background', tc.bg)
      await flushMicrotasks()
      assert.equal(probe.getTheme(), tc.expected, `${tc.bg} 应派生主题 ${tc.expected}`)
      assert.equal(win.document.documentElement.getAttribute('data-theme'), tc.expected)
    }
    assert.ok(seenThemes.includes('dark') && seenThemes.includes('light'), 'MutationObserver 应触发双向主题切换回调')

    // 校验全目录 CSS 样式文件（含内联组件 CSS）：零 !important、除 tokens.css 外零裸十六进制色值、
    // 保留基准语义令牌、#root 声明主字体、AppShell 与 features/* 无 CSS import
    const stylesDir = path.join(REPO_ROOT, 'src', 'web', 'styles')
    const styleFiles = (await fsp.readdir(stylesDir))
      .filter((name) => name.endsWith('.css'))
      .sort()
    assert.ok(styleFiles.includes('tokens.css'), 'src/web/styles 缺少 tokens.css')
    assert.ok(styleFiles.includes('base.css'), 'src/web/styles 缺少 base.css')
    assert.ok(styleFiles.includes('pixel-cards.css'), 'src/web/styles 缺少 pixel-cards.css')
    assert.ok(styleFiles.includes('board.css'), 'src/web/styles 缺少 board.css')
    assert.ok(styleFiles.includes('map-v2.css'), 'src/web/styles 缺少 map-v2.css')
    assert.ok(styleFiles.includes('skills.css'), 'src/web/styles 缺少 skills.css')
    assert.ok(styleFiles.includes('checks-settings.css'), 'src/web/styles 缺少 checks-settings.css')
    assert.ok(styleFiles.includes('narrow-pane.css'), 'src/web/styles 缺少 narrow-pane.css')

    const inlineCssFiles = [
      path.join(REPO_ROOT, 'src', 'web', 'inline', 'status-bar', 'status-bar.css'),
      path.join(REPO_ROOT, 'src', 'web', 'inline', 'suggest-bubble', 'suggest-bubble.css'),
    ]

    const tokensCss = await fsp.readFile(path.join(stylesDir, 'tokens.css'), 'utf8')
    const narrowCss = await fsp.readFile(path.join(stylesDir, 'narrow-pane.css'), 'utf8')
    const rawHexColorRe = /#[0-9a-fA-F]{3,8}\b/

    for (const fileName of styleFiles) {
      const css = await fsp.readFile(path.join(stylesDir, fileName), 'utf8')
      assert.equal(css.includes('!important'), false, `${fileName} 严禁包含全局 !important`)
      if (fileName !== 'tokens.css') {
        const hexMatch = css.match(rawHexColorRe)
        assert.equal(hexMatch, null, `${fileName} 严禁出现裸十六进制色值：${hexMatch?.[0] ?? ''}`)
      }
    }
    for (const absPath of inlineCssFiles) {
      const css = await fsp.readFile(absPath, 'utf8')
      const rel = path.relative(REPO_ROOT, absPath)
      assert.equal(css.includes('!important'), false, `${rel} 严禁包含全局 !important`)
      const hexMatch = css.match(rawHexColorRe)
      assert.equal(hexMatch, null, `${rel} 严禁出现裸十六进制色值：${hexMatch?.[0] ?? ''}`)
    }

    assert.equal(narrowCss.includes('@media'), false, 'narrow-pane.css 必须彻底改用 @container ms-shell，禁止 @media')
    assert.ok(narrowCss.includes('@container ms-shell (max-width: 460px)'), 'narrow-pane.css 缺少 460px 容器查询档位')
    assert.ok(narrowCss.includes('@container ms-shell (max-width: 359px)'), 'narrow-pane.css 缺少 359px 容器查询档位')

    assert.ok(tokensCss.includes('--ms-success:'), 'tokens.css 必须声明 --ms-success')
    assert.ok(tokensCss.includes('--ms-warning:'), 'tokens.css 必须声明 --ms-warning')
    assert.ok(tokensCss.includes('--ms-danger:'), 'tokens.css 必须声明 --ms-danger')
    assert.ok(tokensCss.includes('--ms-blocked:'), 'tokens.css 必须声明 --ms-blocked')
    assert.ok(tokensCss.includes('--ms-map-purple: #c084fc'), 'tokens.css 必须保留探索地图紫 #c084fc')
    assert.ok(tokensCss.includes('--ms-spec-blue: #1D4ED8'), 'tokens.css 必须保留规格蓝 #1D4ED8')
    assert.equal(tokensCss.includes('--ms-font-pixel'), false, 'tokens.css 应已退役悬空的 --ms-font-pixel')
    assert.match(tokensCss, /#root\s*\{[\s\S]*font-family:\s*var\(--ms-font-sans\)/, '#root 必须显式声明主字体覆盖 body 内联样式')

    const appShellSrc = await fsp.readFile(path.join(REPO_ROOT, 'src', 'web', 'shell', 'AppShell.tsx'), 'utf8')
    assert.equal(/import\s+['"][^'"]+\.css['"]/.test(appShellSrc), false, 'AppShell.tsx 不得直接 import *.css')
  })

  it('4. 真实 Sidecar HTTP + 禁用 localStorage 偏好持久化 + 全 5 页签原生懒加载 + 断连退避重连 + 快捷键礼让 + React.lazy', async (t) => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p2-t4-http-'))
    const dataDir = path.join(tmpRoot, 'plugin-data')
    const homeDir = path.join(tmpRoot, 'home')
    const pluginRoot = path.join(tmpRoot, 'plugin-root')
    const wsDir = path.join(tmpRoot, 'ws-real')

    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    await fsp.mkdir(path.join(pluginRoot, 'skills', 'wayfinder'), { recursive: true })
    await fsp.writeFile(path.join(pluginRoot, 'skills', 'wayfinder', 'SKILL.md'), '# wayfinder\n', 'utf8')
    await fsp.mkdir(path.join(wsDir, '.scratch'), { recursive: true })
    await fsp.writeFile(path.join(wsDir, '.scratch', 'README.md'), '# Real Workspace\n', 'utf8')
    await fsp.mkdir(path.join(wsDir, 'docs', 'agents'), { recursive: true })
    await fsp.writeFile(path.join(wsDir, 'docs', 'agents', 'workspace.yaml'), `version: 2\nbackendId: markdown\npickedAt: ${Date.now()}\nsource: user\n`, 'utf8')

    const assembly = await createSidecarAssembly({
      pluginRoot,
      dataDir,
      homeDir,
      pluginVersion: '2.0.0-p2-t4',
      stderrWrite: () => {},
    })
    const services = createSidecarServices(assembly)
    const token = 'test-web-token-p2-t4'
    const handleWeb = createWebRouteHandler(services, { webToken: token })
    const server = http.createServer(async (req, res) => {
      if (await handleWeb(req, res)) return
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end('{"ok":false}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as { port: number }).port
    const baseUrl = `http://127.0.0.1:${port}`

    const win = new MiniWindow(420, 760)
    const restoreDom = installGlobalDom(win)
    let cleanupReact4: (() => Promise<void>) | null = null
    t.after(async () => {
      if (cleanupReact4) await cleanupReact4()
      restoreDom()
      server.closeAllConnections?.()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await assembly.dispose()
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    })

    // 验证即使 window.localStorage 抛错，全流程仍正常工作
    assert.throws(() => win.localStorage.getItem('x'))

    let simulateOutage = false
    let inFlightFetchCount = 0
    const healthProbeTimes: number[] = []
    const realWithOutageFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      inFlightFetchCount += 1
      try {
        if (input.endsWith('/api/v1/health')) {
          healthProbeTimes.push(Date.now())
        }
        if (simulateOutage) {
          return new Response('{"ok":false,"error":{"code":"runtime_unavailable","message":"restarting"}}', {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return await globalThis.fetch(input, init)
      } finally {
        inFlightFetchCount -= 1
      }
    }

    const store = webMod.createClientStore()
    const api = webMod.createWebApiClient({
      baseUrl,
      token,
      fetchImpl: realWithOutageFetch,
      backoffScheduleMs: [20, 40, 80, 120],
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
      windowObj: win,
      documentObj: win.document,
      ResizeObserverCtor: MiniResizeObserver as unknown as typeof ResizeObserver,
    })

    const rootEl = win.document.createElement('div')
    rootEl.id = 'root'
    win.document.body.appendChild(rootEl)
    const root = ReactDOMClient.createRoot(rootEl as unknown as Element)

    cleanupReact4 = async () => {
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
      await sleep(30)
      await flushMicrotasks(12)
    })

    assert.equal(store.getState().view.activeCwd, wsDir)
    assert.ok(rootEl.querySelector('[data-feature-tab="board"]'), 'React.lazy 应成功渲染任务板懒加载分包')

    // 验证顶栏偏好浮层展开/Escape 收起，且偏好按钮常驻 DOM 并通过真实 /api/v1/prefs.set 落盘 ui-prefs.json
    const prefsBtn = rootEl.querySelector('[data-testid="prefs-popover-btn"]')
    const prefsPopover = rootEl.querySelector('[data-testid="prefs-popover"]')
    assert.ok(prefsBtn, '顶栏应渲染快捷偏好触发按钮 prefs-popover-btn')
    assert.ok(prefsPopover, '偏好浮层应常驻挂载在 DOM 中')
    assert.equal(prefsBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(prefsPopover.getAttribute('aria-hidden'), 'true')

    await React.act(async () => {
      prefsBtn.click()
      await flushMicrotasks()
    })
    assert.equal(prefsBtn.getAttribute('aria-expanded'), 'true')
    assert.equal(prefsPopover.getAttribute('aria-hidden'), 'false')

    await React.act(async () => {
      const escEv = new MiniKeyboardEvent('keydown', { key: 'Escape', code: 'Escape' })
      rootEl.querySelector('.ms-shell-root')?.dispatchEvent(escEv)
      await flushMicrotasks()
    })
    assert.equal(prefsBtn.getAttribute('aria-expanded'), 'false', '无修饰键 Escape 应收起偏好浮层')

    await React.act(async () => {
      rootEl.querySelector('[data-testid="send-mode-btn"]')?.click()
      rootEl.querySelector('[data-testid="locale-toggle-btn"]')?.click()
      rootEl.querySelector('[data-testid="pane-bar-pos-btn"]')?.click()
      rootEl.querySelector('[data-testid="auto-inline-btn"]')?.click()
      await sleep(120)
      await flushMicrotasks(12)
    })

    const persistedPrefs = JSON.parse(await fsp.readFile(path.join(dataDir, 'ui-prefs.json'), 'utf8')) as Record<string, string>
    assert.equal(persistedPrefs[webMod.PREF_KEY_SEND_MODE], 'context')
    assert.equal(persistedPrefs[webMod.PREF_KEY_LOCALE], 'en')
    assert.equal(persistedPrefs[webMod.PREF_KEY_PANE_BAR_POS], 'top')
    assert.equal(persistedPrefs[webMod.PREF_KEY_AUTO_INLINE_BAR], 'off')
    assert.ok(rootEl.querySelector('aside.ms-pane-bar.is-top'), '侧栏状态条位置应切换至顶部')

    // 切换页签，验证 MapV2 / Skills / Checks / Settings 全 5 页签原生 React.lazy 懒加载，零 TransitionPanel 与零 /legacy 按钮
    await React.act(async () => {
      rootEl.querySelector('[data-tab-id="map-v2"]')?.click()
      await sleep(30)
      await flushMicrotasks(12)
    })
    assert.ok(rootEl.querySelector('[data-feature-tab="map-v2"]'), 'React.lazy 应渲染原生探索地图 V2 页签')

    await React.act(async () => {
      rootEl.querySelector('[data-tab-id="skills"]')?.click()
      await sleep(30)
      await flushMicrotasks(12)
    })
    assert.ok(rootEl.querySelector('[data-feature-tab="skills"]'), 'React.lazy 应渲染原生双语技能页签')

    await React.act(async () => {
      rootEl.querySelector('[data-tab-id="checks"]')?.click()
      await sleep(25)
      await flushMicrotasks(12)
    })
    assert.ok(rootEl.querySelector('[data-feature-tab="checks"]'), 'React.lazy 应渲染环境检查页签')

    await React.act(async () => {
      rootEl.querySelector('[data-tab-id="settings"]')?.click()
      await sleep(25)
      await flushMicrotasks(12)
    })
    assert.ok(rootEl.querySelector('[data-feature-tab="settings"]'), 'React.lazy 应渲染设置页签')
    assert.equal(rootEl.querySelector('[data-tab-id="vc"]'), null, '已移除 vc 页签，不应出现在顶栏')
    assert.equal(rootEl.querySelector('[data-transition-tab]'), null, '全壳层不得再出现任何 TransitionPanel 过渡面板')
    assert.equal(rootEl.querySelector('[data-testid="legacy-self-btn"]'), null, '壳层不得再包含 /legacy 跳转按钮')
    assert.equal(rootEl.querySelector('[data-testid="legacy-blank-btn"]'), null, '壳层不得再包含新窗口打开经典版按钮')

    // 验证快捷键礼让：非输入元素上按 Ctrl+B 不被拦截且冒泡到 window
    const shellRoot = rootEl.querySelector('.ms-shell-root')
    assert.ok(shellRoot)
    const windowSawKeys: string[] = []
    win.addEventListener('keydown', (ev) => {
      const ke = ev as unknown as { key: string; defaultPrevented: boolean }
      if (!ke.defaultPrevented) windowSawKeys.push(ke.key)
    })
    const ctrlB = new MiniKeyboardEvent('keydown', { key: 'b', code: 'KeyB', ctrlKey: true })
    shellRoot.dispatchEvent(ctrlB)
    assert.equal(ctrlB.defaultPrevented, false, '非输入区不得拦截宿主全局修饰快捷键')
    assert.deepEqual(windowSawKeys, ['b'])

    // 确保切页签期间产生的异步请求已全部落定，避免旧请求 200 回包在模拟断连后误复位 connectionStatus
    const settleDeadline = Date.now() + 800
    while (inFlightFetchCount > 0 && Date.now() < settleDeadline) {
      await React.act(async () => {
        await sleep(15)
        await flushMicrotasks()
      })
    }

    // 验证 503 断连触发健康探测退避，并在服务端恢复后自动重同步
    simulateOutage = true
    await React.act(async () => {
      await sync.pollOnce()
      await flushMicrotasks()
    })
    assert.equal(store.getState().view.connectionStatus, 'reconnecting')
    const probeDeadline = Date.now() + 800
    while (healthProbeTimes.length < 2 && Date.now() < probeDeadline) {
      await React.act(async () => {
        await sleep(25)
      })
    }
    assert.ok(healthProbeTimes.length >= 2, '断连期间应自动执行健康探测退避轮询')

    simulateOutage = false
    const reconnectDeadline = Date.now() + 1000
    while (store.getState().view.connectionStatus !== 'connected' && Date.now() < reconnectDeadline) {
      await React.act(async () => {
        await sleep(25)
        await flushMicrotasks()
      })
    }
    assert.equal(store.getState().view.connectionStatus, 'connected', '健康检查恢复 200 后应自动切回 connected 并重同步')

    // 验证写后即时合入 applyWriteRev：在真实 Sidecar 建票后无需等轮询即可刷新投影
    const beforeWriteRev = store.getWorkspaceBucket(wsDir)?.rev ?? 0
    const createdTicket = await api.call('/api/v1/tickets.create', {
      cwd: wsDir,
      kind: 'issue',
      title: 'Phase2 T4 Immediate Write Rev Ticket',
    })
    assert.equal(createdTicket.ok, true)
    await React.act(async () => {
      await sync.applyWriteRev(wsDir)
      await flushMicrotasks()
    })
    const afterWriteBucket = store.getWorkspaceBucket(wsDir)
    assert.ok((afterWriteBucket?.rev ?? 0) > beforeWriteRev, 'applyWriteRev 应推进工作区 rev')
    const afterIssues = (afterWriteBucket?.snapshot?.issues as Array<{ title?: string }>) || []
    assert.equal(
      afterIssues.some((iss) => String(iss.title || '').includes('Phase2 T4 Immediate Write Rev Ticket')),
      true,
      'applyWriteRev 后无需等待后台轮询即可在投影中看到新建工单',
    )
  })

  it('5. window.sidecar.* 原生宿主桥（900ms 竞速、replaceArtifactComment 防堆叠、setTabTitle、首行标题新会话）与 YAML i18n', async () => {
    // 5a. 900ms 超时竞速防阻塞
    const stalledHost = webMod.createSidecarHostBridge({
      initTimeoutMs: 25,
      sidecarApi: {
        getWorkspaceUris: () => new Promise<string[]>(() => {}),
      },
    })
    const t0 = Date.now()
    const timedOutWorkspaces = await stalledHost.initWorkspaces()
    assert.deepEqual(timedOutWorkspaces, [])
    assert.ok(Date.now() - t0 < 300, 'getWorkspaceUris 挂起时应按超时竞速快速回退空列表')
    stalledHost.dispose()

    // 5b. URI 解码、setTabTitle、openFile、openExternal 与 replaceArtifactComment 防重复堆叠
    const calls: string[] = []
    const added: Array<Record<string, unknown>> = []
    const replaced: Array<Record<string, unknown>> = []
    const started: Array<{ message: string; title?: string }> = []
    const tabTitles: Array<string | null> = []
    const auxPaneReqs: Array<Record<string, unknown>> = []
    const openedExternals: string[] = []
    let removeCommentCb: ((id: string) => void) | null = null

    const host = webMod.createSidecarHostBridge({
      windowOpen: (url) => { openedExternals.push(url); return null },
      sidecarApi: {
        conversationId: 'conv-123',
        getWorkspaceUris: async () => ['file:///D:/Code/my%20repo', 'file://wsl.localhost/Ubuntu/home/u/proj'],
        agent: {
          sendMessage: async (msg, cid) => { calls.push(`send:${cid}:${msg}`); return { ok: true } },
          startConversation: async (msg, title) => { started.push({ message: msg, title }); return { ok: true } },
        },
        ui: {
          setTabTitle: (t) => tabTitles.push(t),
          toggleAuxPane: (req) => auxPaneReqs.push(req),
          addArtifactComment: (payload) => added.push(payload),
          replaceArtifactComment: (payload) => replaced.push(payload),
          onArtifactCommentRemoved: (fn) => { removeCommentCb = fn; return () => { removeCommentCb = null } },
        },
      },
    })

    const decoded = await host.initWorkspaces()
    assert.deepEqual(decoded, ['D:/Code/my repo', '//wsl.localhost/Ubuntu/home/u/proj'])

    host.setTabTitle('mattpocock-skills-deck')
    host.setTabTitle(null)
    assert.deepEqual(tabTitles, ['mattpocock-skills-deck', null])

    assert.equal(host.openFile('D:\\Code\\my repo\\README.md'), true)
    assert.deepEqual(auxPaneReqs, [{ tabType: 'fileView', uri: 'file:///D:/Code/my%20repo/README.md' }])

    assert.equal(host.openExternal('https://github.com/mm-zcx/dsh-mattpocock-skills-deck'), true)
    assert.equal(host.openExternal('javascript:alert(1)'), false)
    assert.deepEqual(openedExternals, ['https://github.com/mm-zcx/dsh-mattpocock-skills-deck'])

    const ctx1 = await host.replaceOrAddContext('First context body', { label: 'Ticket #1', cwd: 'D:\\Code\\my repo' })
    const ctx2 = await host.replaceOrAddContext('Updated context body', { label: 'Ticket #1', cwd: 'D:\\Code\\my repo' })
    assert.equal(ctx1.via, 'add-context')
    assert.equal(ctx2.via, 'replace-context')
    assert.equal(ctx2.id, ctx1.id, '连续附上下文必须原地替换同一个胶囊 id 而不重复堆叠')
    assert.equal(added.length, 1)
    assert.equal(replaced.length, 1)

    // 宿主通知胶囊已被发送或移除后，下一次应重新 addArtifactComment 并分配新 id
    removeCommentCb?.(ctx1.id!)
    const ctx3 = await host.replaceOrAddContext('Third context body', { label: 'Ticket #2', cwd: 'D:\\Code\\my repo' })
    assert.equal(ctx3.via, 'add-context')
    assert.notEqual(ctx3.id, ctx1.id)
    assert.equal(added.length, 2)

    await host.startConversation('请处理这张票', '[#42] 修复侧栏')
    assert.equal(started.length, 1)
    assert.ok(started[0].message.startsWith('[#42] 修复侧栏\n\n请处理这张票'), '新会话首行必须自带清晰语义标题')

    // 5c. YAML 生成 ESM 国际化与提示词渲染
    assert.equal(webMod.tr('zh', 'panel.tabChecks'), '环境检查')
    assert.equal(webMod.tr('en', 'panel.tabChecks'), 'Checks')
    const renderedPrompt = webMod.renderPrompt('en', 'tpl.fix', { url: 'https://example.com/issues/42' })
    assert.ok(renderedPrompt.includes('https://example.com/issues/42'))
    assert.ok(renderedPrompt.includes('/implement'))

    // 5d. 稳定语义多文件分包构建实测：调用 buildNativeWebBundle 产出轻量入口、独立 CSS 与确定性懒加载分包
    const outDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-p2-t4-esbuild-'))
    try {
      const bundleRes = await buildNativeWebBundle({
        rootDir: REPO_ROOT,
        outDir,
        buildId: 'p2-t4-test',
        minify: true,
      })
      assert.equal(bundleRes.buildId, 'p2-t4-test')
      assert.ok(bundleRes.indexHtmlBytes > 0 && bundleRes.indexHtmlBytes < 5 * 1024, 'index.html 必须严格小于 5 KiB')
      const relPaths = bundleRes.files.map((f) => f.path)
      assert.equal(relPaths.includes('index.html'), true, '应产出 index.html')
      assert.equal(relPaths.includes('assets/app.js'), true, '应产出主入口 JS assets/app.js')
      assert.equal(relPaths.includes('assets/app.css'), true, '应产出主样式 CSS assets/app.css')
      assert.equal(relPaths.includes('assets/chunks/tab-board.js'), true, '应产出任务板懒加载分包 assets/chunks/tab-board.js')
      assert.equal(relPaths.includes('assets/chunks/tab-map-v2.js'), true, '应产出探索地图 V2 懒加载分包 assets/chunks/tab-map-v2.js')
      assert.equal(relPaths.includes('assets/chunks/tab-skills.js'), true, '应产出双语技能懒加载分包 assets/chunks/tab-skills.js')
      assert.equal(relPaths.includes('assets/chunks/tab-checks.js'), true, '应产出环境检查懒加载分包 assets/chunks/tab-checks.js')
      assert.equal(relPaths.includes('assets/chunks/tab-settings.js'), true, '应产出设置懒加载分包 assets/chunks/tab-settings.js')
      assert.equal(relPaths.includes('assets/chunks/tab-vc.js'), false, '移除 Git 版本管理后不应产出 tab-vc.js')
      assert.equal(
        relPaths.some((p) => p.includes('__esbuild_')),
        false,
        '产出文件名不得包含 __esbuild_ 临时名或内容哈希',
      )
      assert.equal(bundleRes.chunks.length, 5, '应拆出全部 5 组业务页签经典懒加载分包')
      const indexHtml = await fsp.readFile(path.join(outDir, 'index.html'), 'utf8')
      assert.ok(indexHtml.includes('<script src="/preload.js"></script>'))
      assert.ok(indexHtml.includes('/assets/app.css?v=p2-t4-test'))
      assert.ok(indexHtml.includes('/assets/app.js?v=p2-t4-test'))
    } finally {
      await fsp.rm(outDir, { recursive: true, force: true }).catch(() => {})
    }

    host.dispose()
  })
})
