/**
 * tests/s05-board-flow-upgrade.test.mts
 *
 * Wave B S05 任务板操作动线升级验收测试（纯可剥离 TS + 真实 React 19 组件树）：
 *   1. 列表视图全局快捷键 `/`（聚焦搜索）与 `n`（打开新建），并跳过编辑态、组词态、修饰键、可见模态框；
 *   2. `<kbd class="ms-kbd-hint">` 快捷键提示、筛选计数摘要条（`board.activeFilterSummary`）与一键重置；
 *   3. 写失败读屏双播收敛（R19 N6）：CreateTicketForm / TicketDetail / TicketComments / LabelColorsDrawer；
 *   4. R19 N1 `detail.labelRemoveAria` 与 R19 N5 `LabelColorRow` 中文无裸 `hex`；
 *   5. `BoardList` 行内边框保留 `var(--ms-map-purple)` 与 `var(--ms-spec-blue)`。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import { registerHooks } from 'node:module'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

let tsxHookReady = false
if (!tsxHookReady) {
  tsxHookReady = true
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.endsWith('.js') && (specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL) {
        try {
          const tsxPath = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier.slice(0, -3) + '.tsx')
          if (fsSync.existsSync(tsxPath)) return { url: pathToFileURL(tsxPath).href, shortCircuit: true }
        } catch { /* 忽略非 file: URL */ }
      }
      return nextResolve(specifier, context)
    },
    load(url, context, nextLoad) {
      if (url.endsWith('.tsx')) {
        const source = fsSync.readFileSync(fileURLToPath(url), 'utf8')
        const out = esbuild.transformSync(source, { loader: 'tsx', jsx: 'automatic', format: 'esm', target: 'es2020', sourcefile: fileURLToPath(url) })
        return { format: 'module', source: out.code, shortCircuit: true }
      }
      return nextLoad(url, context)
    },
  })
}

