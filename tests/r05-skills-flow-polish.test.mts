/**
 * tests/r05-skills-flow-polish.test.mts
 *
 * R05「双语技能」页签操作动线与阅读体验优化回归测试：
 *   1. 纯函数校验：popToSkillLayer、isImeComposingKeyEvent、buildEmptyFilterGuidance、isPromptDeliverySucceeded；
 *   2. 搜索框：内联清空按钮、Escape 清空并保留焦点（忽略 IME 组词态）、空结果重置引导文案与焦点归还；
 *   3. 3 层详情栈：可点击面包屑导航（直跳中间层与返回列表）、返回上一层精确恢复 scrollTop 与焦点、
 *      返回列表恢复外层滚动位置与原触发焦点、Escape 逐层退出且忽略输入法组词态；
 *   4. TOC 跳转双相位高亮（零 JS 定时器）、复制/直发统一 aria-live 播报（含成功/回落/失败）；
 *   5. 静态审计 skills.css：零裸色值、窄侧栏 360px 容器查询与长代码块/表格 overflow-x: auto 防撑破。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import * as path from 'node:path'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 注册测试内 .tsx 即时转译钩子，使 Node 24 可直接加载真实 React 组件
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

// ---------------------------------------------------------------------------
// 轻量 DOM 夹具（记录 activeElement、focus 与 keyboard 事件，专供 Node 24 React 19 act）
// ---------------------------------------------------------------------------

class MiniEvent {
  readonly type: string
  readonly bubbles: boolean
  readonly cancelable: boolean
  target: unknown = null
  currentTarget: unknown = null
  defaultPrevented = false
  propagationStopped = false
  key?: string
  keyCode?: number
  isComposing?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  constructor(type: string, init: {
    bubbles?: boolean; cancelable?: boolean; key?: string; keyCode?: number; isComposing?: boolean
    ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean
  } = {}) {
    this.type = type
    this.bubbles = Boolean(init.bubbles)
    this.cancelable = init.cancelable !== false
    this.key = init.key
    this.keyCode = init.keyCode
    this.isComposing = init.isComposing
    this.ctrlKey = init.ctrlKey
    this.metaKey = init.metaKey
    this.altKey = init.altKey
    this.shiftKey = init.shiftKey
  }
  preventDefault(): void { if (this.cancelable) this.defaultPrevented = true }
  stopPropagation(): void { this.propagationStopped = true }
  stopImmediatePropagation(): void { this.propagationStopped = true }
  composedPath(): unknown[] { return this.target ? [this.target] : [] }
}

class MiniNode {
  readonly nodeType: number
  readonly nodeName: string
  ownerDocument: MiniDocument | null
  parentNode: MiniNode | null = null
  childNodes: MiniNode[] = []
  protected listeners = new Map<string, Array<(e: MiniEvent) => void>>()
  constructor(nodeType: number, nodeName: string, doc: MiniDocument | null) {
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.ownerDocument = doc
  }
  get parentElement(): MiniElement | null {
    return this.parentNode && this.parentNode.nodeType === 1 ? (this.parentNode as MiniElement) : null
  }
  get firstChild(): MiniNode | null { return this.childNodes[0] ?? null }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length ? this.parentNode.childNodes[idx + 1] : null
  }
  appendChild<T extends MiniNode>(child: T): T { return this.insertBefore(child, null) }
  insertBefore<T extends MiniNode>(child: T, refNode: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    if (refNode) {
      const idx = this.childNodes.indexOf(refNode)
      if (idx >= 0) this.childNodes.splice(idx, 0, child)
      else this.childNodes.push(child)
    } else this.childNodes.push(child)
    return child
  }
  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child)
    if (idx >= 0) { this.childNodes.splice(idx, 1); child.parentNode = null }
    return child
  }
  contains(other: MiniNode | null): boolean {
    let cur: MiniNode | null = other
    while (cur) { if (cur === this) return true; cur = cur.parentNode }
    return false
  }
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join('') }
  set textContent(val: string) {
    for (const c of [...this.childNodes]) c.parentNode = null
    this.childNodes = []
    if (val !== '' && val != null && this.ownerDocument) this.appendChild(this.ownerDocument.createTextNode(String(val)))
  }
  get isConnected(): boolean {
    let cur: MiniNode | null = this
    while (cur) { if (cur.nodeType === 9) return true; cur = cur.parentNode }
    return false
  }
  protected captureListeners = new Map<string, Array<(e: MiniEvent) => void>>()
  addEventListener(type: string, fn: (e: MiniEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const map = capture ? this.captureListeners : this.listeners
    const list = map.get(type) ?? []
    list.push(fn)
    map.set(type, list)
  }
  removeEventListener(type: string, fn: (e: MiniEvent) => void, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const map = capture ? this.captureListeners : this.listeners
    const list = map.get(type)
    if (!list) return
    map.set(type, list.filter((x) => x !== fn))
  }
  dispatchEvent(event: MiniEvent): boolean {
    if (!event.target) event.target = this
    const chain: MiniNode[] = []
    let cur: MiniNode | null = this
    while (cur) { chain.push(cur); cur = cur.parentNode }
    for (let i = chain.length - 1; i >= 0; i--) {
      if (event.propagationStopped) break
      event.currentTarget = chain[i]
      for (const fn of [...(chain[i].captureListeners.get(event.type) ?? [])]) fn(event)
    }
    const limit = event.bubbles ? chain.length : 1
    for (let i = 0; i < limit; i++) {
      if (event.propagationStopped) break
      event.currentTarget = chain[i]
      for (const fn of [...(chain[i].listeners.get(event.type) ?? [])]) fn(event)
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
  get textContent(): string { return '' }
}

function matchesSingle(el: MiniElement, sel: string): boolean {
  let rest = sel.trim()
  if (!rest) return false
  const tag = rest.match(/^[A-Za-z][A-Za-z0-9-]*/)
  if (tag) {
    if (el.tagName.toLowerCase() !== tag[0].toLowerCase()) return false
    rest = rest.slice(tag[0].length)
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
      const eq = expr.indexOf('=')
      if (eq < 0) { if (!el.hasAttribute(expr)) return false }
      else {
        const op = expr[eq - 1]
        const hasOp = op === '^' || op === '$' || op === '*'
        const name = (hasOp ? expr.slice(0, eq - 1) : expr.slice(0, eq)).trim()
        const want = expr.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
        const got = el.getAttribute(name)
        if (got === null) return false
        if (op === '^') { if (!got.startsWith(want)) return false }
        else if (op === '$') { if (!got.endsWith(want)) return false }
        else if (op === '*') { if (!got.includes(want)) return false }
        else if (got !== want) return false
      }
    } else return false
  }
  return true
}

