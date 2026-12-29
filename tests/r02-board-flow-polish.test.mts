/**
 * tests/r02-board-flow-polish.test.mts
 *
 * R02 任务板完整操作动线体验优化单测（真实 React 19 组件树 + 轻量 DOM 夹具）：
 *   1. 筛选栏与空态区分：激活筛选计数与可移除汇总条、搜索框内清空与 Escape 清空、
 *      选中标签置顶不折叠、区分「仓库本来为空」「全部已关闭」「筛选为 0 条」三种空态；
 *      同时核验探索地图/规格容器的内联边框色契约未被破坏。
 *   2. 新建工单表单：打开自动聚焦标题、空标题贴身报错并拉回焦点、保留类型标签提醒、
 *      同步防重复提交与提交中禁用、正文 Ctrl+Enter 提交、有草稿关闭/Escape 确认防误丢。
 *   3. 详情页与评论区：Ctrl+Enter/Cmd+Enter 快捷提交且跳过输入法组词态、失败不清空草稿并贴身报错、
 *      分票评论草稿隔离不串票且返回再开可恢复、返回列表保留滚动位置与焦点、Escape 返回列表。
 *   4. 标签配色抽屉：非法色值行级报错与底部汇总、单行还原、未保存离开/Escape 二次确认、
 *      批量保存成功语义提示、部分失败保留未落盘草稿色值。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import { registerHooks } from 'node:module'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

// Node 24 直接转译 .tsx，使测试能真实渲染任务板 React 19 组件树。
let tsxHookReady = false
if (!tsxHookReady) {
  tsxHookReady = true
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
          // 忽略非 file: URL 上下文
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
// 轻量零依赖 DOM 夹具（支持 activeElement / focus / window keydown / closest）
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

  getPropertyValue(name: string): string {
    return this.props.get(camelToKebab(name)) ?? ''
  }

  setProperty(name: string, value: string): void {
    const key = camelToKebab(name)
    if (!value) this.props.delete(key)
    else this.props.set(key, String(value))
  }

  removeProperty(name: string): void {
    this.props.delete(camelToKebab(name))
  }
}

class MiniClassList {
  private readonly host: MiniElement
  constructor(host: MiniElement) { this.host = host }
  private list(): string[] {
    return (this.host.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)
  }
  contains(cls: string): boolean { return this.list().includes(cls) }
  add(...tokens: string[]): void {
    const s = new Set(this.list())
    for (const t of tokens) if (t) s.add(t)
    this.host.setAttribute('class', Array.from(s).join(' '))
  }
  remove(...tokens: string[]): void {
    const s = new Set(this.list())
    for (const t of tokens) s.delete(t)
    this.host.setAttribute('class', Array.from(s).join(' '))
  }
}

function matchSingleSelector(el: MiniElement, sel: string): boolean {
  const s = sel.trim()
  if (!s) return false
  let rest = s
  const tagMatch = rest.match(/^[a-zA-Z0-9-]+/)
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false
    rest = rest.slice(tagMatch[0].length)
  }
  const attrRe = /\[([^\]=]+)(?:="([^"]*)")?\]/g
  let m: RegExpExecArray | null
  while ((m = attrRe.exec(rest)) !== null) {
    const attrName = m[1]
    const expected = m[2]
    if (!el.hasAttribute(attrName)) return false
    if (expected !== undefined && el.getAttribute(attrName) !== expected) return false
  }
  rest = rest.replace(attrRe, '')
  const classMatches = rest.match(/\.[a-zA-Z0-9_-]+/g)
  if (classMatches) {
    for (const cm of classMatches) {
      if (!el.classList.contains(cm.slice(1))) return false
    }
  }
  rest = rest.replace(/\.[a-zA-Z0-9_-]+/g, '')
  const idMatch = rest.match(/#([a-zA-Z0-9_-]+)/)
  if (idMatch && el.getAttribute('id') !== idMatch[1]) return false
  return true
}

function matchesSelectorChain(el: MiniElement, selector: string): boolean {
  const parts = selector.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return false
  if (!matchSingleSelector(el, parts[parts.length - 1])) return false
  let cur: MiniNode | null = el.parentNode
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    let found = false
    while (cur) {
      if (cur.nodeType === 1 && matchSingleSelector(cur as MiniElement, parts[i])) {
        found = true
        cur = cur.parentNode
        break
      }
      cur = cur.parentNode
    }
    if (!found) return false
  }
  return true
}

class MiniNode {
  nodeType = 0
  parentNode: MiniNode | null = null
  childNodes: MiniNode[] = []
  ownerDocument: MiniDocument
  _listeners = new Map<string, Array<{ fn: EventListenerFn; capture: boolean }>>()

  constructor(ownerDocument: MiniDocument) {
    this.ownerDocument = ownerDocument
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
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join('') }
  set textContent(v: string) {
    for (const c of [...this.childNodes]) c.parentNode = null
    this.childNodes = []
    if (v) this.appendChild(new MiniText(this.ownerDocument, String(v)))
  }

  appendChild<T extends MiniNode>(node: T): T {
    if (node.nodeType === 11) {
      for (const item of [...node.childNodes]) this.appendChild(item)
      return node
    }
    if (node.parentNode) node.parentNode.removeChild(node)
    node.parentNode = this
    this.childNodes.push(node)
    return node
  }
  insertBefore<T extends MiniNode>(node: T, ref: MiniNode | null): T {
    if (node.nodeType === 11) {
      for (const item of [...node.childNodes]) this.insertBefore(item, ref)
      return node
    }
    if (!ref) return this.appendChild(node)
    if (node.parentNode) node.parentNode.removeChild(node)
    const idx = this.childNodes.indexOf(ref)
    if (idx < 0) return this.appendChild(node)
    node.parentNode = this
    this.childNodes.splice(idx, 0, node)
    return node
  }
  removeChild<T extends MiniNode>(node: T): T {
    const idx = this.childNodes.indexOf(node)
    if (idx >= 0) {
      this.childNodes.splice(idx, 1)
      node.parentNode = null
    }
    return node
  }
  replaceChild<T extends MiniNode>(newChild: MiniNode, oldChild: T): T {
    this.insertBefore(newChild, oldChild)
    this.removeChild(oldChild)
    return oldChild
  }
  remove(): void { this.parentNode?.removeChild(this) }
  contains(node: MiniNode | null): boolean {
    let cur = node
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
  }
  addEventListener(type: string, fn: EventListenerFn, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const arr = this._listeners.get(type) ?? []
    arr.push({ fn, capture })
    this._listeners.set(type, arr)
  }
  removeEventListener(type: string, fn: EventListenerFn, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const arr = this._listeners.get(type)
    if (!arr) return
    this._listeners.set(type, arr.filter((x) => !(x.fn === fn && x.capture === capture)))
  }
  dispatchEvent(ev: MiniEvent): boolean {
    if (!ev.target) ev.target = this
    const chain: Array<MiniNode | MiniWindow> = []
    let cur: MiniNode | null = this
    while (cur) {
      chain.push(cur)
      cur = cur.parentNode
    }
    const win = this.ownerDocument?.defaultView
    if (win) chain.push(win)

    for (let i = chain.length - 1; i >= 0; i -= 1) {
      if (ev.propagationStopped) break
      const node = chain[i]
      ev.currentTarget = node
      const list = node._listeners.get(ev.type) ?? []
      for (const item of [...list]) {
        if (!item.capture) continue
        item.fn(ev)
        if (ev.propagationStopped) break
      }
    }
    const limit = ev.bubbles ? chain.length : 1
    for (let i = 0; i < limit; i += 1) {
      if (ev.propagationStopped) break
      const node = chain[i]
      ev.currentTarget = node
      const list = node._listeners.get(ev.type) ?? []
      for (const item of [...list]) {
        if (item.capture) continue
        item.fn(ev)
        if (ev.propagationStopped) break
      }
    }
    return !ev.defaultPrevented
  }
}

class MiniText extends MiniNode {
  data: string
  constructor(doc: MiniDocument, data: string) {
    super(doc)
    this.nodeType = 3
    this.data = data
  }
  override get textContent(): string { return this.data }
  override set textContent(v: string) { this.data = String(v ?? '') }
  get nodeValue(): string { return this.data }
  set nodeValue(v: string) { this.data = String(v ?? '') }
}

class MiniEvent {
  type: string
  bubbles: boolean
  cancelable: boolean
  defaultPrevented = false
  propagationStopped = false
  target: unknown = null
  currentTarget: unknown = null
  key = ''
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
  stopImmediatePropagation(): void { this.propagationStopped = true }
}

type EventListenerFn = (ev: MiniEvent) => void

class MiniElement extends MiniNode {
  tagName: string
  nodeName: string
  namespaceURI = 'http://www.w3.org/1999/xhtml'
  style = new MiniStyle()
  classList: MiniClassList
  scrollTop = 0
  private readonly attrs = new Map<string, string>()
  private _value = ''
  private _disabled = false
  private _readOnly = false
  private _hidden = false

  constructor(doc: MiniDocument, tagName: string) {
    super(doc)
    this.nodeType = 1
    this.tagName = tagName.toUpperCase()
    this.nodeName = this.tagName
    this.classList = new MiniClassList(this)
  }

  get id(): string { return this.attrs.get('id') ?? '' }
  set id(v: string) { this.setAttribute('id', v) }
  get className(): string { return this.attrs.get('class') ?? '' }
  set className(v: string) { this.setAttribute('class', v) }
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
  get type(): string { return this.attrs.get('type') ?? (this.tagName === 'TEXTAREA' ? 'textarea' : '') }
  set type(v: string) { this.setAttribute('type', v) }
  get options(): MiniElement[] { return this.querySelectorAll('option') }
  get selectedOptions(): MiniElement[] { return this.options.filter((o) => o.hasAttribute('selected')) }
  get disabled(): boolean { return this._disabled }
  set disabled(v: boolean) {
    this._disabled = Boolean(v)
    if (this._disabled) this.attrs.set('disabled', '')
    else this.attrs.delete('disabled')
  }
  get readOnly(): boolean { return this._readOnly }
  set readOnly(v: boolean) {
    this._readOnly = Boolean(v)
    if (this._readOnly) this.attrs.set('readonly', '')
    else this.attrs.delete('readonly')
  }
  get hidden(): boolean { return this._hidden }
  set hidden(v: boolean) {
    this._hidden = Boolean(v)
    if (this._hidden) this.attrs.set('hidden', '')
    else this.attrs.delete('hidden')
  }
  get tabIndex(): number {
    const raw = this.attrs.get('tabindex')
    return raw ? Number(raw) : -1
  }
  set tabIndex(v: number) { this.setAttribute('tabindex', String(v)) }

  getAttribute(name: string): string | null { return this.attrs.get(name.toLowerCase()) ?? null }
  hasAttribute(name: string): boolean { return this.attrs.has(name.toLowerCase()) }
  setAttribute(name: string, value: string): void {
    const k = name.toLowerCase()
    this.attrs.set(k, String(value))
    if (k === 'disabled') this._disabled = true
    if (k === 'readonly') this._readOnly = true
    if (k === 'hidden') this._hidden = true
    if (k === 'value') this._value = String(value)
  }
  removeAttribute(name: string): void {
    const k = name.toLowerCase()
    this.attrs.delete(k)
    if (k === 'disabled') this._disabled = false
    if (k === 'readonly') this._readOnly = false
    if (k === 'hidden') this._hidden = false
  }
  focus(): void {
    this.ownerDocument.activeElement = this
    this.dispatchEvent(new MiniEvent('focus', { bubbles: false }))
    this.dispatchEvent(new MiniEvent('focusin', { bubbles: true }))
  }
  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body
    this.dispatchEvent(new MiniEvent('blur', { bubbles: false }))
    this.dispatchEvent(new MiniEvent('focusout', { bubbles: true }))
  }
  click(): void {
    if (this._disabled) return
    this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }))
  }
  closest(selector: string): MiniElement | null {
    let cur: MiniNode | null = this
    while (cur) {
      if (cur.nodeType === 1 && matchesSelectorChain(cur as MiniElement, selector)) return cur as MiniElement
      cur = cur.parentNode
    }
    return null
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = []
    const walk = (n: MiniNode): void => {
      for (const child of n.childNodes) {
        if (child.nodeType === 1) {
          const el = child as MiniElement
          if (matchesSelectorChain(el, selector)) out.push(el)
          walk(el)
        }
      }
    }
    walk(this)
    return out
  }
  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

class MiniInputElement extends MiniElement {
  override get value(): string { return super.value }
  override set value(v: string) { super.value = v }
}

class MiniTextAreaElement extends MiniElement {
  override get value(): string { return super.value }
  override set value(v: string) { super.value = v }
}

class MiniDocument extends MiniNode {
  override nodeType = 9
  defaultView: MiniWindow | null = null
  body: MiniElement
  documentElement: MiniElement
  activeElement: MiniElement | null = null
  oninput: null = null

  constructor() {
    super(null as unknown as MiniDocument)
    this.ownerDocument = this
    this.documentElement = new MiniElement(this, 'html')
    this.body = new MiniElement(this, 'body')
    this.documentElement.appendChild(this.body)
    this.activeElement = this.body
  }
  createElement(tag: string): MiniElement {
    const t = tag.toLowerCase()
    if (t === 'input') return new MiniInputElement(this, tag)
    if (t === 'textarea') return new MiniTextAreaElement(this, tag)
    return new MiniElement(this, tag)
  }
  createElementNS(_ns: string, tag: string): MiniElement { return this.createElement(tag) }
  createTextNode(text: string): MiniText { return new MiniText(this, text) }
  createDocumentFragment(): MiniNode {
    const frag = new MiniNode(this)
    frag.nodeType = 11
    return frag
  }
  querySelector(selector: string): MiniElement | null { return this.documentElement.querySelector(selector) }
}

class MiniWindow {
  document = new MiniDocument()
  HTMLInputElement = MiniInputElement
  HTMLTextAreaElement = MiniTextAreaElement
  HTMLIFrameElement = class {}
  ShadowRoot = class {}
  HTMLElement = MiniElement
  Element = MiniElement
  Node = MiniNode
  Event = MiniEvent
  oninput: null = null
  _listeners = new Map<string, Array<{ fn: EventListenerFn; capture: boolean }>>()
  getSelection(): { anchorNode: null; anchorOffset: number; focusNode: null; focusOffset: number } {
    return { anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 }
  }

  constructor() {
    this.document.defaultView = this
  }
  addEventListener(type: string, fn: EventListenerFn, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const arr = this._listeners.get(type) ?? []
    arr.push({ fn, capture })
    this._listeners.set(type, arr)
  }
  removeEventListener(type: string, fn: EventListenerFn, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const arr = this._listeners.get(type)
    if (!arr) return
    this._listeners.set(type, arr.filter((x) => !(x.fn === fn && x.capture === capture)))
  }
  dispatchKeyDown(init: Record<string, unknown>, target?: MiniElement | null): MiniEvent {
    const ev = new MiniEvent('keydown', { bubbles: true, cancelable: true, ...init })
    const el = target ?? this.document.activeElement ?? this.document.body
    el.dispatchEvent(ev)
    return ev
  }
}

async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve()
}

async function setReactValue(
  el: MiniElement,
  nextValue: string,
  act: (fn: () => Promise<void> | void) => Promise<void>,
): Promise<void> {
  const proto = el instanceof MiniTextAreaElement ? MiniTextAreaElement.prototype : MiniInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  await act(async () => {
    const tracker = (el as unknown as { _valueTracker?: { setValue: (v: string) => void } })._valueTracker
    const prev = el.value
    if (setter) setter.call(el, nextValue)
    else el.value = nextValue
    if (tracker) tracker.setValue(prev)
    el.dispatchEvent(new MiniEvent('input', { bubbles: true }))
    el.dispatchEvent(new MiniEvent('change', { bubbles: true }))
    await flush(2)
  })
}

function installGlobalDom(): { win: MiniWindow; restore: () => void } {
  const win = new MiniWindow()
  const g = globalThis as Record<string, unknown>
  const prev = new Map<string, unknown>()
  const entries: Record<string, unknown> = {
    window: win,
    document: win.document,
    HTMLElement: MiniElement,
    HTMLInputElement: MiniInputElement,
    HTMLTextAreaElement: MiniTextAreaElement,
    Element: MiniElement,
    Node: MiniNode,
    Event: MiniEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  for (const [k, v] of Object.entries(entries)) {
    prev.set(k, g[k])
    g[k] = v
  }
  return {
    win,
    restore: () => {
      for (const [k, v] of prev.entries()) {
        if (v === undefined) delete g[k]
        else g[k] = v
      }
    },
  }
}

function makeTr(): (key: string, vars?: Record<string, unknown>) => string {
  const map: Record<string, string> = {
    'list.all': '全部',
    'list.back': '返回列表',
    'list.none': '暂无',
    'list.loading': '加载中…',
    'list.refreshing': '刷新中…',
    'list.collapse': '收起',
    'list.filterActive': '当前过滤：',
    'list.filterClear': '清除全部',
    'list.filterRemoveAria': '移除过滤 {name}',
    'list.state.all': '全部',
    'list.state.closed': '已关闭',
    'board.stateOpen': '开放',
    'board.searchAria': '搜索工单',
    'board.searchPlaceholder': '按编号、标题或标签搜索…',
    'board.newTicket': '新建',
    'nav.takeable': '可接',
    'nav.bug': '故障',
    'nav.triage': '待诊断',
    'nav.refresh': '刷新',
    'nav.refreshTip': '刷新',
    'panel.noRepo': '未绑定仓库',
    'panel.submitting': '提交中…',
    'panel.submitted': '已提交',
    'env.formSubmit': '提交',
    'switch.cancel': '取消',
    'type.issue': '工单',
    'type.spec': '规格',
    'type.map': '地图',
    'create.kindGroupAria': '工单类型',
    'create.scopeTypeAria': '归属目录类型',
    'create.scopeEffort': '工作单元目录',
    'create.scopeFeature': '规格功能目录',
    'create.scopeEffortPlaceholder': '可选：工作单元',
    'create.scopeFeaturePlaceholder': '可选：规格功能',
    'card.map': '地图',
    'card.closedSeal': '已关闭',
    'card.openState': '开放',
    'card.context': '附上下文',
    'card.newSession': '新会话',
    'card.cardWall': '卡片墙',
    'card.moreActions': '更多操作',
    'card.blockedBy': '被 {n} 项阻塞',
    'card.claimedBy': '{n}',
    'detail.closeBtn': '关闭',
    'detail.reopenBtn': '重开',
    'detail.viewOnTracker': '打开原票',
    'detail.blockedPrefix': '被阻塞 · ',
    'detail.noBody': '无描述',
    'detail.addLabelPlaceholder': '添加标签…',
    'detail.addLabelBtn': '标签',
    'detail.noComments': '无评论',
    'detail.cmtPlaceholder': '写下评论（Ctrl+Enter 发送）',
    'detail.cmtSend': '发送',
    'detail.cmtSending': '发送中…',
    'detail.commentsTitle': '评论 ({n})',
    'lc.title': '标签配色',
    'lc.entryTip': '标签配色',
    'lc.retry': '重试',
    'lc.exit': '退出',
    'lc.save': '保存',
    'lc.saving': '保存中…',
    'lc.loading': '读取中…',
    'lc.emptyTitle': '还没有标签',
    'lc.emptyDesc': '暂无标签。',
    'lc.uncolored': '未配色',
    'lc.colorValue': '颜色值',
    'lc.swatchTip': '选择颜色',
    'lc.hexFormat': '请填 6 位十六进制颜色，例如 #8b5cf6。',
    'lc.saveNone': '没有可保存的改动。',
    'lc.savedAll': '保存结束：{a} 个标签的颜色都已保存。',
    'lc.savedSome': '保存结束：{a} 个标签已保存，{f} 个未保存。',
    'lc.savedNone': '保存失败：{f} 个标签都未保存成功。',
  }
  return (key, vars) => {
    let out = map[key] ?? key
    if (vars) {
      for (const [k, v] of Object.entries(vars)) out = out.replace(`{${k}}`, String(v ?? ''))
    }
    return out
  }
}

describe('R02 任务板完整操作动线体验优化', () => {
  it('筛选栏支持计数重置/搜索内清空/Escape清空/选中标签置顶，且区分三种空态并保留地图与规格边框色契约', async (t) => {
    const { win, restore } = installGlobalDom()
    const React = await import('react')
    const ReactDOMClient = await import('react-dom/client')
    const { createClientStore } = await import('../src/web/state/store.js')
    const { BoardFeature } = await import('../src/web/features/board/index.js')

    const cwd = 'd:\\demo\\r02-filters'
    const store = createClientStore({ initialTab: 'board' })
    store.setActiveWorkspace(cwd, 'follow', 1)

    const manyLabels = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'iota', 'kappa-pinned']
    store.applySnapshotRead(cwd, {
      cwd,
      rev: 1,
      backendId: 'markdown',
      updatedAt: Date.now(),
      snapshot: {
        maps: [{ key: '01', effortId: 'm1', type: 'map', state: 'OPEN', title: 'Exploration Map One', labels: ['wayfinder:map'] }],
        issues: [
          { key: '02', effortId: 's1', type: 'spec', state: 'OPEN', title: 'Spec Container One', labels: ['alpha'] },
          { key: '03', effortId: 'e1', type: 'issue', state: 'OPEN', title: 'Open Task', labels: ['kappa-pinned', 'ready-for-agent'] },
          { key: '04', effortId: 'e1', type: 'issue', state: 'CLOSED', title: 'Closed Task', labels: ['beta'] },
        ],
        labels: manyLabels.map((name) => ({ name, color: '2563eb' })),
      },
    })

    const mainEl = win.document.createElement('div')
    mainEl.className = 'ms-main'
    const mount = win.document.createElement('div')
    mainEl.appendChild(mount)
    win.document.body.appendChild(mainEl)
    const root = ReactDOMClient.createRoot(mount as unknown as HTMLElement)
    t.after(async () => { await React.act(async () => { root.unmount() }); restore() })

    const api = { getSwitchEpoch: () => 1, call: async () => ({ ok: true, data: {} }) }
    const sync = { refreshCurrent: async () => {}, applyWriteRev: async () => {} }
    const host = { openExternal: () => {}, openFile: () => {} }

    await React.act(async () => {
      root.render(React.createElement(BoardFeature, {
        store,
        api: api as never,
        sync: sync as never,
        host: host as never,
        locale: 'zh',
        tr: makeTr() as never,
        renderPrompt: ((id: string) => id) as never,
        activeCwd: cwd,
        flashToast: () => {},
        deliverPrompt: async () => ({ ok: true } as never),
        navigateTab: () => {},
      }))
      await flush()
    })

    // 1. 保留探索地图与规格容器内联边框色契约
    assert.equal(mount.querySelector('[data-ticket-key="01"]')?.style.getPropertyValue('border-color'), 'var(--ms-map-purple)')
    assert.equal(mount.querySelector('[data-ticket-key="02"]')?.style.getPropertyValue('border-color'), 'var(--ms-spec-blue)')

    // 2. 选中超过前 8 个上限的标签仍可见（置顶展示），且激活筛选计数条准确
    await React.act(async () => {
      store.updateWorkspaceDraft(cwd, { filterLabels: ['kappa-pinned'] })
      await flush()
    })
    assert.ok(mount.querySelector('[data-testid="label-filter-kappa-pinned"]'), '选中的靠后标签必须置顶保持可见')
    assert.ok(mount.querySelector('[data-testid="board-clear-filters-btn"]')?.textContent.includes('(1)'))
    assert.ok(mount.querySelector('[data-testid="board-active-filters"]')?.textContent.includes('kappa-pinned'))

    // 3. 搜索框内清空按钮与 Escape 只清空搜索，保留已选标签筛选
    const searchInput = mount.querySelector('[data-testid="board-search-input"]') as MiniInputElement
    await setReactValue(searchInput, 'no-such-ticket', React.act)
    assert.equal(mount.querySelector('[data-testid="board-empty"]')?.getAttribute('data-empty-kind'), 'filtered-empty')
    assert.ok(mount.querySelector('[data-testid="board-empty-reset-btn"]'), '筛选为 0 条时应展示一键重置按钮')

    await React.act(async () => {
      searchInput.dispatchEvent(new MiniEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await flush()
    })
    assert.equal(searchInput.value, '', 'Escape 应清空搜索框')
    assert.deepEqual(store.getWorkspaceDraft(cwd).filterLabels, ['kappa-pinned'], 'Escape 只清空搜索，保留其他筛选条件')

    await setReactValue(searchInput, 'zzz', React.act)
    await React.act(async () => {
      mount.querySelector('[data-testid="board-search-clear-btn"]')?.click()
      await flush()
    })
    assert.equal(searchInput.value, '')
    assert.deepEqual(store.getWorkspaceDraft(cwd).filterLabels, ['kappa-pinned'])

    // 一键重置清空所有条件
    await React.act(async () => {
      mount.querySelector('[data-testid="board-clear-filters-btn"]')?.click()
      await flush()
    })
    assert.equal(store.getWorkspaceDraft(cwd).filterLabels.length, 0)
    assert.ok(mount.querySelector('[data-ticket-key="01"]'))

    // 4. 仅存在已关闭工单（默认开放视角为 0 条）应区分 all-closed-empty 并支持一键查看全部
    await React.act(async () => {
      store.applySnapshotRead(cwd, {
        cwd,
        rev: 2,
        backendId: 'markdown',
        updatedAt: Date.now(),
        snapshot: {
          maps: [],
          issues: [{ key: '10', effortId: 'e1', type: 'issue', state: 'CLOSED', title: 'Only Closed', labels: [] }],
        },
      })
      await flush()
    })
    assert.equal(mount.querySelector('[data-testid="board-empty"]')?.getAttribute('data-empty-kind'), 'all-closed-empty')
    assert.ok(mount.querySelector('[data-testid="board-empty-show-all-btn"]'))
    await React.act(async () => {
      mount.querySelector('[data-testid="board-empty-show-all-btn"]')?.click()
      await flush()
    })
    assert.ok(mount.querySelector('[data-ticket-key="10"]'))

    // 5. 仓库本来就是空的（0 条记录）不应显示无意义的筛选清除按钮
    await React.act(async () => {
      store.updateWorkspaceDraft(cwd, { filterState: 'open', filterLabels: [], searchQuery: '', quickFilter: 'all' })
      store.applySnapshotRead(cwd, {
        cwd,
        rev: 3,
        backendId: 'markdown',
        updatedAt: Date.now(),
        snapshot: { maps: [], issues: [] },
      })
      await flush()
    })
    const wsEmpty = mount.querySelector('[data-testid="board-empty"]')
    assert.equal(wsEmpty?.getAttribute('data-empty-kind'), 'workspace-empty')
    assert.equal(Boolean(mount.querySelector('[data-testid="board-empty-reset-btn"]')), false, '空仓库不应显示重置筛选按钮')
    assert.ok(mount.querySelector('[data-testid="board-empty-create-btn"]'))
  })

  it('新建工单表单自动聚焦、贴身报错、防重复提交、保留标签提醒与草稿放弃确认', async (t) => {
    const { win, restore } = installGlobalDom()
    const React = await import('react')
    const ReactDOMClient = await import('react-dom/client')
    const { CreateTicketForm } = await import('../src/web/features/board/CreateTicketForm.js')

    let createCalls = 0
    let resolveCreate: ((v: unknown) => void) | null = null
    let cancelled = 0
    const api = {
      getSwitchEpoch: () => 1,
      call: async (url: string) => {
        if (url === '/api/v1/tickets.create') {
          createCalls += 1
          return await new Promise((resolve) => { resolveCreate = resolve })
        }
        return { ok: true, data: {} }
      },
    }

    const mount = win.document.createElement('div')
    win.document.body.appendChild(mount)
    const root = ReactDOMClient.createRoot(mount as unknown as HTMLElement)
    t.after(async () => { await React.act(async () => { root.unmount() }); restore() })

    await React.act(async () => {
      root.render(React.createElement(CreateTicketForm, {
        activeCwd: 'd:\\demo\\r02-create',
        api: api as never,
        sync: { applyWriteRev: async () => {} } as never,
        locale: 'zh',
        tr: makeTr() as never,
        availableLabels: ['ready-for-agent'],
        containers: [],
        onCancel: () => { cancelled += 1 },
        onCreated: () => {},
        flashToast: () => {},
      }))
      await flush()
    })

    const titleInput = mount.querySelector('[data-testid="create-title-input"]') as MiniInputElement
    assert.equal(win.document.activeElement, titleInput, '打开新建向导应自动聚焦标题输入')

    // 空标题提交给出贴身错误并保留焦点
    await React.act(async () => {
      mount.querySelector('form')?.dispatchEvent(new MiniEvent('submit', { bubbles: true, cancelable: true }))
      await flush()
    })
    assert.ok(mount.querySelector('[data-testid="create-title-error"]'))
    assert.equal(titleInput.getAttribute('aria-invalid'), 'true')
    assert.equal(win.document.activeElement, titleInput)

    // 切换到 bug 类型并输入保留标签 bug 时提示会自动跳过重复项
    await React.act(async () => { mount.querySelector('[data-testid="create-kind-bug"]')?.click(); await flush() })
    await setReactValue(mount.querySelector('[data-testid="create-labels-input"]')!, 'bug, frontend', React.act)
    assert.ok(mount.querySelector('[data-testid="create-labels-warning"]')?.textContent.includes('bug'))

    // 填写标题并按 Escape -> 弹出未保存确认条；点继续编辑不退出
    await setReactValue(titleInput, 'Prevent double submit', React.act)
    await React.act(async () => { win.dispatchKeyDown({ key: 'Escape' }, titleInput); await flush() })
    assert.ok(mount.querySelector('[data-testid="create-unsaved-confirm"]'))
    assert.equal(cancelled, 0)
    await React.act(async () => { mount.querySelector('[data-testid="create-keep-editing-btn"]')?.click(); await flush() })
    assert.equal(Boolean(mount.querySelector('[data-testid="create-unsaved-confirm"]')), false)

    // 同步防重提交：连续两次提交仅发出 1 次接口请求，提交中禁用提交按钮
    const bodyInput = mount.querySelector('[data-testid="create-body-input"]') as MiniTextAreaElement
    await React.act(async () => {
      bodyInput.dispatchEvent(new MiniEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
      mount.querySelector('[data-testid="create-submit-btn"]')?.click()
      await flush()
    })
    assert.equal(createCalls, 1, '同步防重锁应阻止重复创建请求')
    const submitBtn = mount.querySelector('[data-testid="create-submit-btn"]') as MiniElement
    assert.equal(submitBtn.disabled, true)
    assert.equal(submitBtn.textContent, '提交中…')

    await React.act(async () => {
      resolveCreate?.({ ok: true, data: { key: '42' } })
      await flush(8)
    })
  })

  it('详情评论支持快捷键与组词防误触、失败保留草稿、分票隔离草稿与返回恢复滚动和焦点', async (t) => {
    const { win, restore } = installGlobalDom()
    const React = await import('react')
    const ReactDOMClient = await import('react-dom/client')
    const { createClientStore } = await import('../src/web/state/store.js')
    const { BoardFeature } = await import('../src/web/features/board/index.js')

    const cwd = 'd:\\demo\\r02-detail'
    const store = createClientStore({ initialTab: 'board' })
    store.setActiveWorkspace(cwd, 'follow', 1)
    store.applySnapshotRead(cwd, {
      cwd,
      rev: 1,
      backendId: 'markdown',
      updatedAt: Date.now(),
      snapshot: {
        maps: [],
        issues: [
          { key: '101', effortId: 'e1', type: 'issue', state: 'OPEN', title: 'Ticket One', labels: ['ready-for-agent'] },
          { key: '102', effortId: 'e1', type: 'issue', state: 'OPEN', title: 'Ticket Two', labels: ['ready-for-agent'] },
        ],
      },
    })

    let commentAddCalls = 0
    let failNextComment = true
    const toasts: string[] = []
    const api = {
      getSwitchEpoch: () => 1,
      call: async (url: string, body?: Record<string, unknown>) => {
        if (url === '/api/v1/tickets.detail') {
          return { ok: true, data: { ticket: { body: 'Body text', state: 'open', labels: ['ready-for-agent'], comments: [] } } }
        }
        if (url === '/api/v1/tickets.comments') {
          if (body?.action !== 'add') {
            return { ok: true, data: { comments: [] } }
          }
          commentAddCalls += 1
          if (failNextComment) {
            return { ok: false, error: { code: 'NET', message: 'network timeout' } }
          }
          return { ok: true, data: { comments: [{ author: 'local', body: 'Saved retry note', createdAt: '2026-12-29T01:00:00Z' }] } }
        }
        return { ok: true, data: {} }
      },
    }

    const mainEl = win.document.createElement('div')
    mainEl.className = 'ms-main'
    mainEl.scrollTop = 260
    const mount = win.document.createElement('div')
    mainEl.appendChild(mount)
    win.document.body.appendChild(mainEl)
    const root = ReactDOMClient.createRoot(mount as unknown as HTMLElement)
    t.after(async () => { await React.act(async () => { root.unmount() }); restore() })

    await React.act(async () => {
      root.render(React.createElement(BoardFeature, {
        store,
        api: api as never,
        sync: { refreshCurrent: async () => {}, applyWriteRev: async () => {} } as never,
        host: { openExternal: () => {}, openFile: () => {} } as never,
        locale: 'zh',
        tr: makeTr() as never,
        renderPrompt: ((id: string) => id) as never,
        activeCwd: cwd,
        flashToast: (m: string) => { toasts.push(m) },
        deliverPrompt: async () => ({ ok: true } as never),
        navigateTab: () => {},
      }))
      await flush(6)
    })

    // 打开工单 #101（记录 scrollTop=260 与触发按钮）
    const open101 = mount.querySelector('[data-testid="ticket-open-101"]') as MiniElement
    await React.act(async () => { open101.click(); await flush(8) })
    assert.equal(mainEl.scrollTop, 0, '进入详情应置顶滚动')

    const cmtInput = mount.querySelector('[data-testid="detail-comment-input"]') as MiniTextAreaElement
    await setReactValue(cmtInput, 'Unsent draft for 101', React.act)

    // 中文输入法组词态 Ctrl+Enter 不应触发提交
    await React.act(async () => {
      cmtInput.dispatchEvent(new MiniEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true, cancelable: true }))
      await flush(4)
    })
    assert.equal(commentAddCalls, 0, '组词态回车不应提交评论')

    // 非组词态 Ctrl+Enter 提交 -> 模拟失败 -> 草稿保留 + 贴身错误 + 保持焦点
    await React.act(async () => {
      cmtInput.dispatchEvent(new MiniEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
      await flush(8)
    })
    assert.equal(commentAddCalls, 1)
    assert.equal(cmtInput.value, 'Unsent draft for 101', '提交失败不得清空用户评论草稿')
    assert.ok(mount.querySelector('[data-testid="detail-comment-error"]')?.textContent.includes('network timeout'))
    assert.equal(win.document.activeElement, cmtInput)

    // 按 Escape（焦点不在输入框）返回列表 -> 恢复滚动位置与 #101 焦点，且提示草稿已保留
    await React.act(async () => {
      win.dispatchKeyDown({ key: 'Escape' }, mount.querySelector('[data-testid="detail-title"]'))
      await flush(6)
    })
    assert.equal(mainEl.scrollTop, 260, '返回列表应恢复滚动位置')
    assert.equal(win.document.activeElement, mount.querySelector('[data-testid="ticket-open-101"]'), '返回列表应恢复原卡片标题按钮焦点')
    assert.ok(toasts.some((m) => m.includes('#101') && m.includes('草稿')), '带草稿返回应轻提示已保留')

    // 切到 #102，不得串入 #101 的评论草稿
    await React.act(async () => { mount.querySelector('[data-testid="ticket-open-102"]')?.click(); await flush(8) })
    assert.equal((mount.querySelector('[data-testid="detail-comment-input"]') as MiniTextAreaElement).value, '', '切换工单不得泄露上一张票的草稿')

    // 切回 #101，仍完整保留 #101 的草稿，并验证重试成功后清空草稿
    await React.act(async () => { mount.querySelector('[data-testid="detail-back-btn"]')?.click(); await flush(4) })
    await React.act(async () => { mount.querySelector('[data-testid="ticket-open-101"]')?.click(); await flush(8) })
    const restored101 = mount.querySelector('[data-testid="detail-comment-input"]') as MiniTextAreaElement
    assert.equal(restored101.value, 'Unsent draft for 101')
    assert.ok(mount.querySelector('[data-testid="detail-comment-draft-badge"]'))

    failNextComment = false
    await setReactValue(restored101, 'Saved retry note', React.act)
    await React.act(async () => {
      restored101.dispatchEvent(new MiniEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
      await flush(8)
    })
    assert.equal((mount.querySelector('[data-testid="detail-comment-input"]') as MiniTextAreaElement).value, '')
  })

  it('标签配色抽屉支持行级报错/还原、未保存 Escape 二次确认与部分失败保留未落盘草稿', async (t) => {
    const { win, restore } = installGlobalDom()
    const React = await import('react')
    const ReactDOMClient = await import('react-dom/client')
    const { createClientStore } = await import('../src/web/state/store.js')
    const { LabelColorsDrawer } = await import('../src/web/features/board/LabelColorsDrawer.js')

    const cwd = 'd:\\demo\\r02-colors'
    const store = createClientStore({ initialTab: 'board' })
    store.setActiveWorkspace(cwd, 'follow', 1)

    let closedCount = 0
    let serverRows = [
      { name: 'bug', color: 'dc2626', description: 'Defect' },
      { name: 'docs', color: '2563eb', description: 'Documentation' },
    ]
    let saveMode: 'partial' | 'all' = 'partial'
    const api = {
      getSwitchEpoch: () => 1,
      call: async (url: string) => {
        if (url === '/api/v1/workspace.labelColors.list') {
          return { ok: true, data: { cwd, backendId: 'markdown', rows: serverRows } }
        }
        if (url === '/api/v1/workspace.labelColors.save') {
          if (saveMode === 'partial') {
            serverRows = [
              { name: 'bug', color: '11aa22', description: 'Defect' },
              { name: 'docs', color: '2563eb', description: 'Documentation' },
            ]
            return { ok: true, data: { cwd, updated: 1, skipped: 1 } }
          }
          serverRows = [
            { name: 'bug', color: '11aa22', description: 'Defect' },
            { name: 'docs', color: '33cc44', description: 'Documentation' },
          ]
          return { ok: true, data: { cwd, updated: 2, skipped: 0 } }
        }
        return { ok: true, data: {} }
      },
    }

    const mount = win.document.createElement('div')
    win.document.body.appendChild(mount)
    const root = ReactDOMClient.createRoot(mount as unknown as HTMLElement)
    t.after(async () => { await React.act(async () => { root.unmount() }); restore() })

    await React.act(async () => {
      root.render(React.createElement(LabelColorsDrawer, {
        activeCwd: cwd,
        api: api as never,
        store,
        locale: 'zh',
        tr: makeTr() as never,
        onClose: () => { closedCount += 1 },
        flashToast: () => {},
      }))
      await flush(8)
    })

    const bugInput = mount.querySelector('[data-testid="label-color-input-bug"]') as MiniInputElement
    const docsInput = mount.querySelector('[data-testid="label-color-input-docs"]') as MiniInputElement

    // 非法色值行级报错 + 底部汇总 + 禁用保存，点单行还原后恢复干净
    await setReactValue(bugInput, 'not-hex', React.act)
    assert.ok(mount.querySelector('[data-testid="label-color-error-bug"]'))
    assert.ok(mount.querySelector('[data-testid="label-colors-invalid-summary"]'))
    assert.equal((mount.querySelector('[data-testid="label-colors-save-btn"]') as MiniElement).disabled, true)
    await React.act(async () => { mount.querySelector('[data-testid="label-color-reset-bug"]')?.click(); await flush() })
    assert.equal(bugInput.value, 'dc2626')
    assert.equal(Boolean(mount.querySelector('[data-testid="label-colors-dirty-badge"]')), false)

    // 修改两项后按 Escape -> 先弹确认条，再继续编辑，保留改动
    await setReactValue(bugInput, '11aa22', React.act)
    await setReactValue(docsInput, '33cc44', React.act)
    assert.ok(mount.querySelector('[data-testid="label-colors-dirty-badge"]')?.textContent.includes('2'))
    await React.act(async () => { win.dispatchKeyDown({ key: 'Escape' }, bugInput); await flush() })
    assert.ok(mount.querySelector('[data-testid="label-colors-unsaved-confirm"]'))
    assert.equal(closedCount, 0)
    await React.act(async () => { mount.querySelector('[data-testid="label-colors-keep-editing-btn"]')?.click(); await flush() })

    // 部分失败：docs 未落盘，应显示警告横幅并保留 docs 的草稿色值 33cc44
    await React.act(async () => { mount.querySelector('[data-testid="label-colors-save-btn"]')?.click(); await flush(10) })
    const partialBanner = mount.querySelector('[data-testid="label-colors-status"]')
    assert.ok(partialBanner?.classList.contains('is-warning'))
    assert.equal((mount.querySelector('[data-testid="label-color-input-docs"]') as MiniInputElement).value, '33cc44', '部分失败应保留失败行草稿')

    // 全部成功：显示成功横幅并清空未保存标记，随后按 Escape 顺畅收起
    saveMode = 'all'
    await React.act(async () => { mount.querySelector('[data-testid="label-colors-save-btn"]')?.click(); await flush(10) })
    const okBanner = mount.querySelector('[data-testid="label-colors-status"]')
    assert.ok(okBanner?.classList.contains('is-success'))
    assert.equal(Boolean(mount.querySelector('[data-testid="label-colors-dirty-badge"]')), false)
    await React.act(async () => { win.dispatchKeyDown({ key: 'Escape' }); await flush() })
    assert.equal(closedCount, 1, '无未保存改动时按 Escape 应立即收起')
  })
})
