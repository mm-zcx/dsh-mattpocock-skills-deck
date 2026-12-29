/**
 * tests/r11-shared-ui-primitives.test.mts
 *
 * R11 跨页签共享 UI 原语与 API 客户端验收测试：
 *   1. safe-markdown.ts：表格、任务清单（含嵌套结构）、长 URL 换行、围栏代码块配对与 XSS 协议拦截；
 *   2. CardMoreMenu.tsx：同屏互斥展开、点击外部收起、Escape 跳过组词态并归还焦点至 summary；
 *   3. DetailShell.tsx：窄侧栏吸顶头栏、返回按钮无障碍属性与标题截断保护；
 *   4. client.ts / client-helpers.ts：超时/断连/取消/HTTP 异常统一中文提示与重连原因净化。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import { registerHooks } from 'node:module'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// 测试内注册 .tsx 即时转译钩子，直接加载 CardMoreMenu.tsx 与 DetailShell.tsx。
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

const {
  extractMarkdownHeadings,
  renderSafeMarkdown,
  sanitizeMarkdownUrl,
} = await import('../src/web/shared/safe-markdown.js')
const { CardMoreMenu } = await import('../src/web/shared/CardMoreMenu.js')
const { DetailShell } = await import('../src/web/shared/DetailShell.js')
const { createWebApiClient } = await import('../src/web/api/client.js')
const {
  formatCancelMessage,
  formatHttpStatusMessage,
  normalizeServerError,
  staleEpochError,
} = await import('../src/web/api/client-helpers.js')

// ---------------------------------------------------------------------------
// 轻量 DOM 夹具（专供 Node 24 下运行真实 React 19 createRoot + act）
// ---------------------------------------------------------------------------

class MiniEvent {
  readonly type: string
  readonly bubbles: boolean
  readonly cancelable: boolean
  target: unknown = null
  currentTarget: unknown = null
  defaultPrevented = false
  propagationStopped = false

  constructor(type: string, init: { bubbles?: boolean; cancelable?: boolean } = {}) {
    this.type = type
    this.bubbles = Boolean(init.bubbles)
    this.cancelable = init.cancelable !== false
  }
  preventDefault(): void { if (this.cancelable) this.defaultPrevented = true }
  stopPropagation(): void { this.propagationStopped = true }
}

class MiniKeyboardEvent extends MiniEvent {
  readonly key: string
  readonly isComposing: boolean
  readonly keyCode: number
  constructor(type: string, init: { key?: string; isComposing?: boolean; keyCode?: number } = {}) {
    super(type, { bubbles: true, cancelable: true })
    this.key = init.key ?? ''
    this.isComposing = Boolean(init.isComposing)
    this.keyCode = init.keyCode ?? (this.key ? this.key.charCodeAt(0) : 0)
  }
}

class MiniNode {
  readonly nodeType: number
  readonly nodeName: string
  ownerDocument: MiniDocument | null
  parentNode: MiniNode | null = null
  childNodes: MiniNode[] = []
  private readonly listeners = new Map<string, Array<{ fn: (e: MiniEvent) => void; capture: boolean }>>()

  constructor(nodeType: number, nodeName: string, doc: MiniDocument | null) {
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.ownerDocument = doc
  }
  get parentElement(): MiniElement | null {
    return this.parentNode && this.parentNode.nodeType === 1 ? (this.parentNode as MiniElement) : null
  }
  get firstChild(): MiniNode | null { return this.childNodes[0] ?? null }
  get lastChild(): MiniNode | null { return this.childNodes[this.childNodes.length - 1] ?? null }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx > 0 ? this.parentNode.childNodes[idx - 1] : null
  }
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join('') }
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null
    this.childNodes = []
    if (v && this.ownerDocument) this.appendChild(this.ownerDocument.createTextNode(v))
  }
  appendChild<T extends MiniNode>(child: T): T { return this.insertBefore(child, null) }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    if (ref) {
      const idx = this.childNodes.indexOf(ref)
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
  contains(other: unknown): boolean {
    let cur = other as MiniNode | null
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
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
    const chain: MiniNode[] = []
    let cur: MiniNode | null = this
    while (cur) { chain.push(cur); cur = cur.parentNode }
    for (let i = chain.length - 1; i >= 0; i--) {
      if (event.propagationStopped) break
      const node = chain[i]
      event.currentTarget = node
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (entry.capture) entry.fn(event)
      }
    }
    const bubbleEnd = event.bubbles ? chain.length : 1
    for (let i = 0; i < bubbleEnd; i++) {
      if (event.propagationStopped) break
      const node = chain[i]
      event.currentTarget = node
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (!entry.capture) entry.fn(event)
      }
    }
    return !event.defaultPrevented
  }
}

class MiniText extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) { super(3, '#text', doc); this.data = data }
  override get textContent(): string { return this.data }
  override set textContent(v: string) { this.data = String(v) }
}

class MiniElement extends MiniNode {
  readonly tagName: string
  readonly attrs = new Map<string, string>()
  readonly style = { setProperty() {}, removeProperty() {}, getPropertyValue() { return '' } }
  focusCount = 0

  constructor(tag: string, doc: MiniDocument) {
    super(1, tag.toUpperCase(), doc)
    this.tagName = tag.toUpperCase()
  }
  get namespaceURI(): string { return 'http://www.w3.org/1999/xhtml' }
  get className(): string { return this.getAttribute('class') ?? '' }
  set className(v: string) { this.setAttribute('class', v) }
  get open(): boolean { return this.hasAttribute('open') }
  set open(val: boolean) {
    if (val) this.setAttribute('open', '')
    else this.removeAttribute('open')
  }
  setAttribute(name: string, val: string): void { this.attrs.set(name.toLowerCase(), String(val)) }
  getAttribute(name: string): string | null { return this.attrs.get(name.toLowerCase()) ?? null }
  removeAttribute(name: string): void { this.attrs.delete(name.toLowerCase()) }
  hasAttribute(name: string): boolean { return this.attrs.has(name.toLowerCase()) }
  focus(): void {
    this.focusCount += 1
    if (this.ownerDocument) this.ownerDocument.activeElement = this
  }
  click(): void {
    this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }))
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = []
    const match = (el: MiniElement): boolean => {
      if (selector.startsWith('[data-testid="') && selector.endsWith('"]')) {
        const expected = selector.slice('[data-testid="'.length, -2)
        return el.getAttribute('data-testid') === expected
      }
      return el.tagName.toLowerCase() === selector.toLowerCase()
    }
    const visit = (node: MiniNode): void => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (match(child)) out.push(child)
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
}

class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement
  readonly head: MiniElement
  readonly body: MiniElement
  readonly defaultView: Record<string, unknown>
  activeElement: MiniElement | null = null

  constructor(win: Record<string, unknown>) {
    super(9, '#document', null)
    this.ownerDocument = this
    this.defaultView = win
    this.documentElement = new MiniElement('html', this)
    this.head = new MiniElement('head', this)
    this.body = new MiniElement('body', this)
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
    this.activeElement = this.body
  }
  createElement(tag: string): MiniElement { return new MiniElement(tag, this) }
  createElementNS(_ns: string, tag: string): MiniElement { return new MiniElement(tag, this) }
  createTextNode(data: string): MiniText { return new MiniText(data, this) }
}

async function withMiniDom(fn: (ctx: { document: MiniDocument; rootEl: MiniElement }) => Promise<void>): Promise<void> {
  const g = globalThis as Record<string, unknown>
  const win: Record<string, unknown> = {
    Event: MiniEvent,
    KeyboardEvent: MiniKeyboardEvent,
    Node: MiniNode,
    Element: MiniElement,
    HTMLElement: MiniElement,
    HTMLIFrameElement: class HTMLIFrameElement {},
    ShadowRoot: class ShadowRoot {},
    addEventListener() {},
    removeEventListener() {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    navigator: { userAgent: 'node-test' },
  }
  const doc = new MiniDocument(win)
  win.document = doc
  const saved = new Map<string, PropertyDescriptor | undefined>()
  const globals: Record<string, unknown> = {
    window: win,
    document: doc,
    Node: MiniNode,
    Element: MiniElement,
    HTMLElement: MiniElement,
    HTMLIFrameElement: class HTMLIFrameElement {},
    ShadowRoot: class ShadowRoot {},
    Event: MiniEvent,
    KeyboardEvent: MiniKeyboardEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  for (const [k, v] of Object.entries(globals)) {
    saved.set(k, Object.getOwnPropertyDescriptor(g, k))
    Object.defineProperty(g, k, { configurable: true, writable: true, value: v })
  }
  const rootEl = doc.createElement('div')
  doc.body.appendChild(rootEl)
  try {
    await fn({ document: doc, rootEl })
  } finally {
    for (const [k, desc] of saved.entries()) {
      if (desc) Object.defineProperty(g, k, desc)
      else delete g[k]
    }
  }
}

describe('safe-markdown 渲染加固与 XSS 严防', () => {
  it('正确解析 GFM 表格、对齐方式、转义竖线及行内代码里的竖线', () => {
    const md = [
      '| 名称 | 数量 | 说明 |',
      '| :--- | :---: | ---: |',
      '| `a \\| b` | 2 | **重点** |',
      '| c | 3 | 普通\\|文本 |',
    ].join('\n')
    const html = renderToStaticMarkup(renderSafeMarkdown({ md }))
    assert.ok(html.includes('class="ms-md-table-wrap"'))
    assert.ok(html.includes('overflow-x:auto'))
    assert.ok(html.includes('text-align:center'))
    assert.ok(html.includes('text-align:right'))
    assert.ok(html.includes('<code class="ms-md-inline-code">a | b</code>'))
    assert.ok(html.includes('<strong>重点</strong>'))
    assert.ok(html.includes('普通|文本'))
    assert.equal(/#[0-9a-f]{3,6}\b/i.test(html), false, '表格样式严禁使用裸色值')
  })

  it('任务清单将嵌套子列表置于 label 之外，并兼容制表符缩进与首行缩进后回退', () => {
    const md = [
      '  - [x] 已完成首项',
      '    - [ ] 子任务',
      '- [X] 顶层大写勾选',
      '\t- 制表符嵌套项',
      '- [ ]',
    ].join('\n')
    const html = renderToStaticMarkup(renderSafeMarkdown({ md }))
    assert.ok(html.includes('data-task-checked="true"'))
    assert.ok(html.includes('data-task-checked="false"'))
    assert.ok(html.includes('顶层大写勾选'), '首行缩进后回退的列表项不得丢失')
    assert.ok(html.includes('制表符嵌套项'), '制表符缩进应正确生成嵌套列表')
    assert.equal(/<label[^>]*>(?:(?!<\/label>).)*<ul/.test(html), false, '嵌套 ul 不得渲染在 label 内部')
  })

  it('长 URL 换行、平衡括号链接与尖括号自动链接正确渲染', () => {
    const md = [
      '参考 https://example.com/very/long/path/segment/alpha/beta/gamma，',
      '以及 [维基](https://en.wikipedia.org/wiki/Foo_(bar) "标题") 与 <https://example.org/doc> 。',
    ].join('\n')
    const html = renderToStaticMarkup(renderSafeMarkdown({ md }))
    assert.ok(html.includes('href="https://example.com/very/long/path/segment/alpha/beta/gamma"'))
    assert.ok(html.includes('href="https://en.wikipedia.org/wiki/Foo_(bar)"'))
    assert.ok(html.includes('href="https://example.org/doc"'))
    assert.ok(html.includes('overflow-wrap:anywhere'))
  })

  it('围栏代码块支持 ~~~ 与长反引号配对，并跳过代码块内假标题', () => {
    const md = [
      '## 真实标题',
      '````md',
      '```',
      '## 代码内假标题',
      '```',
      '````',
      '~~~ts',
      '## 波浪号内假标题',
      'const ok = true',
      '~~~',
    ].join('\n')
    const headings = extractMarkdownHeadings(md)
    assert.equal(headings.length, 1)
    assert.equal(headings[0].text, '真实标题')
    const html = renderToStaticMarkup(renderSafeMarkdown({ md }))
    assert.ok(html.includes('data-code-lang="md"'))
    assert.ok(html.includes('data-code-lang="ts"'))
    assert.ok(html.includes('class="language-ts"'))
    assert.ok(html.includes('## 代码内假标题'))
  })

  it('严格拦截 javascript / data / vbscript 等危险协议、实体混淆与占位符伪造', () => {
    const dangerous = [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      ' javascript:alert(1)',
      'javascript&#58;alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'http:alert(1)',
      'https:\\\\evil.example',
    ]
    for (const url of dangerous) {
      assert.equal(sanitizeMarkdownUrl(url, true), null, `应拦截危险链接协议：${url}`)
      assert.equal(sanitizeMarkdownUrl(url, false), null, `应拦截危险图片协议：${url}`)
    }
    assert.equal(sanitizeMarkdownUrl('http://example.com/a', false), null, '图片仅允许 https://')
    assert.equal(sanitizeMarkdownUrl('https://example.com/a.png', false), 'https://example.com/a.png')

    const md = [
      '[坏1](javascript:alert(1)) [坏2](data:text/html,<svg>) [坏3](vbscript:msg(1))',
      '<javascript:alert(2)> ![图](data:image/svg+xml,<svg onload=1>)',
      '[好](https://example.com/safe) 伪造占位符\u0002A0\u0002',
    ].join('\n')
    const html = renderToStaticMarkup(renderSafeMarkdown({ md }))
    assert.equal(html.includes('javascript:alert(1)"'), false)
    assert.equal(html.includes('href="javascript:'), false)
    assert.equal(html.includes('href="data:'), false)
    assert.equal(html.includes('href="vbscript:'), false)
    assert.equal(html.includes('<img'), false)
    assert.equal(html.includes('dangerouslySetInnerHTML'), false)
    assert.equal((html.match(/href="https:\/\/example\.com\/safe"/g) ?? []).length, 1, '伪造占位符不得复制链接')
  })

  it('链接内行内代码/转义字符与图片 alt 不得丢失或泄露内部占位符', () => {
    const md = [
      '[`code`](https://example.com) [a\\*b](https://example.com) [a\\]b](https://example.com)',
      '![alt with `code`](https://example.com/a.png) ![](https://example.com/empty.png)',
    ].join('\n')
    const html = renderToStaticMarkup(renderSafeMarkdown({ md }))
    assert.ok(html.includes('<code class="ms-md-inline-code">code</code></a>'))
    assert.ok(html.includes('>a*b</a>'))
    assert.ok(html.includes('>a]b</a>'))
    assert.ok(html.includes('alt="alt with code"'))
    assert.ok(html.includes('alt="图片"'))
    assert.equal(html.includes('\u0002'), false, '渲染结果严禁残留控制占位符')
    assert.equal(html.includes('A0'), false, '渲染结果严禁残留占位符索引文本 A0')
  })
})

describe('CardMoreMenu 原生 details 交互完善', () => {
  it('支持同屏互斥展开、点击外部收起、跳过输入法组词态 Escape 并归还焦点', async () => {
    await withMiniDom(async ({ document, rootEl }) => {
      const { createRoot } = await import('react-dom/client')
      const clicked: string[] = []
      const root = createRoot(rootEl as unknown as Element)

      await React.act(async () => {
        root.render(
          React.createElement(
            'div',
            null,
            React.createElement(CardMoreMenu, {
              testId: 'menu-a',
              ariaLabel: '菜单一',
              items: [{ id: 'a1', label: '操作一', testId: 'item-a1', onClick: () => clicked.push('a1') }],
            }),
            React.createElement(CardMoreMenu, {
              testId: 'menu-b',
              ariaLabel: '菜单二',
              items: [{ id: 'b1', label: '操作二', testId: 'item-b1', onClick: () => clicked.push('b1') }],
            }),
            React.createElement('button', { type: 'button', 'data-testid': 'outside-btn' }, '外部'),
          ),
        )
      })

      const summaryA = rootEl.querySelector('[data-testid="menu-a"]')!
      const summaryB = rootEl.querySelector('[data-testid="menu-b"]')!
      const detailsA = summaryA.parentElement!
      const detailsB = summaryB.parentElement!
      const outsideBtn = rootEl.querySelector('[data-testid="outside-btn"]')!

      // 闭合态保留 menuitem DOM。
      assert.ok(rootEl.querySelector('[data-testid="item-a1"]'))
      assert.equal(summaryA.getAttribute('aria-haspopup'), 'menu')
      assert.equal(summaryA.getAttribute('aria-expanded'), 'false')

      // 打开菜单 A，再打开菜单 B，菜单 A 必须自动收起。
      await React.act(async () => {
        detailsA.open = true
        detailsA.dispatchEvent(new MiniEvent('toggle'))
      })
      assert.equal(detailsA.open, true)
      assert.equal(summaryA.getAttribute('aria-expanded'), 'true')

      await React.act(async () => {
        detailsB.open = true
        detailsB.dispatchEvent(new MiniEvent('toggle'))
      })
      assert.equal(detailsB.open, true)
      assert.equal(detailsA.open, false, '打开第二个菜单应自动收起第一个菜单')
      assert.equal(summaryA.getAttribute('aria-expanded'), 'false')

      // 输入法组词态按 Escape 不收起。
      await React.act(async () => {
        document.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Escape', isComposing: true }))
      })
      assert.equal(detailsB.open, true, '输入法组词态按 Escape 不应关闭菜单')

      // 正常 Escape 收起并把焦点归还 summary。
      await React.act(async () => {
        document.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Escape' }))
      })
      assert.equal(detailsB.open, false)
      assert.equal(document.activeElement, summaryB, 'Escape 收起后应把焦点归还触发器')

      // 点击外部自动收起且不抢回焦点。
      await React.act(async () => {
        detailsA.open = true
        detailsA.dispatchEvent(new MiniEvent('toggle'))
      })
      outsideBtn.focus()
      await React.act(async () => {
        outsideBtn.dispatchEvent(new MiniEvent('pointerdown', { bubbles: true }))
      })
      assert.equal(detailsA.open, false)
      assert.equal(document.activeElement, outsideBtn, '点击外部收起不应抢夺外部焦点')

      // 点击菜单项触发回调并收起。
      await React.act(async () => {
        detailsA.open = true
        detailsA.dispatchEvent(new MiniEvent('toggle'))
        rootEl.querySelector('[data-testid="item-a1"]')!.click()
      })
      assert.deepEqual(clicked, ['a1'])
      assert.equal(detailsA.open, false)

      await React.act(async () => { root.unmount() })
    })
  })
})

describe('DetailShell 窄屏吸顶返回与无障碍属性', () => {
  it('返回按钮自带去箭头后的 aria-label 与 title，headerTitle 截断不撑破容器', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        DetailShell,
        {
          testId: 'detail-shell-test',
          backTestId: 'back-btn',
          backLabel: '← 返回列表',
          headerTitle: '这是一个在窄侧栏中非常非常长的工单标题用于验证单行省略截断',
          onBack: () => {},
          footer: React.createElement('span', null, '底部栏'),
        },
        React.createElement('p', null, '正文'),
      ),
    )
    assert.ok(html.includes('aria-label="返回列表"'))
    assert.ok(html.includes('title="返回列表"'))
    assert.ok(html.includes('position:sticky'))
    assert.ok(html.includes('text-overflow:ellipsis'))
    assert.ok(html.includes('class="ms-detail-header-title"'))
    assert.equal(/#[0-9a-f]{3,6}\b/i.test(html), false, 'DetailShell 严禁使用裸色值')
  })
})

describe('API 客户端重连状态与中文错误文案净化', () => {
  it('normalizeServerError 不暴露裸英文异常、堆栈或 HTTP 状态码细节', () => {
    const cases: Array<{ raw: unknown; status: number; forbid: RegExp }> = [
      { raw: { error: { code: 'internal', message: 'Internal Server Error' } }, status: 500, forbid: /HTTP|Internal Server Error/i },
      { raw: { error: { message: 'ECONNREFUSED 127.0.0.1:9000\n    at TCPConnectWrap.afterConnect' } }, status: 502, forbid: /ECONNREFUSED|at TCP|HTTP/i },
      { raw: { error: { message: 'Unexpected token < in JSON at position 0' } }, status: 502, forbid: /Unexpected token|JSON|HTTP/i },
      { raw: { error: { message: '请求失败（HTTP 503）' } }, status: 503, forbid: /HTTP|503/i },
      { raw: null, status: 504, forbid: /HTTP|504/i },
    ]
    for (const c of cases) {
      const normalized = normalizeServerError(c.raw, c.status)
      assert.equal(/[\u4e00-\u9fff]/.test(normalized.message), true, `应输出中文文案：${normalized.message}`)
      assert.equal(c.forbid.test(normalized.message), false, `不应泄露内部细节：${normalized.message}`)
    }
    const kept = normalizeServerError({ error: { code: 'conflict', message: '工单已被他人修改，请刷新' } }, 409)
    assert.equal(kept.message, '工单已被他人修改，请刷新')
    assert.equal(kept.code, 'conflict')
    assert.equal(formatHttpStatusMessage(404), '请求的功能或数据不存在')
    assert.equal(formatCancelMessage(true, false).includes('切仓代次'), false)
    assert.equal(staleEpochError(1, 2).error.message.includes('切仓代次'), false)
  })

  it('区分超时、断连、取消与服务端 5xx，并在重连通知中保持纯中文原因', async () => {
    const reasons: string[] = []
    const api = createWebApiClient({
      backoffScheduleMs: [50],
      setTimeoutImpl: (() => 1 as unknown as ReturnType<typeof setTimeout>),
      clearTimeoutImpl: () => {},
      onConnectionChange: (status, detail) => {
        if (status === 'reconnecting' && detail?.reason) reasons.push(detail.reason)
      },
      fetchImpl: async (url) => {
        if (url.includes('health')) {
          return new Response(JSON.stringify({ ok: true, data: { status: 'ok' } }), { status: 200 })
        }
        if (url.includes('settings.get')) {
          throw Object.assign(new Error('ETIMEDOUT socket'), { name: 'TimeoutError' })
        }
        if (url.includes('prefs.get')) {
          throw new TypeError('Failed to fetch')
        }
        return new Response('Bad Gateway', { status: 502 })
      },
    })

    const timeoutRes = await api.call('/api/v1/settings.get', undefined)
    assert.equal(timeoutRes.ok, false)
    assert.equal(timeoutRes.error.message, '连接等待超时，请稍后重试')
    assert.equal(timeoutRes.error.detail?.timedOut, true)

    const netRes = await api.call('/api/v1/prefs.get', { key: 'k' })
    assert.equal(netRes.ok, false)
    assert.equal(netRes.error.message, '暂时无法连接本地服务，正在自动重连')

    const httpRes = await api.call('/api/v1/logs.status', undefined)
    assert.equal(httpRes.ok, false)
    assert.equal(httpRes.error.message, '本地服务暂时不可用，正在尝试重连')

    const ac = new AbortController()
    ac.abort()
    const cancelRes = await api.call('/api/v1/logs.status', undefined, { signal: ac.signal })
    assert.equal(cancelRes.ok, false)
    assert.equal(cancelRes.error.message, '请求已取消，可按需重新操作')

    for (const r of reasons) {
      assert.equal(/[\u4e00-\u9fff]/.test(r), true, `重连原因应为中文：${r}`)
      assert.equal(/http-|network-error|runtime-unavailable|Failed to fetch|ETIMEDOUT/i.test(r), false)
    }

    api.dispose()
    const disposedRes = await api.call('/api/v1/logs.status', undefined)
    assert.equal(disposedRes.ok, false)
    assert.equal(disposedRes.error.message.includes('API'), false)
  })
})