function matchesSel(el: MiniElement, selector: string): boolean {
  for (const branch of selector.split(',')) {
    const parts = branch.trim().split(/\s+/).filter(Boolean)
    if (parts.length === 0 || !matchesSingle(el, parts[parts.length - 1])) continue
    let ok = true
    let anc: MiniElement | null = el.parentElement
    for (let i = parts.length - 2; i >= 0; i--) {
      while (anc && !matchesSingle(anc, parts[i])) anc = anc.parentElement
      if (!anc) { ok = false; break }
      anc = anc.parentElement
    }
    if (ok) return true
  }
  return false
}

class MiniElement extends MiniNode {
  readonly tagName: string
  readonly style: Record<string, string> = {}
  readonly attrs = new Map<string, string>()
  scrollTop = 0
  scrollHeight = 900
  clientHeight = 300
  offsetTop = 64
  readonly classList = {
    add: (...names: string[]) => {
      const s = new Set((this.getAttribute('class') || '').split(/\s+/).filter(Boolean))
      for (const n of names) if (n) s.add(n)
      this.setAttribute('class', Array.from(s).join(' '))
    },
    remove: (...names: string[]) => {
      const s = new Set((this.getAttribute('class') || '').split(/\s+/).filter(Boolean))
      for (const n of names) s.delete(n)
      this.setAttribute('class', Array.from(s).join(' '))
    },
    contains: (name: string) => (this.getAttribute('class') || '').split(/\s+/).includes(name),
  }
  constructor(tagName: string, doc: MiniDocument) { super(1, tagName.toUpperCase(), doc); this.tagName = tagName.toUpperCase() }
  get namespaceURI(): string { return 'http://www.w3.org/1999/xhtml' }
  get id(): string { return this.getAttribute('id') || '' }
  set id(v: string) { this.setAttribute('id', v) }
  get className(): string { return this.getAttribute('class') || '' }
  set className(v: string) { this.setAttribute('class', v) }
  setAttribute(name: string, value: string): void { this.attrs.set(String(name).toLowerCase(), String(value)) }
  getAttribute(name: string): string | null { return this.attrs.get(String(name).toLowerCase()) ?? null }
  removeAttribute(name: string): void { this.attrs.delete(String(name).toLowerCase()) }
  hasAttribute(name: string): boolean { return this.attrs.has(String(name).toLowerCase()) }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = []
    const visit = (n: MiniNode): void => {
      for (const c of n.childNodes) {
        if (c instanceof MiniElement) { if (matchesSel(c, selector)) out.push(c); visit(c) }
      }
    }
    visit(this)
    return out
  }
  querySelector(selector: string): MiniElement | null { return this.querySelectorAll(selector)[0] ?? null }
  click(): void { if (!this.hasAttribute('disabled')) this.dispatchEvent(new MiniEvent('click', { bubbles: true })) }
  focus(): void { if (this.ownerDocument) this.ownerDocument._activeElement = this }
  blur(): void { if (this.ownerDocument && this.ownerDocument._activeElement === this) this.ownerDocument._activeElement = this.ownerDocument.body }
}

