/**
 * tests/s03-shell-and-menu-a11y.test.mts
 *
 * Wave A S03 壳层页签栏、CardMoreMenu 键盘菜单与 Markdown 代码块语言徽章专项验收：
 *   1. ms-tabbar：aria-label、id、aria-controls、roving tabIndex、ArrowLeft/ArrowRight/Home/End 循环漫游与组词态保护；
 *   2. CardMoreMenu：ArrowDown/ArrowUp/Home/End 跳过禁用项循环移动焦点、Tab/Shift+Tab 平滑收起且不拦截默认转移、
 *      组词态忽略 Escape/Tab/方向键、全禁用项稳健处理及既有闭合态 DOM / 回焦契约；
 *   3. safe-markdown 围栏代码块：安全语言标识渲染 .ms-md-code-wrap / .ms-md-code-lang 与 data-lang，
 *      无语言或危险/非白名单语言名安全过滤且零裸色值、零 XSS 注入风险。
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

import type { WebApiClient } from '../src/web/api/client.js'
import { PREF_KEY_LOCALE } from '../src/web/inline/shared-prefs.js'
import { createClientStore } from '../src/web/state/store.js'
import type { SyncController } from '../src/web/state/sync-controller.js'
import type { SidecarHostBridge } from '../src/web/shell/sidecar-host.js'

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
        // 忽略非文件 URL 上下文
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

const { AppShell } = await import('../src/web/shell/AppShell.js')
const { CardMoreMenu } = await import('../src/web/shared/CardMoreMenu.js')
const { renderSafeMarkdown } = await import('../src/web/shared/safe-markdown.js')

// ---------------------------------------------------------------------------
// 轻量 DOM 夹具（支持 capture/bubble、focus/activeElement、tabIndex 与属性选择器）
// ---------------------------------------------------------------------------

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
}

class MiniKeyboardEvent extends MiniEvent {
  readonly key: string
  readonly code: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
  readonly isComposing: boolean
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
      isComposing?: boolean
      keyCode?: number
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
    this.isComposing = Boolean(init.isComposing)
    this.keyCode = init.keyCode ?? (this.key ? this.key.charCodeAt(0) : 0)
  }
}

class MiniNode {
  readonly nodeType: number
  ownerDocument: MiniDocument
  parentNode: MiniNode | null = null
  childNodes: MiniNode[] = []
  private readonly listeners = new Map<string, Array<{ fn: (ev: MiniEvent) => void; capture: boolean }>>()

  constructor(nodeType: number, ownerDocument: MiniDocument) {
    this.nodeType = nodeType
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
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join('') }
  set textContent(v: string) {
    this.childNodes = []
    if (v) this.appendChild(new MiniText(String(v), this.ownerDocument))
  }
  appendChild<T extends MiniNode>(child: T): T { return this.insertBefore(child, null) }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    if (!ref) this.childNodes.push(child)
    else {
      const idx = this.childNodes.indexOf(ref)
      if (idx < 0) this.childNodes.push(child)
      else this.childNodes.splice(idx, 0, child)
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
  contains(target: MiniNode | null): boolean {
    if (!target) return false
    if (target === this) return true
    return this.childNodes.some((c) => c.contains(target))
  }
  addEventListener(type: string, fn: (ev: MiniEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const list = this.listeners.get(type) ?? []
    list.push({ fn, capture })
    this.listeners.set(type, list)
  }
  removeEventListener(type: string, fn: (ev: MiniEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const list = this.listeners.get(type)
    if (!list) return
    this.listeners.set(type, list.filter((e) => !(e.fn === fn && e.capture === capture)))
  }
  dispatchEvent(ev: MiniEvent): boolean {
    ev.target = this
    const chain: MiniNode[] = []
    let cur: MiniNode | null = this
    while (cur) { chain.push(cur); cur = cur.parentNode }
    const doc = this.ownerDocument
    if (doc && chain[chain.length - 1] !== doc) chain.push(doc)
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const node = chain[i]
      ev.currentTarget = node
      for (const item of [...(node.listeners.get(ev.type) ?? [])]) {
        if (!item.capture) continue
        item.fn.call(node, ev)
        if (ev.immediateStopped) return !ev.defaultPrevented
      }
      if (ev.propagationStopped) return !ev.defaultPrevented
    }
    for (let i = 0; i < chain.length; i += 1) {
      const node = chain[i]
      ev.currentTarget = node
      for (const item of [...(node.listeners.get(ev.type) ?? [])]) {
        if (item.capture) continue
        item.fn.call(node, ev)
        if (ev.immediateStopped) return !ev.defaultPrevented
      }
      if (!ev.bubbles || ev.propagationStopped) break
    }
    return !ev.defaultPrevented
  }
}

class MiniText extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) { super(3, doc); this.data = String(data) }
  override get textContent(): string { return this.data }
  override set textContent(v: string) { this.data = String(v) }
}

class MiniElement extends MiniNode {
  readonly tagName: string
  readonly attributes = new Map<string, string>()
  readonly style = { setProperty() {}, removeProperty() {}, getPropertyValue() { return '' } }
  id = ''
  className = ''
  disabled = false
  type = ''
  title = ''

  constructor(tagName: string, doc: MiniDocument) {
    super(1, doc)
    this.tagName = tagName.toUpperCase()
  }
  get namespaceURI(): string { return 'http://www.w3.org/1999/xhtml' }
  get open(): boolean { return this.hasAttribute('open') }
  set open(val: boolean) {
    if (val) this.setAttribute('open', '')
    else this.removeAttribute('open')
  }
  get tabIndex(): number {
    const raw = this.getAttribute('tabindex')
    return raw !== null ? Number(raw) : 0
  }
  set tabIndex(val: number) { this.setAttribute('tabindex', String(val)) }
  setAttribute(name: string, value: string): void {
    const k = name.toLowerCase()
    const v = String(value)
    this.attributes.set(k, v)
    if (k === 'id') this.id = v
    else if (k === 'class') this.className = v
    else if (k === 'title') this.title = v
    else if (k === 'disabled') this.disabled = true
  }
  getAttribute(name: string): string | null {
    const k = name.toLowerCase()
    if (k === 'id' && this.id) return this.id
    if (k === 'class' && this.className) return this.className
    if (k === 'title' && this.title) return this.title
    return this.attributes.get(k) ?? null
  }
  removeAttribute(name: string): void {
    const k = name.toLowerCase()
    this.attributes.delete(k)
    if (k === 'id') this.id = ''
    else if (k === 'class') this.className = ''
    else if (k === 'title') this.title = ''
    else if (k === 'disabled') this.disabled = false
  }
  hasAttribute(name: string): boolean { return this.attributes.has(name.toLowerCase()) }
  focus(): void { this.ownerDocument.activeElement = this }
  click(): void {
    this.focus()
    this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }))
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = []
    const match = (el: MiniElement): boolean => {
      const mAttr = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/)
      if (mAttr) return el.getAttribute(mAttr[1]) === mAttr[2]
      if (selector.startsWith('.')) return el.className.split(/\s+/).includes(selector.slice(1))
      if (selector.startsWith('#')) return el.id === selector.slice(1)
      return el.tagName === selector.toUpperCase()
    }
    const walk = (n: MiniNode): void => {
      for (const c of n.childNodes) {
        if (c instanceof MiniElement) {
          if (match(c)) out.push(c)
          walk(c)
        }
      }
    }
    walk(this)
    return out
  }
  querySelector(selector: string): MiniElement | null { return this.querySelectorAll(selector)[0] ?? null }
}

class MiniSelectElement extends MiniElement {
  value = ''
  get options(): MiniOptionElement[] { return this.querySelectorAll('option') as MiniOptionElement[] }
}

class MiniOptionElement extends MiniElement {
  value = ''
  selected = false
  defaultSelected = false
}

class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement
  readonly head: MiniElement
  readonly body: MiniElement
  readonly defaultView: Record<string, unknown>
  activeElement: MiniElement | null = null

  constructor(win: Record<string, unknown>) {
    super(9, null as unknown as MiniDocument)
    this.ownerDocument = this
    this.defaultView = win
    this.documentElement = new MiniElement('html', this)
    this.head = new MiniElement('head', this)
    this.body = new MiniElement('body', this)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
    this.activeElement = this.body
  }
  createElement(tag: string): MiniElement {
    const t = tag.toLowerCase()
    if (t === 'select') return new MiniSelectElement(t, this)
    if (t === 'option') return new MiniOptionElement(t, this)
    return new MiniElement(t, this)
  }
  createElementNS(_ns: string, tag: string): MiniElement { return new MiniElement(tag, this) }
  createTextNode(text: string): MiniText { return new MiniText(text, this) }
  querySelector(selector: string): MiniElement | null { return this.documentElement.querySelector(selector) }
  querySelectorAll(selector: string): MiniElement[] { return this.documentElement.querySelectorAll(selector) }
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
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle() { return { backgroundColor: '#ffffff', color: '#111111' } },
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

function createFakeApi(): WebApiClient {
  return {
    getSwitchEpoch: () => 1,
    advanceSwitchEpoch: () => 2,
    getConnectionStatus: () => 'connected',
    subscribeConnection: () => () => {},
    subscribeRecovered: () => () => {},
    call: async () => ({ ok: false, error: { code: 'not_found', message: 'stub' } }),
    snapshotChanges: async () => ({ ok: false, error: { code: 'not_found', message: 'stub' } }),
    healthProbe: async () => ({ ok: false, error: { code: 'not_found', message: 'stub' } }),
    dispose: () => {},
  } as unknown as WebApiClient
}

function createFakeHost(): SidecarHostBridge {
  return {
    getConversationId: () => null,
    getCapabilities: () => ({ canMessage: true, canContext: true, canReplaceContext: true, canNewSession: true, canOpenFile: true, hasHostBridge: true }),
    initWorkspaces: async () => [],
    subscribeWorkspaceChanges: () => () => {},
    setTabTitle: () => {},
    openFile: () => true,
    openExternal: () => true,
    openConversation: () => true,
    sendMessage: async () => ({ ok: true, via: 'message' }),
    replaceOrAddContext: async () => ({ ok: true, via: 'add-context' }),
    startConversation: async () => ({ ok: true, via: 'new-session' }),
    getActiveContextCommentId: () => null,
    dispose: () => {},
  }
}

function createFakeSync(): SyncController {
  return {
    start: async () => {},
    stop: () => {},
    isVisible: () => true,
    isFocused: () => true,
    isFocusedOnActiveProject: () => true,
    recheckVisibility: () => true,
    setContainerElement: () => {},
    switchWorkspace: async () => {},
    syncToHostWorkspace: async () => {},
    refreshCurrent: async () => {},
    applyWriteRev: async () => {},
    pollOnce: async () => {},
    refreshNotifications: async () => ({ ok: true }),
    ackNotifications: async () => true,
    updatePref: async () => true,
    addManualWorkspace: async () => {},
  }
}

describe('S03：顶层页签栏 ms-tabbar WAI-ARIA 与键盘循环漫游', () => {
  it('补齐 aria-label/id/aria-controls/roving tabIndex，并支持 ArrowRight/ArrowLeft/Home/End 与组词态保护', async () => {
    await withMiniDom(async ({ document, rootEl }) => {
      const { createRoot } = await import('react-dom/client')
      const store = createClientStore({ initialTab: 'board' })
      const ws = 'D:\\repo\\demo'
      store.setWorkspaces([{ cwd: ws, name: 'demo', backendId: 'markdown', active: true }], ws)
      store.setActiveWorkspace(ws, 'follow', 1)

      const Stub = () => React.createElement('div', { 'data-testid': 'stub-panel' }, 'stub')
      const overrides = { board: Stub, mapV2: Stub, skills: Stub, checks: Stub, settings: Stub }
      const root = createRoot(rootEl as unknown as Element)

      await React.act(async () => {
        root.render(React.createElement(AppShell, {
          store,
          api: createFakeApi(),
          host: createFakeHost(),
          sync: createFakeSync(),
          featureOverrides: overrides as never,
        }))
      })

      const tablist = rootEl.querySelector('[role="tablist"]')!
      assert.equal(tablist.getAttribute('aria-label'), '主导航页签')

      const tabs = rootEl.querySelectorAll('[role="tab"]')
      assert.equal(tabs.length, 5)
      const ids = tabs.map((t) => t.getAttribute('data-tab-id'))
      assert.deepEqual(ids, ['board', 'map-v2', 'skills', 'checks', 'settings'])

      for (const tab of tabs) {
        const tid = tab.getAttribute('data-tab-id')
        assert.equal(tab.getAttribute('id'), `ms-tab-${tid}`)
        assert.equal(tab.getAttribute('aria-controls'), `ms-tabpanel-${tid}`)
      }
      assert.equal(tabs[0].getAttribute('tabindex'), '0')
      assert.deepEqual(tabs.slice(1).map((t) => t.getAttribute('tabindex')), ['-1', '-1', '-1', '-1'])

      const panel = rootEl.querySelector('[role="tabpanel"]')!
      assert.equal(panel.getAttribute('id'), 'ms-tabpanel-board')
      assert.equal(panel.getAttribute('aria-labelledby'), 'ms-tab-board')

      // ArrowRight 向前切换并移动焦点
      tabs[0].focus()
      await React.act(async () => {
        tabs[0].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowRight' }))
      })
      assert.equal(store.getState().view.activeTab, 'map-v2')
      assert.equal(document.activeElement, tabs[1])
      assert.equal(tabs[1].getAttribute('tabindex'), '0')
      assert.equal(tabs[0].getAttribute('tabindex'), '-1')
      assert.equal(rootEl.querySelector('[role="tabpanel"]')!.getAttribute('id'), 'ms-tabpanel-map-v2')

      // End 跳末项，再 ArrowRight 循环回首项
      await React.act(async () => {
        tabs[1].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'End' }))
      })
      assert.equal(store.getState().view.activeTab, 'settings')
      assert.equal(document.activeElement, tabs[4])

      await React.act(async () => {
        tabs[4].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowRight' }))
      })
      assert.equal(store.getState().view.activeTab, 'board')
      assert.equal(document.activeElement, tabs[0])

      // ArrowLeft 从首项循环回末项
      await React.act(async () => {
        tabs[0].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowLeft' }))
      })
      assert.equal(store.getState().view.activeTab, 'settings')
      assert.equal(document.activeElement, tabs[4])

      // Home 跳首项
      await React.act(async () => {
        tabs[4].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Home' }))
      })
      assert.equal(store.getState().view.activeTab, 'board')
      assert.equal(document.activeElement, tabs[0])

      // 输入法组词态与修饰键忽略方向键漫游
      await React.act(async () => {
        tabs[0].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowRight', isComposing: true }))
        tabs[0].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowRight', keyCode: 229 }))
        tabs[0].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true }))
      })
      assert.equal(store.getState().view.activeTab, 'board')

      // 切换英文语言后，tablist aria-label 同步切换
      await React.act(async () => {
        store.applyPrefsEntries({ [PREF_KEY_LOCALE]: 'en' })
      })
      assert.equal(tablist.getAttribute('aria-label'), 'Primary navigation')

      await React.act(async () => { root.unmount() })
    })
  })
})

describe('S03：CardMoreMenu WAI-ARIA 键盘导航与 Tab 收起', () => {
  it('方向键/Home/End 在未禁用菜单项间循环移动焦点，Tab/Shift+Tab 收起不拦截默认转移，组词态忽略', async () => {
    await withMiniDom(async ({ document, rootEl }) => {
      const { createRoot } = await import('react-dom/client')
      const root = createRoot(rootEl as unknown as Element)

      await React.act(async () => {
        root.render(
          React.createElement(CardMoreMenu, {
            testId: 'menu-trigger',
            ariaLabel: '更多操作',
            items: [
              { id: 'i1', label: '第一项', testId: 'mi-1', onClick: () => {} },
              { id: 'i2', label: '禁用项', testId: 'mi-2', disabled: true, onClick: () => {} },
              { id: 'i3', label: '第三项', testId: 'mi-3', onClick: () => {} },
              { id: 'i4', label: '第四项', testId: 'mi-4', onClick: () => {} },
            ],
          }),
        )
      })

      const summary = rootEl.querySelector('[data-testid="menu-trigger"]')!
      const details = summary.parentElement!
      const menu = rootEl.querySelector('[role="menu"]')!
      const mi1 = rootEl.querySelector('[data-testid="mi-1"]')!
      const mi3 = rootEl.querySelector('[data-testid="mi-3"]')!
      const mi4 = rootEl.querySelector('[data-testid="mi-4"]')!

      assert.equal(menu.getAttribute('aria-label'), '更多操作')
      assert.equal(rootEl.querySelectorAll('[role="menuitem"]').length, 4, '闭合态保留全部 menuitem DOM')

      await React.act(async () => {
        details.open = true
        details.dispatchEvent(new MiniEvent('toggle'))
        summary.focus()
      })

      // ArrowDown 首次聚焦第一项，再按跳过禁用项 mi2 直达 mi3 -> mi4 -> 循环回 mi1
      await React.act(async () => {
        summary.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowDown' }))
      })
      assert.equal(document.activeElement, mi1)

      await React.act(async () => {
        mi1.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowDown' }))
      })
      assert.equal(document.activeElement, mi3, '应跳过禁用菜单项')

      await React.act(async () => {
        mi3.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'End' }))
      })
      assert.equal(document.activeElement, mi4)

      await React.act(async () => {
        mi4.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowDown' }))
      })
      assert.equal(document.activeElement, mi1, '末项按 ArrowDown 应循环回首项')

      await React.act(async () => {
        mi1.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowUp' }))
      })
      assert.equal(document.activeElement, mi4, '首项按 ArrowUp 应循环回末项')

      await React.act(async () => {
        mi4.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Home' }))
      })
      assert.equal(document.activeElement, mi1)

      // 输入法组词态忽略方向键与 Tab / Escape
      await React.act(async () => {
        mi1.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowDown', isComposing: true }))
        mi1.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Tab', isComposing: true }))
        mi1.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Escape', keyCode: 229 }))
      })
      assert.equal(details.open, true)
      assert.equal(document.activeElement, mi1)

      // 按 Tab 平滑收起且不拦截浏览器默认焦点转移
      const tabEv = new MiniKeyboardEvent('keydown', { key: 'Tab' })
      await React.act(async () => {
        mi1.dispatchEvent(tabEv)
      })
      assert.equal(details.open, false)
      assert.equal(tabEv.defaultPrevented, false, 'Tab 收起菜单不得 preventDefault 阻断焦点流')

      // Shift+Tab 同样平滑收起且不阻断默认焦点转移
      await React.act(async () => {
        details.open = true
        details.dispatchEvent(new MiniEvent('toggle'))
        mi3.focus()
      })
      const shiftTabEv = new MiniKeyboardEvent('keydown', { key: 'Tab', shiftKey: true })
      await React.act(async () => {
        mi3.dispatchEvent(shiftTabEv)
      })
      assert.equal(details.open, false)
      assert.equal(shiftTabEv.defaultPrevented, false)

      await React.act(async () => { root.unmount() })
    })
  })
})

describe('S03：安全 Markdown 围栏代码块语言徽章头与危险语言名过滤', () => {
  it('安全语言标识渲染 .ms-md-code-wrap / .ms-md-code-lang 与 data-lang，无语言或危险名被安全过滤', () => {
    const md = [
      '```ts',
      'const a = 1',
      '```',
      '```c++',
      'int x = 1;',
      '```',
      '```',
      'plain block',
      '```',
      '```ts<script>alert(1)</script>',
      'bad1',
      '```',
      '```js"onclick=alert(1)',
      'bad2',
      '```',
      '```c#',
      'bad3',
      '```',
    ].join('\n')

    const html = renderToStaticMarkup(renderSafeMarkdown({ md }))
    assert.ok(html.includes('<div class="ms-md-code-wrap" data-lang="ts">'))
    assert.ok(html.includes('<span class="ms-md-code-lang">ts</span>'))
    assert.ok(html.includes('data-code-lang="ts"'))
    assert.ok(html.includes('<div class="ms-md-code-wrap" data-lang="c++">'))
    assert.ok(html.includes('<span class="ms-md-code-lang">c++</span>'))
    assert.equal((html.match(/class="ms-md-code-wrap"/g) ?? []).length, 2, '仅安全语言标识应渲染徽章容器')
    assert.equal(html.includes('<script>'), false)
    assert.equal(html.includes('onclick='), false)
    assert.equal(html.includes('data-lang="c#"'), false)
    assert.ok(html.includes('plain block'))
    assert.ok(html.includes('bad1'))
    assert.ok(html.includes('bad2'))
    assert.ok(html.includes('bad3'))
    assert.equal(/#[0-9a-f]{3,6}\b/i.test(html), false, '代码块徽章结构严禁裸色值')
  })
})