const camelToKebab = (s: string) => (s.startsWith('--') ? s : s.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`))
type Listener = { fn: (ev: MiniEvent) => void; capture: boolean }

class MiniStyle {
  private readonly props = new Map<string, string>()
  constructor() {
    return new Proxy(this, {
      get: (t, p) => (typeof p === 'symbol' || p in t ? (typeof Reflect.get(t, p) === 'function' ? Reflect.get(t, p).bind(t) : Reflect.get(t, p)) : t.getPropertyValue(camelToKebab(String(p)))),
      set: (t, p, v) => (typeof p === 'symbol' || p in t ? Reflect.set(t, p, v) : (t.setProperty(camelToKebab(String(p)), v == null ? '' : String(v)), true)),
    })
  }
  getPropertyValue(n: string) { return this.props.get(camelToKebab(n)) ?? '' }
  setProperty(n: string, v: string) { const k = camelToKebab(n); if (!v) this.props.delete(k); else this.props.set(k, String(v)) }
  removeProperty(n: string) { this.props.delete(camelToKebab(n)) }
}

function matchSimple(el: MiniElement, sel: string): boolean {
  let r = sel.trim()
  if (!r) return false
  const tag = r.match(/^[a-zA-Z0-9-]+/)
  if (tag) { if (el.tagName !== tag[0].toUpperCase()) return false; r = r.slice(tag[0].length) }
  const attrRe = /\[([^\]=]+)(?:="([^"]*)")?\]/g
  let m: RegExpExecArray | null
  while ((m = attrRe.exec(r)) !== null) {
    if (!el.hasAttribute(m[1])) return false
    if (m[2] !== undefined && el.getAttribute(m[1]) !== m[2]) return false
  }
  r = r.replace(attrRe, '')
  for (const c of r.match(/\.[a-zA-Z0-9_-]+/g) ?? []) if (!el.classList.contains(c.slice(1))) return false
  const id = r.replace(/\.[a-zA-Z0-9_-]+/g, '').match(/#([a-zA-Z0-9_-]+)/)
  return !id || el.getAttribute('id') === id[1]
}

function matchSelector(el: MiniElement, selector: string): boolean {
  for (const branch of selector.split(',')) {
    const parts = branch.trim().split(/\s+/).filter(Boolean)
    if (!parts.length || !matchSimple(el, parts[parts.length - 1])) continue
    let cur: MiniNode | null = el.parentNode
    let ok = true
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      let found = false
      while (cur) { if (cur.nodeType === 1 && matchSimple(cur as MiniElement, parts[i])) { found = true; cur = cur.parentNode; break } cur = cur.parentNode }
      if (!found) { ok = false; break }
    }
    if (ok) return true
  }
  return false
}

class MiniEvent {
  type: string; bubbles: boolean; cancelable: boolean; defaultPrevented = false; propagationStopped = false
  target: unknown = null; currentTarget: unknown = null
  key = ''; keyCode = 0; ctrlKey = false; metaKey = false; shiftKey = false; altKey = false; isComposing = false
  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type; this.bubbles = Boolean(init.bubbles); this.cancelable = init.cancelable !== false
    this.key = typeof init.key === 'string' ? init.key : ''
    this.keyCode = typeof init.keyCode === 'number' ? init.keyCode : 0
    this.ctrlKey = Boolean(init.ctrlKey); this.metaKey = Boolean(init.metaKey)
    this.shiftKey = Boolean(init.shiftKey); this.altKey = Boolean(init.altKey)
    this.isComposing = Boolean(init.isComposing)
  }
  getModifierState() { return false }
  composedPath() { return this.target ? [this.target] : [] }
  preventDefault() { if (this.cancelable) this.defaultPrevented = true }
  stopPropagation() { this.propagationStopped = true }
  stopImmediatePropagation() { this.propagationStopped = true }
}

class MiniNode {
  nodeType = 0; parentNode: MiniNode | null = null; childNodes: MiniNode[] = []; ownerDocument: MiniDocument
  _listeners = new Map<string, Listener[]>()
  constructor(doc: MiniDocument) { this.ownerDocument = doc }
  get parentElement() { return this.parentNode?.nodeType === 1 ? (this.parentNode as MiniElement) : null }
  get firstChild() { return this.childNodes[0] ?? null }
  get nextSibling() { const i = this.parentNode?.childNodes.indexOf(this) ?? -1; return i >= 0 ? (this.parentNode!.childNodes[i + 1] ?? null) : null }
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join('') }
  set textContent(v: string) { this.childNodes.forEach((c) => { c.parentNode = null }); this.childNodes = []; if (v) this.appendChild(new MiniText(this.ownerDocument, v)) }
  appendChild<T extends MiniNode>(n: T): T { if (n.nodeType === 11) { [...n.childNodes].forEach((c) => this.appendChild(c)); return n } n.parentNode?.removeChild(n); n.parentNode = this; this.childNodes.push(n); return n }
  insertBefore<T extends MiniNode>(n: T, ref: MiniNode | null): T { if (!ref) return this.appendChild(n); n.parentNode?.removeChild(n); const i = this.childNodes.indexOf(ref); n.parentNode = this; this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, n); return n }
  removeChild<T extends MiniNode>(n: T): T { const i = this.childNodes.indexOf(n); if (i >= 0) { this.childNodes.splice(i, 1); n.parentNode = null } return n }
  remove() { this.parentNode?.removeChild(this) }
  addEventListener(type: string, fn: (ev: MiniEvent) => void, opts?: boolean | { capture?: boolean }) {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const arr = this._listeners.get(type) ?? []; arr.push({ fn, capture }); this._listeners.set(type, arr)
  }
  removeEventListener(type: string, fn: (ev: MiniEvent) => void, opts?: boolean | { capture?: boolean }) {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    this._listeners.set(type, (this._listeners.get(type) ?? []).filter((x) => !(x.fn === fn && x.capture === capture)))
  }
  dispatchEvent(ev: MiniEvent): boolean {
    if (!ev.target) ev.target = this
    const chain: Array<MiniNode | MiniWindow> = []
    let cur: MiniNode | null = this
    while (cur) { chain.push(cur); cur = cur.parentNode }
    if (this.ownerDocument?.defaultView) chain.push(this.ownerDocument.defaultView)
    for (let i = chain.length - 1; i >= 0 && !ev.propagationStopped; i -= 1) {
      ev.currentTarget = chain[i]
      for (const item of [...(chain[i]._listeners.get(ev.type) ?? [])]) if (item.capture && !ev.propagationStopped) item.fn(ev)
    }
    for (let i = 0; i < (ev.bubbles ? chain.length : 1) && !ev.propagationStopped; i += 1) {
      ev.currentTarget = chain[i]
      for (const item of [...(chain[i]._listeners.get(ev.type) ?? [])]) if (!item.capture && !ev.propagationStopped) item.fn(ev)
    }
    return !ev.defaultPrevented
  }
}

class MiniText extends MiniNode {
  data: string
  constructor(doc: MiniDocument, data: string) { super(doc); this.nodeType = 3; this.data = data }
  override get textContent() { return this.data }
  override set textContent(v: string) { this.data = String(v ?? '') }
}

class MiniElement extends MiniNode {
  tagName: string; nodeName: string; namespaceURI = 'http://www.w3.org/1999/xhtml'; style = new MiniStyle()
  scrollTop = 0; private readonly attrs = new Map<string, string>(); private _value = ''; private _disabled = false; private _readOnly = false; private _hidden = false
  classList: { contains: (c: string) => boolean; add: (...t: string[]) => void; remove: (...t: string[]) => void }
  constructor(doc: MiniDocument, tag: string) {
    super(doc); this.nodeType = 1; this.tagName = tag.toUpperCase(); this.nodeName = this.tagName
    this.classList = {
      contains: (c) => (this.getAttribute('class') ?? '').split(/\s+/).includes(c),
      add: (...t) => { const s = new Set((this.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)); t.forEach((x) => s.add(x)); this.setAttribute('class', [...s].join(' ')) },
      remove: (...t) => { const s = new Set((this.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)); t.forEach((x) => s.delete(x)); this.setAttribute('class', [...s].join(' ')) },
    }
  }
  get id() { return this.attrs.get('id') ?? '' } set id(v: string) { this.setAttribute('id', v) }
  get className() { return this.attrs.get('class') ?? '' } set className(v: string) { this.setAttribute('class', v) }
  get value() { return this._value } set value(v: string) { this._value = v == null ? '' : String(v) }
  get type() { return this.attrs.get('type') ?? (this.tagName === 'TEXTAREA' ? 'textarea' : '') } set type(v: string) { this.setAttribute('type', v) }
  get options() { return this.querySelectorAll('option') }
  get selectedOptions() { return this.options.filter((o) => o.hasAttribute('selected')) }
  get disabled() { return this._disabled } set disabled(v: boolean) { this._disabled = Boolean(v); if (v) this.attrs.set('disabled', ''); else this.attrs.delete('disabled') }
  get readOnly() { return this._readOnly } set readOnly(v: boolean) { this._readOnly = Boolean(v); if (v) this.attrs.set('readonly', ''); else this.attrs.delete('readonly') }
  get hidden() { return this._hidden } set hidden(v: boolean) { this._hidden = Boolean(v); if (v) this.attrs.set('hidden', ''); else this.attrs.delete('hidden') }
  get tabIndex() { return Number(this.attrs.get('tabindex') ?? -1) } set tabIndex(v: number) { this.setAttribute('tabindex', String(v)) }
  getAttribute(n: string) { return this.attrs.get(n.toLowerCase()) ?? null }
  hasAttribute(n: string) { return this.attrs.has(n.toLowerCase()) }
  setAttribute(n: string, v: string) { const k = n.toLowerCase(); this.attrs.set(k, String(v)); if (k === 'disabled') this._disabled = true; if (k === 'hidden') this._hidden = true; if (k === 'value') this._value = String(v) }
  removeAttribute(n: string) { const k = n.toLowerCase(); this.attrs.delete(k); if (k === 'disabled') this._disabled = false; if (k === 'hidden') this._hidden = false }
  focus() { this.ownerDocument.activeElement = this }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body }
  click() { if (!this._disabled) this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true })) }
  closest(sel: string): MiniElement | null { let cur: MiniNode | null = this; while (cur) { if (cur.nodeType === 1 && matchSelector(cur as MiniElement, sel)) return cur as MiniElement; cur = cur.parentNode } return null }
  querySelectorAll(sel: string): MiniElement[] {
    const out: MiniElement[] = []
    const walk = (n: MiniNode) => { for (const c of n.childNodes) if (c.nodeType === 1) { const e = c as MiniElement; if (matchSelector(e, sel)) out.push(e); walk(e) } }
    walk(this); return out
  }
  querySelector(sel: string) { return this.querySelectorAll(sel)[0] ?? null }
}

class MiniInput extends MiniElement {}
class MiniTextArea extends MiniElement {}

class MiniDocument extends MiniNode {
  override nodeType = 9; defaultView: MiniWindow | null = null; body: MiniElement; documentElement: MiniElement; activeElement: MiniElement | null = null; oninput = null
  constructor() { super(null as unknown as MiniDocument); this.ownerDocument = this; this.documentElement = new MiniElement(this, 'html'); this.body = new MiniElement(this, 'body'); this.documentElement.appendChild(this.body); this.activeElement = this.body }
  createElement(tag: string) { const t = tag.toLowerCase(); return t === 'input' ? new MiniInput(this, tag) : t === 'textarea' ? new MiniTextArea(this, tag) : new MiniElement(this, tag) }
  createElementNS(_ns: string, tag: string) { return this.createElement(tag) }
  createTextNode(t: string) { return new MiniText(this, t) }
  createDocumentFragment() { const f = new MiniNode(this); f.nodeType = 11; return f }
  querySelector(sel: string) { return this.documentElement.querySelector(sel) }
  querySelectorAll(sel: string) { return this.documentElement.querySelectorAll(sel) }
}

class MiniWindow {
  document = new MiniDocument(); HTMLInputElement = MiniInput; HTMLTextAreaElement = MiniTextArea; HTMLIFrameElement = class {}; ShadowRoot = class {}; HTMLElement = MiniElement; Element = MiniElement; Node = MiniNode; Event = MiniEvent
  _listeners = new Map<string, Listener[]>()
  getSelection() { return { anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 } }
  constructor() { this.document.defaultView = this }
  addEventListener(t: string, fn: (ev: MiniEvent) => void, o?: boolean | { capture?: boolean }) { const capture = typeof o === 'boolean' ? o : Boolean(o?.capture); const a = this._listeners.get(t) ?? []; a.push({ fn, capture }); this._listeners.set(t, a) }
  removeEventListener(t: string, fn: (ev: MiniEvent) => void, o?: boolean | { capture?: boolean }) { const capture = typeof o === 'boolean' ? o : Boolean(o?.capture); this._listeners.set(t, (this._listeners.get(t) ?? []).filter((x) => !(x.fn === fn && x.capture === capture))) }
  key(init: Record<string, unknown>, target?: MiniElement | null) { const ev = new MiniEvent('keydown', { bubbles: true, cancelable: true, ...init }); (target ?? this.document.activeElement ?? this.document.body).dispatchEvent(ev); return ev }
}

function installDom() {
  const win = new MiniWindow()
  const g = globalThis as Record<string, unknown>
  const prev = new Map<string, unknown>()
  const entries: Record<string, unknown> = { window: win, document: win.document, HTMLElement: MiniElement, HTMLInputElement: MiniInput, HTMLTextAreaElement: MiniTextArea, Element: MiniElement, Node: MiniNode, Event: MiniEvent, IS_REACT_ACT_ENVIRONMENT: true }
  for (const [k, v] of Object.entries(entries)) { prev.set(k, g[k]); g[k] = v }
  return { win, restore: () => { for (const [k, v] of prev.entries()) { if (v === undefined) delete g[k]; else g[k] = v } } }
}

const flush = async (n = 6) => { for (let i = 0; i < n; i += 1) await Promise.resolve() }

async function setInputValue(el: MiniElement, val: string, act: (fn: () => Promise<void> | void) => Promise<void>) {
  const proto = el instanceof MiniTextArea ? MiniTextArea.prototype : MiniInput.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  await act(async () => {
    const tracker = (el as unknown as { _valueTracker?: { setValue: (v: string) => void } })._valueTracker
    const prev = el.value
    if (setter) setter.call(el, val); else el.value = val
    tracker?.setValue(prev)
    el.dispatchEvent(new MiniEvent('input', { bubbles: true }))
    el.dispatchEvent(new MiniEvent('change', { bubbles: true }))
    await flush(2)
  })
}

function makeTr() {
  const dict: Record<string, string> = {
    'list.all': '全部', 'list.back': '返回列表', 'list.none': '暂无', 'list.loading': '加载中…', 'list.refreshing': '刷新中…', 'list.collapse': '收起',
    'list.filterActive': '当前过滤：', 'list.filterClear': '清除全部', 'list.filterRemoveAria': '移除过滤 {name}',
    'list.state.all': '全部', 'list.state.closed': '已关闭', 'board.stateOpen': '开放',
    'board.searchAria': '搜索工单', 'board.searchPlaceholder': '按编号、标题或标签搜索…', 'board.newTicket': '新建',
    'board.shortcutHint': '按 Escape 关闭详情或清空搜索框', 'board.activeFilterSummary': '当前显示 {shown}/{total}',
    'detail.labelRemoveAria': '移除标签 {name}', 'detail.closeBtn': '关闭', 'detail.reopenBtn': '重开', 'detail.viewOnTracker': '打开原票',
    'detail.blockedPrefix': '被阻塞 · ', 'detail.noBody': '无描述', 'detail.addLabelPlaceholder': '添加标签…', 'detail.addLabelBtn': '标签',
    'detail.noComments': '无评论', 'detail.cmtPlaceholder': '写下评论', 'detail.cmtSend': '发送', 'detail.cmtSending': '发送中…', 'detail.commentsTitle': '评论 ({n})',
    'nav.takeable': '可接', 'nav.bug': '故障', 'nav.triage': '待诊断', 'nav.refresh': '刷新', 'nav.refreshTip': '刷新',
    'panel.noRepo': '未绑定仓库', 'panel.submitting': '提交中…', 'panel.submitted': '已提交', 'env.formSubmit': '提交', 'switch.cancel': '取消',
    'type.issue': '工单', 'type.spec': '规格', 'type.map': '地图', 'create.kindGroupAria': '工单类型', 'create.scopeTypeAria': '归属目录类型',
    'create.scopeEffort': '工作单元目录', 'create.scopeFeature': '规格功能目录', 'create.scopeEffortPlaceholder': '工作单元', 'create.scopeFeaturePlaceholder': '规格功能',
    'card.map': '地图', 'card.closedSeal': '已关闭', 'card.openState': '开放', 'card.context': '附上下文', 'card.newSession': '新会话',
    'card.cardWall': '卡片墙', 'card.moreActions': '更多操作', 'card.blockedBy': '被 {n} 项阻塞', 'card.claimedBy': '{n}',
    'lc.title': '标签配色', 'lc.entryTip': '标签配色', 'lc.retry': '重试', 'lc.exit': '退出', 'lc.save': '保存', 'lc.saving': '保存中…',
    'lc.loading': '读取中…', 'lc.emptyTitle': '还没有标签', 'lc.emptyDesc': '暂无标签。', 'lc.uncolored': '未配色',
    'lc.colorValue': '颜色值', 'lc.swatchTip': '选择颜色', 'lc.hexFormat': '请填 6 位十六进制颜色。',
    'lc.saveNone': '没有可保存的改动。', 'lc.savedAll': '保存结束：{a} 个成功。', 'lc.savedSome': '保存结束：{a} 成功，{f} 未保存。', 'lc.savedNone': '保存失败：{f} 个未保存。',
  }
  return (key: string, vars?: Record<string, unknown>) => {
    let out = dict[key] ?? key
    if (vars) for (const [k, v] of Object.entries(vars)) out = out.replace(`{${k}}`, String(v ?? ''))
    return out
  }
}

describe('S05 任务板操作动线升级与读屏无障碍修复', () => {
  it('支持 / 聚焦搜索与 n 新建（跳过编辑态、组词态、修饰键、可见对话框），展示摘要条/一键重置/<kbd>提示及边框变量', async (t) => {
    const { win, restore } = installDom()
    const React = await import('react')
    const ReactDOMClient = await import('react-dom/client')
    const { createClientStore } = await import('../src/web/state/store.js')
    const { BoardFeature } = await import('../src/web/features/board/index.js')

    const cwd = 'd:\\demo\\s05-shortcuts'
    const store = createClientStore({ initialTab: 'board' })
    store.setActiveWorkspace(cwd, 'follow', 1)
    store.applySnapshotRead(cwd, {
      cwd, rev: 1, backendId: 'markdown', updatedAt: Date.now(),
      snapshot: {
        maps: [{ key: '01', effortId: 'm1', type: 'map', state: 'OPEN', title: 'Map One', labels: ['wayfinder:map'] }],
        issues: [
          { key: '02', effortId: 's1', type: 'spec', state: 'OPEN', title: 'Spec One', labels: ['alpha'] },
          { key: '03', effortId: 'e1', type: 'issue', state: 'OPEN', title: 'Bug Task', labels: ['bug'] },
        ],
      },
    })

    const mainEl = win.document.createElement('div'); mainEl.className = 'ms-main'
    const mount = win.document.createElement('div'); mainEl.appendChild(mount); win.document.body.appendChild(mainEl)
    const root = ReactDOMClient.createRoot(mount as unknown as HTMLElement)
    t.after(async () => { await React.act(async () => { root.unmount() }); restore() })

    await React.act(async () => {
      root.render(React.createElement(BoardFeature, {
        store, api: { getSwitchEpoch: () => 1, call: async () => ({ ok: true, data: {} }) } as never,
        sync: { refreshCurrent: async () => {}, applyWriteRev: async () => {} } as never,
        host: { openExternal: () => {}, openFile: () => {} } as never,
        locale: 'zh', tr: makeTr() as never, renderPrompt: ((id: string) => id) as never,
        activeCwd: cwd, flashToast: () => {}, deliverPrompt: async () => ({ ok: true } as never), navigateTab: () => {},
      }))
      await flush()
    })

    // 保留 BoardList 紫/蓝边框变量
    assert.equal(mount.querySelector('[data-ticket-key="01"]')?.style.getPropertyValue('border-color'), 'var(--ms-map-purple)')
    assert.equal(mount.querySelector('[data-ticket-key="02"]')?.style.getPropertyValue('border-color'), 'var(--ms-spec-blue)')

    // 摘要条与 <kbd class="ms-kbd-hint"> 提示
    assert.equal(mount.querySelector('[data-testid="board-filter-summary"]')?.textContent, '当前显示 3/3')
    assert.ok(mount.querySelectorAll('.ms-kbd-hint').length >= 3)
    assert.equal(mount.querySelector('[data-testid="board-shortcut-hint"]')?.getAttribute('title'), '按 Escape 关闭详情或清空搜索框')

    // 筛选后摘要更新，一键重置恢复
    await React.act(async () => { mount.querySelector('[data-testid="quick-filter-bug"]')?.click(); await flush() })
    assert.equal(mount.querySelector('[data-testid="board-filter-summary"]')?.textContent, '当前显示 1/3')
    await React.act(async () => { mount.querySelector('[data-testid="board-clear-filters-btn"]')?.click(); await flush() })
    assert.equal(mount.querySelector('[data-testid="board-filter-summary"]')?.textContent, '当前显示 3/3')

    // 修饰键 / 组词态 / 可见对话框 / 编辑态均跳过
    const searchInput = mount.querySelector('[data-testid="board-search-input"]') as MiniInput
    const dlg = win.document.createElement('div'); dlg.setAttribute('role', 'dialog'); win.document.body.appendChild(dlg)
    await React.act(async () => { win.key({ key: '/' }); win.key({ key: 'n' }); await flush() })
    assert.notEqual(win.document.activeElement, searchInput)
    assert.equal(Boolean(mount.querySelector('[data-testid="create-ticket-form"]')), false)
    dlg.setAttribute('aria-hidden', 'true')

    await React.act(async () => {
      win.key({ key: '/', isComposing: true }); win.key({ key: '/', keyCode: 229 })
      win.key({ key: '/', ctrlKey: true }); win.key({ key: '/', metaKey: true }); win.key({ key: '/', altKey: true })
      win.key({ key: 'n', ctrlKey: true }); win.key({ key: 'N', shiftKey: true })
      await flush()
    })
    assert.notEqual(win.document.activeElement, searchInput)
    assert.equal(Boolean(mount.querySelector('[data-testid="create-ticket-form"]')), false)

    // 正常 `/` 聚焦搜索框；焦点在输入框内按 `n` 不打开新建表单
    await React.act(async () => { win.key({ key: '/' }); await flush() })
    assert.equal(win.document.activeElement, searchInput)
    await React.act(async () => { win.key({ key: 'n' }, searchInput); await flush() })
    assert.equal(Boolean(mount.querySelector('[data-testid="create-ticket-form"]')), false)

    // 失焦后正常 `n` 打开新建工单向导
    searchInput.blur()
    await React.act(async () => { win.key({ key: 'n' }); await flush() })
    assert.ok(mount.querySelector('[data-testid="create-ticket-form"]'))
  })

  it('写失败仅通过页内 role="alert" 单点播报不发重复 Toast，并修复 labelRemoveAria 与 LabelColorRow 无裸 hex', async (t) => {
    const { win, restore } = installDom()
    const React = await import('react')
    const ReactDOMClient = await import('react-dom/client')
    const { createClientStore } = await import('../src/web/state/store.js')
    const { CreateTicketForm } = await import('../src/web/features/board/CreateTicketForm.js')
    const { TicketDetail } = await import('../src/web/features/board/TicketDetail.js')
    const { LabelColorsDrawer } = await import('../src/web/features/board/LabelColorsDrawer.js')

    const mount = win.document.createElement('div'); win.document.body.appendChild(mount)
    const root = ReactDOMClient.createRoot(mount as unknown as HTMLElement)
    t.after(async () => { await React.act(async () => { root.unmount() }); restore() })

    // 1. CreateTicketForm 写失败仅 alert，0 次 toast
    const createToasts: string[] = []
    await React.act(async () => {
      root.render(React.createElement(CreateTicketForm, {
        activeCwd: 'd:\\demo\\s05', api: { getSwitchEpoch: () => 1, call: async () => ({ ok: false, error: { code: 'E', message: 'create failed' } }) } as never,
        sync: { applyWriteRev: async () => {} } as never, locale: 'zh', tr: makeTr() as never,
        availableLabels: [], containers: [], onCancel: () => {}, onCreated: () => {}, flashToast: (m: string) => createToasts.push(m),
      }))
      await flush()
    })
    await setInputValue(mount.querySelector('[data-testid="create-title-input"]')!, 'Fail ticket', React.act)
    await React.act(async () => { mount.querySelector('[data-testid="create-submit-btn"]')?.click(); await flush(8) })
    assert.equal(mount.querySelector('[data-testid="create-submit-error"]')?.getAttribute('role'), 'alert')
    assert.equal(createToasts.length, 0)

    // 2. TicketDetail patch & comment 失败仅 alert，0 次 toast；移除标签使用 detail.labelRemoveAria
    const detailToasts: string[] = []
    await React.act(async () => {
      root.render(React.createElement(TicketDetail, {
        item: {
          id: 'e1:1', key: '1', effortId: 'e1', kind: 'issue', state: 'open', title: 'Item 1', url: '',
          labels: [{ name: 'ready-for-agent', color: '2563eb' }], labelNamesLower: ['ready-for-agent'],
          assignees: [], blockedBy: [], isBlocked: false, isTakeable: true, isBug: false, isDiagnostic: false,
          progressPercent: null, childTotal: 0, childClosed: 0, commentCount: 0,
        },
        activeCwd: 'd:\\demo\\s05',
        api: {
          getSwitchEpoch: () => 1,
          call: async (url: string, body?: Record<string, unknown>) => {
            if (url === '/api/v1/tickets.detail') return { ok: true, data: { ticket: { body: 'hi', state: 'open', labels: ['ready-for-agent'], comments: [] } } }
            if (url === '/api/v1/tickets.comments' && body?.action === 'list') return { ok: true, data: { comments: [] } }
            return { ok: false, error: { code: 'E', message: 'write failed' } }
          },
        } as never,
        sync: { applyWriteRev: async () => {} } as never, host: { openExternal: () => {}, openFile: () => {} } as never,
        locale: 'zh', tr: makeTr() as never, renderPrompt: ((id: string) => id) as never,
        commentDraft: 'Try comment', colorByLabelLower: {}, onUpdateCommentDraft: () => {}, onCloseDetail: () => {},
        onDeliverPrompt: async () => ({ ok: true } as never), flashToast: (m: string) => detailToasts.push(m),
      }))
      await flush(8)
    })
    assert.equal(mount.querySelector('[data-testid="detail-remove-label-ready-for-agent"]')?.getAttribute('aria-label'), '移除标签 ready-for-agent')
    await React.act(async () => { mount.querySelector('[data-testid="detail-toggle-state-btn"]')?.click(); await flush(8) })
    assert.equal(mount.querySelector('[data-testid="detail-error-banner"]')?.getAttribute('role'), 'alert')
    assert.equal(detailToasts.length, 0)
    await React.act(async () => { mount.querySelector('[data-testid="detail-comment-submit"]')?.click(); await flush(8) })
    assert.equal(mount.querySelector('[data-testid="detail-comment-error"]')?.getAttribute('role'), 'alert')
    assert.equal(detailToasts.length, 0)

    // 3. LabelColorsDrawer 写失败仅 alert（0 toast），全失败（0 updated）仅 alert，成功正常 toast；输入框 aria-label 无裸 hex
    const store = createClientStore({ initialTab: 'board' }); store.setActiveWorkspace('d:\\demo\\s05', 'follow', 1)
    let mode: 'err' | 'zero' | 'ok' = 'err'
    const lcToasts: string[] = []
    await React.act(async () => {
      root.render(React.createElement(LabelColorsDrawer, {
        activeCwd: 'd:\\demo\\s05', store, locale: 'zh', tr: makeTr() as never, onClose: () => {}, flashToast: (m: string) => lcToasts.push(m),
        api: {
          getSwitchEpoch: () => 1,
          call: async (url: string) => {
            if (url === '/api/v1/workspace.labelColors.list') return { ok: true, data: { rows: [{ name: 'bug', color: 'dc2626', description: 'Defect' }] } }
            if (mode === 'err') return { ok: false, error: { code: 'E', message: 'save failed' } }
            if (mode === 'zero') return { ok: true, data: { updated: 0, skipped: 1 } }
            return { ok: true, data: { updated: 1, skipped: 0 } }
          },
        } as never,
      }))
      await flush(8)
    })
    const bugInput = mount.querySelector('[data-testid="label-color-input-bug"]') as MiniInput
    assert.equal(bugInput.getAttribute('aria-label'), 'bug 十六进制色值')
    assert.equal(/hex/i.test(bugInput.getAttribute('aria-label') ?? ''), false)

    await setInputValue(bugInput, '11aa22', React.act)
    await React.act(async () => { mount.querySelector('[data-testid="label-colors-save-btn"]')?.click(); await flush(8) })
    assert.equal(mount.querySelector('[data-testid="label-colors-status"]')?.getAttribute('role'), 'alert')
    assert.equal(lcToasts.length, 0)
    mode = 'zero'
    await React.act(async () => { mount.querySelector('[data-testid="label-colors-save-btn"]')?.click(); await flush(8) })
    assert.equal(mount.querySelector('[data-testid="label-colors-status"]')?.getAttribute('role'), 'alert')
    assert.equal(lcToasts.length, 0)
    mode = 'ok'
    await React.act(async () => { mount.querySelector('[data-testid="label-colors-save-btn"]')?.click(); await flush(8) })
    assert.equal(mount.querySelector('[data-testid="label-colors-status"]')?.getAttribute('role'), 'status')
    assert.equal(lcToasts.length, 1)
  })
})