class MiniButtonElement extends MiniElement {
  get disabled(): boolean { return this.hasAttribute('disabled') }
  set disabled(v: boolean) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled') }
}

class MiniInputElement extends MiniElement {
  private _value = ''
  disabled = false
  readOnly = false
  get type(): string { return this.getAttribute('type') || 'text' }
  set type(v: string) { this.setAttribute('type', String(v)) }
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
}

class MiniDocumentFragment extends MiniNode {
  constructor(doc: MiniDocument) { super(11, '#document-fragment', doc) }
}

class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement
  readonly body: MiniElement
  readonly defaultView: MiniWindow
  _activeElement: MiniElement | null = null
  oninput = null
  onchange = null
  onkeydown = null
  constructor(win: MiniWindow) {
    super(9, '#document', null)
    this.ownerDocument = this
    this.defaultView = win
    this.documentElement = new MiniElement('html', this)
    this.body = new MiniElement('body', this)
    this._activeElement = this.body
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.body)
  }
  get activeElement(): MiniElement | null { return this._activeElement }
  createElement(tag: string): MiniElement {
    const lower = String(tag).toLowerCase()
    if (lower === 'button') return new MiniButtonElement(lower, this)
    if (lower === 'input') return new MiniInputElement(lower, this)
    return new MiniElement(lower, this)
  }
  createElementNS(_ns: string, tag: string): MiniElement { return this.createElement(tag) }
  createTextNode(data: string): MiniText { return new MiniText(data, this) }
  createComment(data: string): MiniComment { return new MiniComment(data, this) }
  createDocumentFragment(): MiniDocumentFragment { return new MiniDocumentFragment(this) }
  querySelector(selector: string): MiniElement | null { return this.documentElement.querySelector(selector) }
  querySelectorAll(selector: string): MiniElement[] { return this.documentElement.querySelectorAll(selector) }
}

