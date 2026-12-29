/**
 * tests/s07-skills-flow-upgrade.test.mts
 *
 * S07 双语技能页签操作动线升级回归测试：
 *   1. 纯函数校验：escapeRegExp、splitSearchHighlights、renderHighlightedText、resolveSkillListFocusIndex；
 *   2. 静态审计：严禁 dangerouslySetInnerHTML、零裸色值、TOC 与高亮实现无新增 JS 定时器；
 *   3. 匹配计数与安全 <mark> 高亮：中英文 skills.matchCount（aria-live="polite"）、名称/摘要切片高亮、
 *      正则元字符安全转义、HTML 注入零执行；
 *   4. 技能列表方向键导航：ArrowDown / ArrowUp / Home / End 移焦、边界钳制、同行次按钮切下一行主按钮、
 *      IME 组词态与修饰键跳过；
 *   5. 目录（TOC）活跃节指示：点击与滚动准确更新 aria-current="location" 与 .ms-skills-toc-active。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import * as path from 'node:path'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.js') && (specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL) {
      try {
        const tsx = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier.slice(0, -3) + '.tsx')
        if (fsSync.existsSync(tsx)) return { url: pathToFileURL(tsx).href, shortCircuit: true }
      } catch {
        // 回落默认解析
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.tsx')) {
      const source = fsSync.readFileSync(fileURLToPath(url), 'utf8')
      const out = esbuild.transformSync(source, {
        loader: 'tsx', jsx: 'automatic', format: 'esm', target: 'es2020', sourcefile: fileURLToPath(url),
      })
      return { format: 'module', source: out.code, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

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
    this.nodeType = nodeType; this.nodeName = nodeName; this.ownerDocument = doc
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
  addEventListener(type: string, fn: (e: MiniEvent) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(fn); this.listeners.set(type, list)
  }
  removeEventListener(type: string, fn: (e: MiniEvent) => void): void {
    const list = this.listeners.get(type)
    if (list) this.listeners.set(type, list.filter((x) => x !== fn))
  }
  dispatchEvent(event: MiniEvent): boolean {
    if (!event.target) event.target = this
    const chain: MiniNode[] = []
    let cur: MiniNode | null = this
    while (cur) { chain.push(cur); cur = cur.parentNode }
    const limit = event.bubbles ? chain.length : 1
    for (let i = 0; i < limit; i += 1) {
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
    if (rest.startsWith('.')) {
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
        if (c instanceof MiniElement) { if (matchesSingle(c, selector)) out.push(c); visit(c) }
      }
    }
    visit(this)
    return out
  }
  querySelector(selector: string): MiniElement | null { return this.querySelectorAll(selector)[0] ?? null }
  click(): void { if (!this.hasAttribute('disabled')) this.dispatchEvent(new MiniEvent('click', { bubbles: true })) }
  focus(): void { if (this.ownerDocument) this.ownerDocument._activeElement = this }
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
    super(9, '#document', null); this.ownerDocument = this; this.defaultView = win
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
}

class MiniWindow {
  readonly document: MiniDocument
  readonly navigator = { userAgent: 'node-test-dom', platform: 'Win32', clipboard: { writeText: async () => {} } }
  readonly Node = MiniNode; readonly Element = MiniElement; readonly HTMLElement = MiniElement
  readonly HTMLButtonElement = MiniButtonElement; readonly SVGElement = MiniElement
  readonly HTMLIFrameElement = MiniElement; readonly HTMLInputElement = MiniInputElement
  readonly DocumentFragment = MiniDocumentFragment; readonly Text = MiniText
  readonly Comment = MiniComment; readonly Event = MiniEvent
  constructor() { this.document = new MiniDocument(this) }
  getComputedStyle() { return { overflowY: 'visible', getPropertyValue: () => '' } }
}

function installDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const entries: Array<[string, unknown]> = [
    ['window', win], ['document', win.document], ['navigator', win.navigator],
    ['Node', MiniNode], ['Element', MiniElement], ['HTMLElement', MiniElement],
    ['HTMLButtonElement', MiniButtonElement], ['SVGElement', MiniElement],
    ['HTMLIFrameElement', MiniElement], ['HTMLInputElement', MiniInputElement],
    ['DocumentFragment', MiniDocumentFragment], ['Text', MiniText], ['Comment', MiniComment],
    ['Event', MiniEvent], ['getComputedStyle', win.getComputedStyle.bind(win)], ['IS_REACT_ACT_ENVIRONMENT', true],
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

const restoreBoot = installDom(new MiniWindow())
const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
restoreBoot()

const {
  escapeRegExp,
  renderHighlightedText,
  resolveSkillListFocusIndex,
  splitSearchHighlights,
} = await import('../src/web/features/skills/skills-search-highlight.js')
const { SkillsList } = await import('../src/web/features/skills/SkillsList.js')
const { SkillDetailReader } = await import('../src/web/features/skills/SkillDetailReader.js')
const { tr: shellTr } = await import('../src/web/shell/i18n.js')

function setReactInputValue(input: MiniInputElement, value: string): void {
  const prev = input.value
  const tracker = (input as unknown as { _valueTracker?: { setValue: (v: string) => void } })._valueTracker
  if (tracker) tracker.setValue(prev)
  input.value = value
  if (tracker && input.value === value) tracker.setValue(prev)
  input.dispatchEvent(new MiniEvent('input', { bubbles: true }))
  input.dispatchEvent(new MiniEvent('change', { bubbles: true }))
}

const SAMPLE_ITEMS = [
  { name: 'wayfinder', importance: 'core' as const, recommended: false, installed: true, source: 'plugin', path: '/p/wayfinder' },
  { name: 'ask-matt', importance: 'core' as const, recommended: true, installed: true, source: 'plugin', path: '/p/ask-matt' },
  { name: 'to-spec', importance: 'common' as const, recommended: false, installed: true, source: 'plugin', path: '/p/to-spec' },
]

describe('S07 双语技能页签操作动线升级', () => {
  it('纯函数：正则元字符安全转义、高亮切片、零 HTML 注入与方向键索引钳制', () => {
    assert.equal(escapeRegExp('a.*+?^${}()|[]\\b'), 'a\\.\\*\\+\\?\\^\\$\\{\\}\\(\\)\\|\\[\\]\\\\b')
    assert.deepEqual(splitSearchHighlights('wayfinder', '  '), [{ text: 'wayfinder', matched: false }])
    assert.deepEqual(splitSearchHighlights('/Wayfinder', 'way'), [
      { text: '/', matched: false },
      { text: 'Way', matched: true },
      { text: 'finder', matched: false },
    ])
    const metaParts = splitSearchHighlights('price (a+b) [ok]?', '(a+b)')
    assert.deepEqual(metaParts.filter((p) => p.matched).map((p) => p.text), ['(a+b)'])

    const xssNode = renderHighlightedText('<script>alert(1)</script>', '<script>')
    const serialized = JSON.stringify(xssNode)
    assert.ok(serialized.includes('ms-search-mark'))
    assert.equal(serialized.includes('dangerouslySetInnerHTML'), false)

    assert.equal(resolveSkillListFocusIndex(-1, 3, 'ArrowDown'), 0)
    assert.equal(resolveSkillListFocusIndex(0, 3, 'ArrowDown'), 1)
    assert.equal(resolveSkillListFocusIndex(2, 3, 'ArrowDown'), 2)
    assert.equal(resolveSkillListFocusIndex(0, 3, 'ArrowUp'), 0)
    assert.equal(resolveSkillListFocusIndex(2, 3, 'ArrowUp'), 1)
    assert.equal(resolveSkillListFocusIndex(1, 3, 'Home'), 0)
    assert.equal(resolveSkillListFocusIndex(1, 3, 'End'), 2)
    assert.equal(resolveSkillListFocusIndex(0, 0, 'ArrowDown'), null)
    assert.equal(resolveSkillListFocusIndex(0, 3, 'Enter'), null)
  })

  it('静态审计：skills 目录严禁 dangerouslySetInnerHTML、零裸色值且无新增定时器', () => {
    const stripComments = (src: string): string =>
      src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const dir = path.join(REPO_ROOT, 'src/web/features/skills')
    for (const file of fsSync.readdirSync(dir)) {
      const code = stripComments(fsSync.readFileSync(path.join(dir, file), 'utf8'))
      assert.equal(code.includes('dangerouslySetInnerHTML'), false, `${file} 严禁 dangerouslySetInnerHTML`)
      assert.equal(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/.test(code), false, `${file} 严禁裸色值`)
    }
    for (const file of ['skills-search-highlight.ts', 'SkillsList.tsx', 'SkillDetailNav.tsx', 'SkillDetailReader.tsx']) {
      const code = stripComments(fsSync.readFileSync(path.join(dir, file), 'utf8'))
      assert.equal(/\b(setTimeout|setInterval)\s*\(/.test(code), false, `${file} 不应引入额外 JS 定时器`)
    }
  })

  it('匹配数（aria-live="polite"）、<mark class="ms-search-mark"> 高亮与正则/HTML 安全过滤', async () => {
    const win = new MiniWindow()
    const restore = installDom(win)
    const mount = win.document.createElement('div')
    win.document.body.appendChild(mount)
    const root = ReactDOMClient.createRoot(mount as unknown as Element)
    const renderWithLocale = async (locale: 'zh' | 'en') => {
      await React.act(async () => {
        root.render(React.createElement(SkillsList, {
          items: SAMPLE_ITEMS,
          locale,
          tr: (k: string, vars?: Record<string, string | number | boolean | null | undefined>) => shellTr(locale, k, vars),
          loading: false,
          error: null,
          onReload: () => {},
          onOpenDetail: () => {},
          onTrigger: () => {},
        }))
      })
    }
    try {
      await renderWithLocale('zh')
      const input = mount.querySelector('[data-testid="skills-search-input"]') as MiniInputElement
      assert.equal(mount.querySelector('[data-testid="skills-match-count"]'), null, '无搜索词时不显示匹配数')

      await React.act(async () => { setReactInputValue(input, 'way') })
      const countZh = mount.querySelector('[data-testid="skills-match-count"]')
      assert.ok(countZh, '有搜索词时应显示 skills.matchCount')
      assert.equal(countZh.getAttribute('aria-live'), 'polite')
      assert.equal(countZh.textContent, shellTr('zh', 'skills.matchCount', { count: 1 }))
      const marks = mount.querySelectorAll('mark.ms-search-mark')
      assert.ok(marks.length >= 1, '命中名称或摘要应渲染 <mark class="ms-search-mark">')
      assert.ok(marks.some((m) => m.textContent.toLowerCase() === 'way'))

      await renderWithLocale('en')
      assert.equal(mount.querySelector('[data-testid="skills-match-count"]')?.textContent, shellTr('en', 'skills.matchCount', { count: 1 }))

      // 正则特殊字符与 HTML 注入测试：不得抛错、不得创建 img/script 元素
      await React.act(async () => { setReactInputValue(input, '.*+?(<img src=x onerror=alert(1)>)') })
      assert.equal(mount.querySelector('[data-testid="skills-match-count"]')?.textContent, shellTr('en', 'skills.matchCount', { count: 0 }))
      assert.equal(mount.querySelectorAll('img').length, 0)
      assert.equal(mount.querySelectorAll('script').length, 0)
    } finally {
      await React.act(async () => { root.unmount() })
      restore()
    }
  })

  it('技能列表方向键（ArrowDown/ArrowUp/Home/End）移焦并跳过 IME 组词态与修饰键', async () => {
    const win = new MiniWindow()
    const restore = installDom(win)
    const mount = win.document.createElement('div')
    win.document.body.appendChild(mount)
    const root = ReactDOMClient.createRoot(mount as unknown as Element)
    try {
      await React.act(async () => {
        root.render(React.createElement(SkillsList, {
          items: SAMPLE_ITEMS,
          locale: 'zh',
          tr: (k: string, vars?: Record<string, string | number | boolean | null | undefined>) => shellTr('zh', k, vars),
          loading: false,
          error: null,
          onReload: () => {},
          onOpenDetail: () => {},
          onTrigger: () => {},
        }))
      })
      const btn0 = mount.querySelector('[data-testid="skill-detail-btn-wayfinder"]') as MiniButtonElement
      const btn1 = mount.querySelector('[data-testid="skill-detail-btn-ask-matt"]') as MiniButtonElement
      const btn2 = mount.querySelector('[data-testid="skill-detail-btn-to-spec"]') as MiniButtonElement
      const trigger1 = mount.querySelector('[data-testid="skill-trigger-btn-ask-matt"]') as MiniButtonElement

      btn0.focus()
      btn0.dispatchEvent(new MiniEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      assert.equal(win.document.activeElement, btn1)

      // IME 组词态与修饰键必须跳过
      btn1.dispatchEvent(new MiniEvent('keydown', { key: 'ArrowDown', isComposing: true, bubbles: true }))
      assert.equal(win.document.activeElement, btn1)
      btn1.dispatchEvent(new MiniEvent('keydown', { key: 'ArrowDown', keyCode: 229, bubbles: true }))
      assert.equal(win.document.activeElement, btn1)
      btn1.dispatchEvent(new MiniEvent('keydown', { key: 'ArrowDown', ctrlKey: true, bubbles: true }))
      assert.equal(win.document.activeElement, btn1)

      // 从同行发送按钮按 ArrowDown 应移至下一项主按钮
      trigger1.focus()
      trigger1.dispatchEvent(new MiniEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      assert.equal(win.document.activeElement, btn2)

      // 边界钳制与 Home / End
      btn2.dispatchEvent(new MiniEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      assert.equal(win.document.activeElement, btn2)
      btn2.dispatchEvent(new MiniEvent('keydown', { key: 'Home', bubbles: true }))
      assert.equal(win.document.activeElement, btn0)
      btn0.dispatchEvent(new MiniEvent('keydown', { key: 'ArrowUp', bubbles: true }))
      assert.equal(win.document.activeElement, btn0)
      btn0.dispatchEvent(new MiniEvent('keydown', { key: 'End', bubbles: true }))
      assert.equal(win.document.activeElement, btn2)
    } finally {
      await React.act(async () => { root.unmount() })
      restore()
    }
  })

  it('阅读器 TOC 活跃项随点击与滚动更新 aria-current="location" 与 .ms-skills-toc-active', async () => {
    const win = new MiniWindow()
    const restore = installDom(win)
    const mount = win.document.createElement('div')
    win.document.body.appendChild(mount)
    const root = ReactDOMClient.createRoot(mount as unknown as Element)
    const layer = {
      layerId: 1, skillName: 'wayfinder', phase: 'ready' as const, bodyLang: 'en' as const,
      en: '## First\nIntro text.\n\n## Second\nMore details.',
      zh: null, path: '/p/wayfinder/SKILL.md', pathZh: null, errorMessage: null, copied: false,
    }
    try {
      await React.act(async () => {
        root.render(React.createElement(SkillDetailReader, {
          layer, stack: [layer], stackDepth: 1, locale: 'zh',
          tr: (k: string, vars?: Record<string, string | number | boolean | null | undefined>) => shellTr('zh', k, vars),
          onClose: () => {}, onRetry: () => {}, onToggleLang: () => {},
          onCopyPath: () => {}, onTrigger: () => {}, onOpenSkill: () => {},
        }))
      })
      const toc0 = () => mount.querySelector('[data-testid="skill-toc-item-0"]') as MiniButtonElement
      const toc1 = () => mount.querySelector('[data-testid="skill-toc-item-1"]') as MiniButtonElement
      const body = mount.querySelector('[data-testid="skill-detail-body"]') as MiniElement
      const h0 = mount.querySelector('[data-heading-idx="0"]') as MiniElement
      const h1 = mount.querySelector('[data-heading-idx="1"]') as MiniElement
      h0.offsetTop = 60
      h1.offsetTop = 320

      await React.act(async () => { toc0().click() })
      assert.equal(toc0().getAttribute('aria-current'), 'location')
      assert.equal(toc0().classList.contains('ms-skills-toc-active'), true)
      assert.equal(toc1().getAttribute('aria-current'), null)

      // 向下滚动超过第 1 节标题偏移量
      await React.act(async () => {
        body.scrollTop = 310
        body.dispatchEvent(new MiniEvent('scroll', { bubbles: true }))
      })
      assert.equal(toc1().getAttribute('aria-current'), 'location')
      assert.equal(toc1().classList.contains('ms-skills-toc-active'), true)
      assert.equal(toc0().classList.contains('ms-skills-toc-active'), false)

      // 滚回顶部高于第一节标题位置，应清除活跃项
      await React.act(async () => {
        body.scrollTop = 0
        body.dispatchEvent(new MiniEvent('scroll', { bubbles: true }))
      })
      assert.equal(toc0().getAttribute('aria-current'), null)
      assert.equal(toc1().getAttribute('aria-current'), null)
    } finally {
      await React.act(async () => { root.unmount() })
      restore()
    }
  })
})
