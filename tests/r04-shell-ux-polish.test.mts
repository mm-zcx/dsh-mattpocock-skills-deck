/**
 * tests/r04-shell-ux-polish.test.mts
 *
 * R04 面板主壳交互动线与响应式优化专项验收测试：
 *   1. 工作区最短唯一后缀纯函数：普通不重名保留末级目录、git worktree/重名逐级补足父目录、
 *      混合分隔符/Windows 大小写/根路径/自定义名碰撞全部正确消歧；
 *   2. AppShell 顶栏偏好浮层：`aria-expanded` / `aria-controls`、`Escape` 关闭并恢复触发按钮焦点、
 *      点击外部自动关闭且不抢夺新目标焦点、浮层内关闭钮恢复焦点；
 *   3. 通知中心浮层与偏好浮层互斥、按需拉取/全部已读/单条已读、`Escape` 关闭恢复触发按钮焦点、
 *      清晰区分「当前是否降级/离线」与历史事件（正常态下含旧降级历史事件仍明确提示当前未降级）；
 *   4. Toast 防遮挡与手动关闭；
 *   5. 样式契约核验：`tokens.css` / `base.css` / `narrow-pane.css` 零 !important、除 tokens 外零裸色值、
 *      `narrow-pane.css` 零 `@media` 且锁定固定高度 Token 防断点切换跳变。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import { registerHooks } from 'node:module'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

import type { WebApiClient } from '../src/web/api/client.js'
import { createClientStore } from '../src/web/state/store.js'
import type { SyncController } from '../src/web/state/sync-controller.js'
import type { SidecarHostBridge } from '../src/web/shell/sidecar-host.js'
import {
  buildWorkspaceDisplayMap,
  formatWorkspaceDisplayNames,
  projectNameFromCwd,
} from '../src/web/shell/workspace-display.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// 注册测试内 .tsx 即时转译钩子，让 Node 24 直接渲染真实 AppShell.tsx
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

// ---------------------------------------------------------------------------
// 轻量 DOM 夹具（支持 capture 阶段事件、focus 追踪、contains 与属性查询）
// ---------------------------------------------------------------------------

class MiniStyle {
  private readonly props = new Map<string, string>()
  constructor() {
    return new Proxy(this, {
      get(target, prop) {
        if (typeof prop === 'symbol' || prop in target) {
          const val = Reflect.get(target, prop)
          return typeof val === 'function' ? val.bind(target) : val
        }
        return target.props.get(String(prop)) ?? ''
      },
      set(target, prop, value) {
        if (typeof prop === 'symbol' || prop in target) {
          return Reflect.set(target, prop, value)
        }
        target.props.set(String(prop), value == null ? '' : String(value))
        return true
      },
    })
  }
  get cssText(): string { return '' }
  set cssText(_v: string) {}
  setProperty(k: string, v: string | null): void {
    if (!v) this.props.delete(k)
    else this.props.set(k, v)
  }
  getPropertyValue(k: string): string { return this.props.get(k) ?? '' }
  removeProperty(k: string): string {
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
  readonly repeat = false
  readonly isComposing = false

  constructor(type: string, init: { key?: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean; bubbles?: boolean; cancelable?: boolean } = {}) {
    super(type, { bubbles: init.bubbles ?? true, cancelable: init.cancelable ?? true })
    this.key = init.key ?? ''
    this.code = init.code ?? ''
    this.ctrlKey = Boolean(init.ctrlKey)
    this.metaKey = Boolean(init.metaKey)
    this.altKey = Boolean(init.altKey)
    this.shiftKey = Boolean(init.shiftKey)
  }
}

class MiniNode {
  readonly nodeType: number
  readonly ownerDocument: MiniDocument
  parentNode: MiniNode | null = null
  childNodes: MiniNode[] = []
  private readonly listeners = new Map<string, Array<{ fn: (ev: MiniEvent) => void; capture: boolean }>>()

  constructor(nodeType: number, ownerDocument: MiniDocument) {
    this.nodeType = nodeType
    this.ownerDocument = ownerDocument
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
    if (child.nodeType === 11) {
      for (const item of [...child.childNodes]) this.insertBefore(item, ref)
      return child
    }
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
    const pathNodes: MiniNode[] = []
    let cur: MiniNode | null = this
    while (cur) { pathNodes.push(cur); cur = cur.parentNode }
    const doc = this.ownerDocument
    if (doc && pathNodes[pathNodes.length - 1] !== doc) pathNodes.push(doc)
    // 捕获阶段（自顶向下）
    for (let i = pathNodes.length - 1; i >= 0; i -= 1) {
      const node = pathNodes[i]
      ev.currentTarget = node
      for (const item of [...(node.listeners.get(ev.type) ?? [])]) {
        if (!item.capture) continue
        item.fn.call(node, ev)
        if (ev.immediateStopped) return !ev.defaultPrevented
      }
      if (ev.propagationStopped) return !ev.defaultPrevented
    }
    // 冒泡阶段（自底向上）
    for (let i = 0; i < pathNodes.length; i += 1) {
      const node = pathNodes[i]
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
  get nodeValue(): string { return this.data }
  set nodeValue(v: string) { this.data = String(v) }
}

class MiniComment extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) { super(8, doc); this.data = String(data) }
  override get textContent(): string { return '' }
}

class MiniFragment extends MiniNode {
  constructor(doc: MiniDocument) { super(11, doc) }
}

class MiniElement extends MiniNode {
  readonly tagName: string
  readonly attributes = new Map<string, string>()
  readonly style = new MiniStyle()
  id = ''
  className = ''
  disabled = false
  hidden = false
  type = ''
  title = ''

  constructor(tagName: string, doc: MiniDocument) {
    super(1, doc)
    this.tagName = tagName.toUpperCase()
  }
  get namespaceURI(): string { return 'http://www.w3.org/1999/xhtml' }
  get children(): MiniElement[] { return this.childNodes.filter((c): c is MiniElement => c instanceof MiniElement) }
  setAttribute(name: string, value: string): void {
    const v = String(value)
    this.attributes.set(name, v)
    if (name === 'id') this.id = v
    else if (name === 'class') this.className = v
    else if (name === 'title') this.title = v
    else if (name === 'hidden') this.hidden = true
  }
  getAttribute(name: string): string | null {
    if (name === 'id' && this.id) return this.id
    if (name === 'class' && this.className) return this.className
    if (name === 'title' && this.title) return this.title
    return this.attributes.get(name) ?? null
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name)
    if (name === 'id') this.id = ''
    else if (name === 'class') this.className = ''
    else if (name === 'title') this.title = ''
    else if (name === 'hidden') this.hidden = false
  }
  hasAttribute(name: string): boolean { return this.attributes.has(name) }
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

class MiniInputElement extends MiniElement {
  value = ''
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
  readonly body: MiniElement
  readonly head: MiniElement
  readonly defaultView: MiniWindow
  activeElement: MiniElement | null = null
  hidden = false

  constructor(win: MiniWindow) {
    super(9, null as unknown as MiniDocument)
    Object.defineProperty(this, 'ownerDocument', { value: this })
    this.defaultView = win
    this.documentElement = new MiniElement('html', this)
    this.head = new MiniElement('head', this)
    this.body = new MiniElement('body', this)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
  }
  hasFocus(): boolean { return true }
  createElement(tag: string): MiniElement {
    const t = tag.toLowerCase()
    if (t === 'input' || t === 'textarea') return new MiniInputElement(t, this)
    if (t === 'select') return new MiniSelectElement(t, this)
    if (t === 'option') return new MiniOptionElement(t, this)
    return new MiniElement(t, this)
  }
  createElementNS(_ns: string, tag: string): MiniElement { return this.createElement(tag) }
  createTextNode(text: string): MiniText { return new MiniText(text, this) }
  createComment(text: string): MiniComment { return new MiniComment(text, this) }
  createDocumentFragment(): MiniFragment { return new MiniFragment(this) }
  querySelector(selector: string): MiniElement | null { return this.documentElement.querySelector(selector) }
  querySelectorAll(selector: string): MiniElement[] { return this.documentElement.querySelectorAll(selector) }
}

class MiniHTMLIFrameElement extends MiniElement {}

class MiniWindow {
  readonly document: MiniDocument
  innerWidth = 420
  innerHeight = 760
  HTMLIFrameElement = MiniHTMLIFrameElement
  constructor() { this.document = new MiniDocument(this) }
  addEventListener(): void {}
  removeEventListener(): void {}
  getComputedStyle() { return { backgroundColor: '#ffffff', color: '#111111' } }
}

function installMiniDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const prev = new Map<string, PropertyDescriptor | undefined>()
  const setGlobal = (k: string, v: unknown): void => {
    prev.set(k, Object.getOwnPropertyDescriptor(g, k))
    Object.defineProperty(g, k, { configurable: true, writable: true, value: v })
  }
  setGlobal('window', win)
  setGlobal('document', win.document)
  setGlobal('HTMLElement', MiniElement)
  setGlobal('Element', MiniElement)
  setGlobal('Node', MiniNode)
  setGlobal('Text', MiniText)
  setGlobal('Comment', MiniComment)
  setGlobal('DocumentFragment', MiniFragment)
  setGlobal('HTMLIFrameElement', MiniHTMLIFrameElement)
  setGlobal('HTMLInputElement', MiniInputElement)
  setGlobal('HTMLTextAreaElement', MiniInputElement)
  setGlobal('HTMLSelectElement', MiniSelectElement)
  setGlobal('HTMLOptionElement', MiniOptionElement)
  setGlobal('Event', MiniEvent)
  setGlobal('getComputedStyle', win.getComputedStyle)
  setGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  return () => {
    for (const [k, d] of prev.entries()) {
      if (d) Object.defineProperty(g, k, d)
      else delete g[k]
    }
  }
}

async function flushTicks(n = 6): Promise<void> {
  for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0))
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

describe('R04：面板主壳 AppShell、偏好弹窗、工作区消歧、通知中心与响应式契约', () => {
  it('1. workspace-display 最短唯一后缀算法正确区分重名工作区与 git worktree，不重名保持简洁', () => {
    const entries = formatWorkspaceDisplayNames([
      { cwd: 'D:\\code\\repo\\feat-a', name: 'feat-a' },
      { cwd: 'D:\\code\\worktrees\\feat-a', name: 'feat-a' },
      { cwd: 'D:\\code\\standalone', name: 'standalone' },
    ])
    assert.deepEqual(
      entries.map((e) => ({ label: e.label, disambiguated: e.disambiguated })),
      [
        { label: 'repo/feat-a', disambiguated: true },
        { label: 'worktrees/feat-a', disambiguated: true },
        { label: 'standalone', disambiguated: false },
      ],
    )

    // 深层重名应继续补足到能区分的最短后缀
    const deep = formatWorkspaceDisplayNames([
      { cwd: '/srv/org-a/services/api' },
      { cwd: '/srv/org-b/services/api' },
    ])
    assert.deepEqual(deep.map((e) => e.label), ['org-a/services/api', 'org-b/services/api'])

    // 混合斜杠与根路径、自定义名冲突都能安全处理
    const mixed = buildWorkspaceDisplayMap([
      { cwd: 'C:/projects/alpha/app', name: 'app' },
      { cwd: 'C:\\projects\\beta\\app', name: 'app' },
      { cwd: 'D:\\' },
      { cwd: 'E:\\' },
    ])
    assert.equal(mixed.get('C:/projects/alpha/app')?.label, 'alpha/app')
    assert.equal(mixed.get('C:\\projects\\beta\\app')?.label, 'beta/app')
    assert.equal(mixed.get('D:\\')?.label, 'D:/')
    assert.equal(mixed.get('E:\\')?.label, 'E:/')
    assert.equal(projectNameFromCwd('D:\\Code\\WeiShu_main\\'), 'WeiShu_main')
    assert.equal(projectNameFromCwd('/'), '/')
  })

  it('2-4. AppShell：偏好弹窗无障碍/Escape 回焦/外部点击关窗、工作区消歧渲染、通知中心区分当前降级与历史事件、Toast 手动关闭', async (t) => {
    const win = new MiniWindow()
    const restoreDom = installMiniDom(win)

    const React = (await import('react')).default as typeof import('react')
    const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
    const { AppShell } = await import('../src/web/shell/AppShell.js')

    const store = createClientStore({ initialTab: 'board' })
    const wsA = 'D:\\code\\repo\\feat-a'
    const wsB = 'D:\\code\\worktrees\\feat-a'
    const wsC = 'D:\\code\\other'
    store.setWorkspaces([
      { cwd: wsA, name: 'feat-a', backendId: 'markdown', active: true },
      { cwd: wsB, name: 'feat-a', backendId: 'markdown', active: false },
      { cwd: wsC, name: 'other', backendId: 'markdown', active: false },
    ], wsA)
    store.setActiveWorkspace(wsA, 'follow', 1)
    store.applyNotifications(wsA, {
      items: [
        { id: 'h-1', title: '此前同步曾短暂降级', at: Date.now() - 3600_000, read: false },
      ],
      unreadCount: 1,
    })

    const calls: string[] = []
    const sync: SyncController = {
      start: async () => {},
      stop: () => {},
      isVisible: () => true,
      isFocused: () => true,
      isFocusedOnActiveProject: () => true,
      recheckVisibility: () => true,
      setContainerElement: () => {},
      switchWorkspace: async () => {},
      syncToHostWorkspace: async () => {},
      refreshCurrent: async () => { calls.push('refreshCurrent') },
      applyWriteRev: async () => {},
      pollOnce: async () => {},
      refreshNotifications: async () => { calls.push('refreshNotifications'); return { ok: true } },
      ackNotifications: async (req) => {
        calls.push(req.all ? 'ackAll' : `ack:${(req.ids ?? []).join(',')}`)
        store.applyNotifications(wsA, {
          items: [{ id: 'h-1', title: '此前同步曾短暂降级', at: Date.now() - 3600_000, read: true }],
          unreadCount: 0,
        })
        return true
      },
      updatePref: async () => true,
      addManualWorkspace: async () => {},
    }

    const StubTab = ({ flashToast }: { readonly flashToast: (msg: string) => void }) =>
      React.createElement('button', {
        type: 'button',
        'data-testid': 'trigger-toast-btn',
        onClick: () => flashToast('已复制提示词'),
      }, '触发提示')

    const rootEl = win.document.createElement('div')
    rootEl.id = 'root'
    win.document.body.appendChild(rootEl)
    const root = ReactDOMClient.createRoot(rootEl as unknown as Element)
    t.after(async () => {
      await React.act(async () => { root.unmount() })
      restoreDom()
    })

    await React.act(async () => {
      root.render(React.createElement(AppShell, {
        store,
        api: createFakeApi(),
        host: createFakeHost(),
        sync,
        featureOverrides: { board: StubTab as unknown as React.ComponentType<never> },
      }))
      await flushTicks()
    })

    // 校验工作区下拉实际渲染最短唯一后缀且保留完整路径 title
    const options = rootEl.querySelectorAll('option')
    assert.deepEqual(options.map((o) => o.textContent), ['repo/feat-a', 'worktrees/feat-a', 'other'])
    assert.equal(options[0].getAttribute('title'), wsA)
    assert.equal(options[1].getAttribute('title'), wsB)

    // 校验偏好浮层 aria-controls / aria-expanded 与 Escape 关闭后恢复焦点
    const prefsBtn = rootEl.querySelector('[data-testid="prefs-popover-btn"]')!
    const prefsPopover = rootEl.querySelector('[data-testid="prefs-popover"]')!
    assert.equal(prefsBtn.getAttribute('aria-controls'), prefsPopover.id)
    assert.equal(prefsBtn.getAttribute('aria-expanded'), 'false')

    await React.act(async () => { prefsBtn.click(); await flushTicks() })
    assert.equal(prefsBtn.getAttribute('aria-expanded'), 'true')
    assert.equal(prefsPopover.getAttribute('aria-hidden'), 'false')

    // 模拟焦点进入浮层内按钮后按 Escape -> 关窗且焦点精确回到 prefsBtn
    const sendModeBtn = rootEl.querySelector('[data-testid="send-mode-btn"]')!
    sendModeBtn.focus()
    await React.act(async () => {
      sendModeBtn.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Escape', code: 'Escape' }))
      await flushTicks()
    })
    assert.equal(prefsBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(win.document.activeElement, prefsBtn, 'Escape 关闭偏好浮层后焦点应回到触发按钮')

    // 再次打开后点击外部区域 -> 自动关闭且不把焦点强抢回触发按钮
    await React.act(async () => { prefsBtn.click(); await flushTicks() })
    const outsideBtn = rootEl.querySelector('[data-testid="trigger-toast-btn"]')!
    outsideBtn.focus()
    await React.act(async () => {
      outsideBtn.dispatchEvent(new MiniEvent('pointerdown', { bubbles: true }))
      await flushTicks()
    })
    assert.equal(prefsBtn.getAttribute('aria-expanded'), 'false', '点击外部应自动关闭偏好浮层')
    assert.equal(win.document.activeElement, outsideBtn, '点击外部关闭不应强抢新焦点')

    // 打开通知中心自动关闭偏好浮层（互斥），并触发按需拉取通知
    await React.act(async () => { prefsBtn.click(); await flushTicks() })
    const notifBtn = rootEl.querySelector('[data-testid="notif-popover-btn"]')!
    const notifPopover = rootEl.querySelector('[data-testid="notif-popover"]')!
    assert.equal(notifBtn.getAttribute('aria-controls'), notifPopover.id)

    await React.act(async () => { notifBtn.click(); await flushTicks() })
    assert.equal(prefsBtn.getAttribute('aria-expanded'), 'false', '打开通知中心应互斥收起偏好浮层')
    assert.equal(notifBtn.getAttribute('aria-expanded'), 'true')
    assert.ok(calls.includes('refreshNotifications'), '打开通知中心应按需拉取通知列表')

    // 关键语义：当前正常但存在一条旧的降级历史记录 -> 当前状态卡必须明确显示未降级
    const statusCard = rootEl.querySelector('[data-testid="notif-current-status"]')!
    assert.equal(statusCard.getAttribute('data-degraded'), 'false')
    assert.ok(statusCard.textContent.includes('未处于降级状态'), '正常态下必须清晰提示当前未降级')

    // 切换到降级态 -> 立即体现当前处于降级模式与具体原因，并展示立即重试入口
    await React.act(async () => {
      store.setWorkspaceSyncState(wsA, 'degraded', '快照刷新超时')
      await flushTicks()
    })
    assert.equal(statusCard.getAttribute('data-degraded'), 'true')
    assert.ok(statusCard.textContent.includes('处于降级模式'))
    assert.ok(statusCard.textContent.includes('快照刷新超时'))
    assert.ok(rootEl.querySelector('[data-testid="notif-retry-sync-btn"]'))

    // 全部已读与 Escape 归还通知按钮焦点
    await React.act(async () => {
      rootEl.querySelector('[data-testid="notif-ack-all-btn"]')?.click()
      await flushTicks()
    })
    assert.ok(calls.includes('ackAll'))

    await React.act(async () => {
      notifPopover.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Escape', code: 'Escape' }))
      await flushTicks()
    })
    assert.equal(notifBtn.getAttribute('aria-expanded'), 'false')
    assert.equal(win.document.activeElement, notifBtn, 'Escape 关闭通知中心后焦点应回到通知触发按钮')

    // 验证 Toast 显示、aria-live 与手动关闭按钮
    await React.act(async () => { outsideBtn.click(); await flushTicks() })
    const toast = rootEl.querySelector('[data-testid="shell-toast"]')
    assert.ok(toast)
    assert.equal(toast.getAttribute('aria-live'), 'polite')
    await React.act(async () => {
      rootEl.querySelector('[data-testid="shell-toast-close"]')?.click()
      await flushTicks()
    })
    assert.equal(rootEl.querySelector('[data-testid="shell-toast"]'), null)
  })

  it('5. 样式契约核查：零裸色值、零 !important、零 @media、Toast 穿透点击且固定各栏高度 Token', async () => {
    const stylesDir = path.join(REPO_ROOT, 'src', 'web', 'styles')
    const tokensCss = await fsp.readFile(path.join(stylesDir, 'tokens.css'), 'utf8')
    const baseCss = await fsp.readFile(path.join(stylesDir, 'base.css'), 'utf8')
    const narrowCss = await fsp.readFile(path.join(stylesDir, 'narrow-pane.css'), 'utf8')

    assert.ok(tokensCss.includes('--ms-topbar-h:'))
    assert.ok(tokensCss.includes('--ms-tabbar-h:'))
    assert.ok(tokensCss.includes('--ms-panebar-h:'))
    assert.equal(/!important/i.test(tokensCss), false)
    assert.equal(/!important/i.test(baseCss), false)
    assert.equal(/!important/i.test(narrowCss), false)
    assert.equal(/#[0-9a-fA-F]{3,8}|rgba?\(/.test(baseCss), false, 'base.css 严禁裸色值')
    assert.equal(/#[0-9a-fA-F]{3,8}|rgba?\(/.test(narrowCss), false, 'narrow-pane.css 严禁裸色值')
    assert.equal(narrowCss.includes('@media'), false, 'narrow-pane.css 严禁 @media')
    assert.ok(narrowCss.includes('@container ms-shell (max-width: 460px)'))
    assert.ok(narrowCss.includes('@container ms-shell (max-width: 359px)'))
    assert.ok(baseCss.includes('pointer-events: none;'), 'Toast 默认必须穿透点击避免遮挡页签与输入框')
  })
})