class MiniWindow {
  readonly document: MiniDocument
  readonly navigator: { userAgent: string; platform: string; clipboard: { writeText: (t: string) => Promise<void> } }
  readonly Node = MiniNode
  readonly Element = MiniElement
  readonly HTMLElement = MiniElement
  readonly HTMLButtonElement = MiniButtonElement
  readonly SVGElement = MiniElement
  readonly HTMLIFrameElement = MiniElement
  readonly HTMLInputElement = MiniInputElement
  readonly DocumentFragment = MiniDocumentFragment
  readonly Text = MiniText
  readonly Comment = MiniComment
  readonly Event = MiniEvent
  constructor(writeText: (t: string) => Promise<void>) {
    this.document = new MiniDocument(this)
    this.navigator = { userAgent: 'node-test-dom', platform: 'Win32', clipboard: { writeText } }
  }
  getComputedStyle(el: MiniElement) {
    return {
      overflowY: el.getAttribute('data-scroll') === 'true' ? 'auto' : 'visible',
      getPropertyValue: (k: string) => (k === 'overflow-y' && el.getAttribute('data-scroll') === 'true' ? 'auto' : ''),
    }
  }
}

function installDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const entries: Array<[string, unknown]> = [
    ['window', win], ['document', win.document], ['navigator', win.navigator],
    ['Node', MiniNode], ['Element', MiniElement], ['HTMLElement', MiniElement],
    ['HTMLButtonElement', MiniButtonElement], ['SVGElement', MiniElement],
    ['HTMLIFrameElement', MiniElement], ['HTMLInputElement', MiniInputElement],
    ['DocumentFragment', MiniDocumentFragment],
    ['Text', MiniText], ['Comment', MiniComment], ['Event', MiniEvent],
    ['getComputedStyle', win.getComputedStyle.bind(win)], ['IS_REACT_ACT_ENVIRONMENT', true],
  ]
  const prev = new Map<string, PropertyDescriptor | undefined>()
  for (const [k, v] of entries) {
    prev.set(k, Object.getOwnPropertyDescriptor(g, k))
    Object.defineProperty(g, k, { configurable: true, writable: true, value: v })
  }
  return () => {
    for (const [k, desc] of prev.entries()) {
      if (desc) Object.defineProperty(g, k, desc)
      else delete g[k]
    }
  }
}

const restoreBoot = installDom(new MiniWindow(async () => {}))
const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
restoreBoot()

const { default: SkillsFeature } = await import('../src/web/features/skills/index.js')
const {
  buildEmptyFilterGuidance,
  isImeComposingKeyEvent,
  isPromptDeliverySucceeded,
  popToSkillLayer,
} = await import('../src/web/features/skills/skills-model.js')
const { tr: shellTr } = await import('../src/web/shell/i18n.js')

const SAMPLE_DOCS: Record<string, { en: string; zh: string; path: string; pathZh: string }> = {
  wayfinder: {
    en: '## Alpha\nSee /ask-matt for routing.\n\n### Sub\n```sh\necho very-long-command-line-for-narrow-sidebar-overflow-check\n```',
    zh: '## 甲节\n可查看 /ask-matt 路由。',
    path: '/repo/skills/wayfinder/SKILL.md',
    pathZh: '/repo/skills-zh/wayfinder/SKILL.md',
  },
  'ask-matt': {
    en: '## Guide\nNext read /to-spec to formalize.',
    zh: '## 指南\n接着查看 /to-spec 编写规格。',
    path: '/repo/skills/ask-matt/SKILL.md',
    pathZh: '/repo/skills-zh/ask-matt/SKILL.md',
  },
  'to-spec': {
    en: '## Spec\nWrite a crisp specification.',
    zh: '## 规格\n写出清晰的规格说明。',
    path: '/repo/skills/to-spec/SKILL.md',
    pathZh: '/repo/skills-zh/to-spec/SKILL.md',
  },
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0))
}

function setReactInputValue(input: MiniInputElement, value: string): void {
  const prev = input.value
  const tracker = (input as unknown as { _valueTracker?: { setValue: (v: string) => void } })._valueTracker
  if (tracker) tracker.setValue(prev)
  input.value = value
  if (tracker && input.value === value) tracker.setValue(prev)
  input.dispatchEvent(new MiniEvent('input', { bubbles: true }))
  input.dispatchEvent(new MiniEvent('change', { bubbles: true }))
}

function createHarness(opts: {
  clipboardReject?: boolean
  deliverOk?: boolean
  deliverImpl?: (text: string) => Promise<{ ok: boolean; via: 'message' }>
} = {}) {
  const copied: string[] = []
  const toasts: string[] = []
  const delivered: string[] = []
  const win = new MiniWindow(async (text) => {
    if (opts.clipboardReject) throw new Error('clipboard denied')
    copied.push(text)
  })
  const restore = installDom(win)
  const scroller = win.document.createElement('div')
  scroller.setAttribute('data-scroll', 'true')
  scroller.scrollTop = 0
  win.document.body.appendChild(scroller)

  const mountEl = win.document.createElement('div')
  scroller.appendChild(mountEl)
  const root = ReactDOMClient.createRoot(mountEl as unknown as Element)

  const api = {
    getSwitchEpoch: () => 1,
    abortDomain: () => {},
    call: async (route: string, body: Record<string, unknown>) => {
      if (route === '/api/v1/skills.list') {
        return {
          ok: true as const,
          data: {
            skills: Object.keys(SAMPLE_DOCS).map((name) => ({ name, installed: true, source: 'plugin', path: SAMPLE_DOCS[name].path })),
          },
        }
      }
      if (route === '/api/v1/skills.readDoc') {
        const doc = SAMPLE_DOCS[String(body.skillName)]
        if (!doc) return { ok: false as const, error: { code: 'not_found', message: 'missing doc' } }
        return { ok: true as const, data: doc }
      }
      return { ok: false as const, error: { code: 'unknown', message: route } }
    },
  }
  const host = { openExternal: () => {} }
  const deliverPrompt = async (text: string) => {
    delivered.push(text)
    if (opts.deliverImpl) return opts.deliverImpl(text)
    return { ok: opts.deliverOk !== false, via: 'message' as const }
  }

  return {
    win, scroller, mountEl, root, copied, toasts, delivered,
    async mount() {
      await React.act(async () => {
        root.render(React.createElement(SkillsFeature, {
          store: {} as never,
          api: api as never,
          host: host as never,
          sync: {} as never,
          locale: 'zh',
          tr: (k: string, vars?: Record<string, string | number | boolean | null | undefined>) => shellTr('zh', k, vars),
          renderPrompt: (() => '') as never,
          activeCwd: '/repo',
          flashToast: (m: string) => toasts.push(m),
          deliverPrompt,
          navigateTab: () => {},
        }))
        await flush()
      })
    },
    async unmount() {
      await React.act(async () => { root.unmount() })
      restore()
    },
  }
}

describe('R05 双语技能页签操作动线与阅读体验优化', () => {
  it('纯函数校验：面包屑直跳、输入法组词判定、空结果引导文案与送达结果判定', () => {
    const mk = (id: number, name: string) => ({
      layerId: id, skillName: name, phase: 'ready' as const, bodyLang: 'en' as const,
      en: 'x', zh: null, path: null, pathZh: null, errorMessage: null, copied: false,
    })
    const stack = [mk(1, 'wayfinder'), mk(2, 'ask-matt'), mk(3, 'to-spec')]
    assert.deepEqual(popToSkillLayer(stack, 1).map((x) => x.layerId), [1])
    assert.deepEqual(popToSkillLayer(stack, 99).map((x) => x.layerId), [1, 2, 3])
    assert.equal(isImeComposingKeyEvent({ isComposing: true }), true)
    assert.equal(isImeComposingKeyEvent({ keyCode: 229 }), true)
    assert.equal(isImeComposingKeyEvent({ isComposing: false, keyCode: 27 }), false)
    assert.equal(isPromptDeliverySucceeded({ ok: false }), false)
    assert.equal(isPromptDeliverySucceeded({ ok: true }), true)
    assert.equal(isPromptDeliverySucceeded(true), true)
    const zhEmpty = buildEmptyFilterGuidance({ query: 'zzz', importance: 'core', importanceLabel: '核心', totalCount: 27, locale: 'zh' })
    assert.ok(zhEmpty.includes('zzz') && zhEmpty.includes('核心') && zhEmpty.includes('27'))
  })

  it('搜索框支持内联清空、Escape 清空保焦点（忽略 IME）、空结果重置引导与归还焦点', async () => {
    const h = createHarness()
    try {
      await h.mount()
      const input = h.mountEl.querySelector('[data-testid="skills-search-input"]') as MiniInputElement
      assert.equal(h.mountEl.querySelector('[data-testid="skills-search-clear"]'), null, '空搜索词时不显示清空按钮')

      await React.act(async () => {
        input.focus()
        setReactInputValue(input, 'way')
      })
      assert.ok(h.mountEl.querySelector('[data-testid="skills-search-clear"]'), '非空搜索词应显示内联清空按钮')

      // IME 组词态下按 Escape 不得清空搜索词
      await React.act(async () => {
        input.dispatchEvent(new MiniEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }))
        input.dispatchEvent(new MiniEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true }))
      })
      assert.equal(input.value, 'way', '输入法组词态 Escape 不应清空搜索词')

      // 非组词态按 Escape 清空搜索词并保留焦点
      await React.act(async () => {
        input.dispatchEvent(new MiniEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      assert.equal(input.value, '', '非组词态 Escape 应清空搜索词')
      assert.equal(h.win.document.activeElement, input, 'Escape 清空后应保留搜索框焦点')

      // 内联清空按钮点击清空并保留焦点
      await React.act(async () => { setReactInputValue(input, 'ask') })
      await React.act(async () => { h.mountEl.querySelector('[data-testid="skills-search-clear"]')?.click() })
      assert.equal(input.value, '')
      assert.equal(h.win.document.activeElement, input)

      // 空结果引导文案 + 点击重置筛选恢复并聚焦搜索框
      await React.act(async () => { setReactInputValue(input, 'no-such-skill-xyz') })
      const guidance = h.mountEl.querySelector('[data-testid="skills-empty-guidance"]')?.textContent || ''
      assert.ok(guidance.includes('no-such-skill-xyz') && guidance.includes('重置筛选'))
      await React.act(async () => { h.mountEl.querySelector('[data-testid="skills-reset-filter-btn"]')?.click() })
      assert.equal(input.value, '')
      assert.equal(h.win.document.activeElement, input)
    } finally {
      await h.unmount()
    }
  })

  it('3 层详情栈面包屑直跳、滚动与焦点恢复、Escape 逐层退出及 TOC 高亮与 aria-live 统一反馈', async () => {
    const h = createHarness()
    try {
      await h.mount()
      h.scroller.scrollTop = 215
      await React.act(async () => {
        h.mountEl.querySelector('[data-testid="skill-detail-btn-wayfinder"]')?.click()
        await flush()
      })
      assert.equal(h.mountEl.querySelector('[data-testid="skill-breadcrumb-current"]')?.textContent, '/wayfinder')

      // TOC 双相位高亮交替（零 JS 定时器）
      await React.act(async () => { h.mountEl.querySelector('[data-testid="skill-toc-item-0"]')?.click() })
      assert.equal(h.mountEl.querySelector('[data-testid="skill-toc-item-0"]')?.getAttribute('aria-current'), 'location')
      assert.equal(h.mountEl.querySelector('[data-heading-idx="0"]')?.getAttribute('data-toc-target'), 'a')
      await React.act(async () => { h.mountEl.querySelector('[data-testid="skill-toc-item-1"]')?.click() })
      assert.equal(h.mountEl.querySelector('[data-heading-idx="1"]')?.getAttribute('data-toc-target'), 'b')
      assert.ok((h.mountEl.querySelector('[data-testid="skills-live-status"]')?.textContent || '').includes('Sub'))

      // 复制与直发统一 aria-live 播报
      await React.act(async () => { h.mountEl.querySelector('[data-testid="skill-copy-path"]')?.click(); await flush() })
      assert.ok(h.copied[0]?.includes('wayfinder'))
      assert.ok((h.mountEl.querySelector('[data-testid="skills-live-status"]')?.textContent || '').includes('已复制'))
      await React.act(async () => { h.mountEl.querySelector('[data-testid="skill-detail-trigger"]')?.click(); await flush() })
      assert.equal(h.delivered[0], '/wayfinder')
      assert.equal(h.mountEl.querySelector('[data-testid="skill-detail-trigger"]')?.getAttribute('data-sent'), 'done')
      assert.ok((h.mountEl.querySelector('[data-testid="skills-live-status"]')?.textContent || '').includes('已发送到对话'))

      // 滚动第 1 层后进入第 2 层，再进入第 3 层
      const body1 = h.mountEl.querySelector('[data-testid="skill-detail-body"]') as MiniElement
      body1.scrollTop = 180
      await React.act(async () => { h.mountEl.querySelector('[data-skill-ref="ask-matt"]')?.click(); await flush() })
      const body2 = h.mountEl.querySelector('[data-testid="skill-detail-body"]') as MiniElement
      body2.scrollTop = 95
      await React.act(async () => { h.mountEl.querySelector('[data-skill-ref="to-spec"]')?.click(); await flush() })

      // 验证完整面包屑
      assert.equal(h.mountEl.querySelector('[data-testid="skill-breadcrumb-item-0"]')?.textContent, '/wayfinder')
      assert.equal(h.mountEl.querySelector('[data-testid="skill-breadcrumb-item-1"]')?.textContent, '/ask-matt')
      assert.equal(h.mountEl.querySelector('[data-testid="skill-breadcrumb-current"]')?.textContent, '/to-spec')

      // IME 组词态、修饰组合键与外壳浮层打开时，Escape 均不得误退栈
      await React.act(async () => {
        h.win.document.dispatchEvent(new MiniEvent('keydown', { key: 'Escape', isComposing: true }))
        h.win.document.dispatchEvent(new MiniEvent('keydown', { key: 'Escape', keyCode: 229 }))
        h.win.document.dispatchEvent(new MiniEvent('keydown', { key: 'Escape', ctrlKey: true }))
      })
      assert.equal(h.mountEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-skill-name'), 'to-spec')

      const fakeDialog = h.win.document.createElement('div')
      fakeDialog.setAttribute('role', 'dialog')
      h.win.document.body.appendChild(fakeDialog)
      await React.act(async () => { h.win.document.dispatchEvent(new MiniEvent('keydown', { key: 'Escape' })) })
      assert.equal(h.mountEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-skill-name'), 'to-spec', '外壳浮层可见时 Escape 不得误退详情栈')
      fakeDialog.setAttribute('hidden', '')

      // 浮层隐藏后，正常 Escape 从第 3 层退回第 2 层，恢复 scrollTop=95 与 /to-spec 焦点
      await React.act(async () => { h.win.document.dispatchEvent(new MiniEvent('keydown', { key: 'Escape' })) })
      assert.equal(h.mountEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-skill-name'), 'ask-matt')
      assert.equal(h.mountEl.querySelector('[data-testid="skill-detail-body"]')?.scrollTop, 95)
      assert.equal((h.win.document.activeElement as MiniElement | null)?.getAttribute('data-skill-ref'), 'to-spec')

      // 点击面包屑直跳回第 1 层，恢复 scrollTop=180 与 /ask-matt 焦点
      await React.act(async () => { h.mountEl.querySelector('[data-testid="skill-breadcrumb-item-0"]')?.click() })
      assert.equal(h.mountEl.querySelector('[data-testid="skill-detail-reader"]')?.getAttribute('data-skill-name'), 'wayfinder')
      assert.equal(h.mountEl.querySelector('[data-testid="skill-detail-body"]')?.scrollTop, 180)
      assert.equal((h.win.document.activeElement as MiniElement | null)?.getAttribute('data-skill-ref'), 'ask-matt')

      // 点击面包屑「技能」返回列表，恢复外层滚动位置 215 与原触发按钮焦点
      await React.act(async () => { h.mountEl.querySelector('[data-testid="skill-breadcrumb-list"]')?.click() })
      assert.ok(h.mountEl.querySelector('[data-testid="skills-list-view"]'))
      assert.equal(h.scroller.scrollTop, 215)
      assert.equal((h.win.document.activeElement as MiniElement | null)?.getAttribute('data-testid'), 'skill-detail-btn-wayfinder')
    } finally {
      await h.unmount()
    }
  })

  it('直发失败与剪贴板回落均通过 aria-live 明确提示，且 skills.css 严守零裸色值与窄栏防溢出', async () => {
    const h = createHarness({ clipboardReject: true, deliverOk: false })
    try {
      await h.mount()
      await React.act(async () => { h.mountEl.querySelector('[data-testid="skill-detail-btn-wayfinder"]')?.click(); await flush() })
      await React.act(async () => { h.mountEl.querySelector('[data-testid="skill-copy-path"]')?.click(); await flush() })
      assert.equal(h.mountEl.querySelector('[data-testid="skill-copy-path"]')?.getAttribute('data-copied'), 'false', '剪贴板失败时不得显示为已复制')
      assert.notEqual(h.mountEl.querySelector('[data-testid="skill-copy-path"]')?.textContent, '已复制')
      assert.ok((h.mountEl.querySelector('[data-testid="skills-live-status"]')?.textContent || '').includes('/repo/skills/wayfinder/SKILL.md'))
      await React.act(async () => { h.mountEl.querySelector('[data-testid="skill-detail-trigger"]')?.click(); await flush() })
      assert.equal(h.mountEl.querySelector('[data-testid="skill-detail-trigger"]')?.getAttribute('data-sent'), 'error')
      assert.ok((h.mountEl.querySelector('[data-testid="skills-live-status"]')?.textContent || '').includes('失败'))
    } finally {
      await h.unmount()
    }

    const css = fsSync.readFileSync(path.join(REPO_ROOT, 'src/web/styles/skills.css'), 'utf8')
    assert.equal(/#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\(/.test(css), false, 'skills.css 严禁裸色值')
    assert.ok(css.includes('.ms-skills-reader-body') && css.includes('position: relative'), '正文滚动容器必须设置 position: relative 作为 offsetTop 基准')
    assert.ok(css.includes('.ms-skills-md pre') && css.includes('overflow-x: auto'), '长代码块必须 overflow-x: auto')
    assert.ok(css.includes('.ms-skills-md table') && css.includes('overflow-x: auto'), '宽表格必须 overflow-x: auto')
    assert.ok(css.includes('@container ms-skills-pane (max-width: 360px)'), '应包含 360px 窄侧栏容器查询')
  })

  it('直发按钮具备同步防连点锁、发送中 disabled/aria-busy 状态与完成后恢复', async () => {
    let resolveDeliver: ((val: { ok: boolean; via: 'message' }) => void) | null = null
    const h = createHarness({
      deliverImpl: () => new Promise((resolve) => { resolveDeliver = resolve }),
    })
    try {
      await h.mount()
      const btn = () => h.mountEl.querySelector('[data-testid="skill-trigger-btn-wayfinder"]') as MiniButtonElement
      await React.act(async () => {
        btn().click()
        btn().click()
      })
      assert.equal(h.delivered.length, 1, '快速双击应只触发一次 deliverPrompt')
      assert.equal(btn().disabled, true, '发送中按钮应禁用')
      assert.equal(btn().getAttribute('aria-busy'), 'true', '发送中按钮应标注 aria-busy')
      await React.act(async () => {
        resolveDeliver?.({ ok: true, via: 'message' })
        await flush()
      })
      assert.equal(btn().disabled, false, '发送完成后按钮应恢复可用')
      assert.equal(btn().getAttribute('aria-busy'), null, '发送完成后应移除 aria-busy')
      assert.equal(btn().getAttribute('data-sent'), 'done')
    } finally {
      await h.unmount()
    }
  })
})
