/**
 * tests/s06-map-v2-flow-upgrade.test.mts
 *
 * Wave B S06 探索地图 V2 操作动线升级验收单测（纯可剥离 TS）：
 *   1. 分段语义阶段进度条：比例计算、role="group" 与 map.stageProgressAria、三段语义类名与零裸色值、保留 progressbar 兼容；
 *   2. 地图卡片方向键导航：ArrowDown / ArrowUp 在可见卡片间循环移焦，跳过输入框、组词态、修饰键、展开浮层与抽屉打开态；
 *   3. 抽屉单点错误播报（R19 N6）：标签失败 / 评论失败 / 普通变更失败均只渲染 1 个 role="alert"，无重复 errorMsg 播报；
 *   4. 移除标签无障碍标签（R19 N1）：使用 detail.labelRemoveAria（中英文均校验）。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import { registerHooks } from 'node:module'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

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
        // 忽略非 file: 上下文。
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

class MiniStyle {
  private readonly props = new Map<string, string>()
  setProperty(name: string, value: string | null): void {
    const k = String(name).trim().toLowerCase()
    const v = value == null ? '' : String(value).trim()
    if (!v) this.props.delete(k)
    else this.props.set(k, v)
  }
  getPropertyValue(name: string): string {
    return this.props.get(String(name).trim().toLowerCase()) ?? ''
  }
  removeProperty(name: string): string {
    const k = String(name).trim().toLowerCase()
    const prev = this.props.get(k) ?? ''
    this.props.delete(k)
    return prev
  }
  get width(): string { return this.getPropertyValue('width') }
  set width(v: string) { this.setProperty('width', v) }
  get cssText(): string {
    return Array.from(this.props.entries()).map(([k, v]) => `${k}: ${v};`).join(' ')
  }
  set cssText(val: string) {
    this.props.clear()
    for (const part of String(val || '').split(';')) {
      const idx = part.indexOf(':')
      if (idx > 0) this.setProperty(part.slice(0, idx), part.slice(idx + 1))
    }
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
  readonly keyCode: number
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
  readonly isComposing: boolean

  constructor(type: string, init: Record<string, unknown> = {}) {
    super(type, { bubbles: init.bubbles !== false, cancelable: init.cancelable !== false })
    this.key = String(init.key ?? '')
    this.keyCode = typeof init.keyCode === 'number' ? init.keyCode : 0
    this.ctrlKey = Boolean(init.ctrlKey)
    this.metaKey = Boolean(init.metaKey)
    this.altKey = Boolean(init.altKey)
    this.shiftKey = Boolean(init.shiftKey)
    this.isComposing = Boolean(init.isComposing)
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
    const i = this.parentNode.childNodes.indexOf(this)
    return i >= 0 && i + 1 < this.parentNode.childNodes.length ? this.parentNode.childNodes[i + 1] : null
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
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.nodeType === 11) {
      for (const item of [...child.childNodes]) this.insertBefore(item, ref)
      return child
    }
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    if (ref) {
      const i = this.childNodes.indexOf(ref)
      if (i >= 0) this.childNodes.splice(i, 0, child)
      else this.childNodes.push(child)
    } else {
      this.childNodes.push(child)
    }
    return child
  }
  removeChild<T extends MiniNode>(child: T): T {
    const i = this.childNodes.indexOf(child)
    if (i >= 0) {
      this.childNodes.splice(i, 1)
      child.parentNode = null
    }
    return child
  }
  get textContent(): string {
    if (this.nodeType === 3 || this.nodeType === 8) return (this as unknown as { data: string }).data
    return this.childNodes.map((c) => c.textContent).join('')
  }
  set textContent(val: string) {
    for (const c of [...this.childNodes]) this.removeChild(c)
    if (val && this.ownerDocument) this.appendChild(this.ownerDocument.createTextNode(String(val)))
  }
  addEventListener(type: string, fn: (e: MiniEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const list = this.listeners.get(type) ?? []
    list.push({ fn, capture })
    this.listeners.set(type, list)
  }
  removeEventListener(type: string, fn: (e: MiniEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const list = this.listeners.get(type)
    if (!list) return
    this.listeners.set(type, list.filter((x) => !(x.fn === fn && x.capture === capture)))
  }
  dispatchEvent(event: MiniEvent): boolean {
    event.target = this
    const chain: MiniNode[] = []
    let cur: MiniNode | null = this
    while (cur) { chain.push(cur); cur = cur.parentNode }
    for (let i = chain.length - 1; i >= 0; i--) {
      if (event.propagationStopped) break
      const node = chain[i]
      event.currentTarget = node
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (entry.capture) { entry.fn.call(node, event); if (event.immediateStopped) break }
      }
    }
    for (let i = 0; i < chain.length; i++) {
      if (event.propagationStopped) break
      if (i > 0 && !event.bubbles) break
      const node = chain[i]
      event.currentTarget = node
      for (const entry of [...(node.listeners.get(event.type) ?? [])]) {
        if (!entry.capture) { entry.fn.call(node, event); if (event.immediateStopped) break }
      }
    }
    return !event.defaultPrevented
  }
}

class MiniText extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) { super(3, '#text', doc); this.data = String(data) }
  get nodeValue(): string { return this.data }
  set nodeValue(v: string) { this.data = String(v) }
}

class MiniComment extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) { super(8, '#comment', doc); this.data = String(data) }
}

function matchesSimple(el: MiniElement, part: string): boolean {
  let rest = part
  const tag = rest.match(/^[a-zA-Z0-9_-]+/)
  if (tag) {
    if (el.tagName.toLowerCase() !== tag[0].toLowerCase()) return false
    rest = rest.slice(tag[0].length)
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
  if (parts.length === 0 || !matchesSimple(el, parts[parts.length - 1])) return false
  let cur: MiniElement | null = el.parentElement
  for (let i = parts.length - 2; i >= 0; i--) {
    while (cur && !matchesSimple(cur, parts[i])) cur = cur.parentElement
    if (!cur) return false
    cur = cur.parentElement
  }
  return true
}

class MiniElement extends MiniNode {
  readonly tagName: string
  readonly attributes = new Map<string, string>()
  readonly style = new MiniStyle()
  focusCalls = 0

  constructor(tagName: string, doc: MiniDocument) {
    super(1, tagName.toUpperCase(), doc)
    this.tagName = tagName.toUpperCase()
  }
  get id(): string { return this.attributes.get('id') ?? '' }
  set id(v: string) { this.setAttribute('id', v) }
  get className(): string { return this.attributes.get('class') ?? '' }
  set className(v: string) { this.setAttribute('class', v) }
  get disabled(): boolean { return this.hasAttribute('disabled') }
  set disabled(v: boolean) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled') }
  get tabIndex(): number { return Number(this.attributes.get('tabindex') ?? -1) }
  set tabIndex(v: number) { this.setAttribute('tabindex', String(v)) }
  get classList() {
    const read = () => this.className.split(/\s+/).filter(Boolean)
    return {
      contains: (c: string) => read().includes(c),
      add: (...cs: string[]) => {
        const s = new Set(read())
        for (const c of cs) if (c) s.add(c)
        this.className = Array.from(s).join(' ')
      },
      remove: (...cs: string[]) => {
        const rm = new Set(cs)
        this.className = read().filter((c) => !rm.has(c)).join(' ')
      },
    }
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(String(name).toLowerCase(), String(value))
  }
  getAttribute(name: string): string | null { return this.attributes.get(String(name).toLowerCase()) ?? null }
  hasAttribute(name: string): boolean { return this.attributes.has(String(name).toLowerCase()) }
  removeAttribute(name: string): void { this.attributes.delete(String(name).toLowerCase()) }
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
    const visit = (n: MiniNode): void => {
      for (const c of n.childNodes) {
        if (c instanceof MiniElement) {
          if (matchesSelector(c, selector)) out.push(c)
          visit(c)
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
  focus(): void {
    this.focusCalls += 1
    if (this.ownerDocument) this.ownerDocument.activeElement = this
  }
  scrollIntoView(): void {}
}

class MiniInputElement extends MiniElement {
  private _value = ''
  readOnly = false
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
  get type(): string { return this.getAttribute('type') || 'text' }
  set type(v: string) { this.setAttribute('type', v) }
}

class MiniTextAreaElement extends MiniElement {
  private _value = ''
  readOnly = false
  get value(): string { return this._value }
  set value(v: string) { this._value = v == null ? '' : String(v) }
}

class MiniDocumentFragment extends MiniNode {
  constructor(doc: MiniDocument) { super(11, '#document-fragment', doc) }
}

class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement
  readonly head: MiniElement
  readonly body: MiniElement
  readonly defaultView: MiniWindow
  activeElement: MiniElement | null = null
  oninput: unknown = null
  onchange: unknown = null
  constructor(win: MiniWindow) {
    super(9, '#document', null)
    this.ownerDocument = this
    this.defaultView = win
    this.documentElement = new MiniElement('html', this)
    this.head = new MiniElement('head', this)
    this.body = new MiniElement('body', this)
    this.activeElement = this.body
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
  }
  createElement(tag: string): MiniElement {
    const lower = tag.toLowerCase()
    if (lower === 'input') return new MiniInputElement(lower, this)
    if (lower === 'textarea') return new MiniTextAreaElement(lower, this)
    return new MiniElement(lower, this)
  }
  createElementNS(_ns: string, tag: string): MiniElement { return this.createElement(tag) }
  createTextNode(d: string): MiniText { return new MiniText(d, this) }
  createComment(d: string): MiniComment { return new MiniComment(d, this) }
  createDocumentFragment(): MiniDocumentFragment { return new MiniDocumentFragment(this) }
  getElementById(id: string): MiniElement | null { return this.documentElement.querySelector(`#${id}`) }
  querySelector(s: string): MiniElement | null { return this.documentElement.querySelector(s) }
  querySelectorAll(s: string): MiniElement[] { return this.documentElement.querySelectorAll(s) }
}

class MiniHTMLIFrameElement extends MiniElement {}

class MiniWindow {
  readonly document: MiniDocument
  HTMLIFrameElement = MiniHTMLIFrameElement
  private readonly listeners = new Map<string, Array<(e: MiniEvent) => void>>()
  constructor() { this.document = new MiniDocument(this) }
  addEventListener(type: string, fn: (e: MiniEvent) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }
  removeEventListener(type: string, fn: (e: MiniEvent) => void): void {
    const list = this.listeners.get(type)
    if (!list) return
    this.listeners.set(type, list.filter((x) => x !== fn))
  }
  dispatchEvent(event: MiniEvent): boolean {
    event.target = event.target ?? this.document.body
    for (const fn of [...(this.listeners.get(event.type) ?? [])]) {
      fn(event)
      if (event.immediateStopped) break
    }
    return !event.defaultPrevented
  }
}

function installDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const keys = [
    'window', 'document', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'HTMLIFrameElement',
    'HTMLInputElement', 'HTMLTextAreaElement', 'Event', 'KeyboardEvent', 'IS_REACT_ACT_ENVIRONMENT',
  ]
  const prev = new Map<string, PropertyDescriptor | undefined>()
  for (const k of keys) prev.set(k, Object.getOwnPropertyDescriptor(g, k))
  const set = (k: string, v: unknown) => Object.defineProperty(g, k, { configurable: true, writable: true, value: v })
  set('window', win)
  set('document', win.document)
  set('Node', MiniNode)
  set('Element', MiniElement)
  set('HTMLElement', MiniElement)
  set('SVGElement', MiniElement)
  set('HTMLIFrameElement', MiniHTMLIFrameElement)
  set('HTMLInputElement', MiniInputElement)
  set('HTMLTextAreaElement', MiniTextAreaElement)
  set('Event', MiniEvent)
  set('KeyboardEvent', MiniKeyboardEvent)
  set('IS_REACT_ACT_ENVIRONMENT', true)
  return () => {
    for (const [k, desc] of prev.entries()) {
      if (desc) Object.defineProperty(g, k, desc)
      else delete g[k]
    }
  }
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0))
}

async function setControlValue(
  el: MiniElement,
  nextVal: string,
  act: (cb: () => Promise<void> | void) => Promise<void>,
): Promise<void> {
  await act(async () => {
    const proto = el instanceof MiniTextAreaElement ? MiniTextAreaElement.prototype : MiniInputElement.prototype
    const desc = Object.getOwnPropertyDescriptor(proto, 'value')
    if (desc?.set) desc.set.call(el, nextVal)
    else (el as MiniInputElement).value = nextVal
    el.dispatchEvent(new MiniEvent('input', { bubbles: true }))
    el.dispatchEvent(new MiniEvent('change', { bubbles: true }))
  })
}

const restoreBoot = installDom(new MiniWindow())
const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
restoreBoot()

const webMod = await import('../src/web/index.js')
const ctrlMod = await import('../src/web/features/map-v2/map-v2-controller.js')
const { MapProfileHeader, computeStageBarSegments } = await import('../src/web/features/map-v2/MapProfileHeader.js')
const { TicketCardWall, shouldHandleCardArrowKey } = await import('../src/web/features/map-v2/TicketCardWall.js')
const { MapTicketDetailDrawer } = await import('../src/web/features/map-v2/MapTicketDetailDrawer.js')
const { mapDetailPageModelOf } = await import('../src/web/features/map-v2/model/index.js')

const zhTr = webMod.createTranslator('zh')
const enTr = webMod.createTranslator('en')

describe('S06 探索地图 V2 操作动线升级', () => {
  it('分段语义阶段进度条：比例计算准确、零裸色值、role="group" + map.stageProgressAria 并保留 progressbar', async () => {
    const emptySeg = computeStageBarSegments({ total: 0, closed: 0, blocked: 0, doing: 0, ready: 0 })
    assert.deepEqual(emptySeg, { doneCount: 0, blockedCount: 0, openCount: 0, donePct: 0, blockedPct: 0, openPct: 0 })

    const thirds = computeStageBarSegments({ total: 3, closed: 1, blocked: 1, doing: 1, ready: 0 })
    assert.equal(thirds.donePct, 33.33)
    assert.equal(thirds.blockedPct, 33.33)
    assert.equal(thirds.openPct, 33.34)
    assert.equal(Math.round((thirds.donePct + thirds.blockedPct + thirds.openPct) * 100), 10000)

    const partialNoOpen = computeStageBarSegments({ total: 4, closed: 1, blocked: 1, doing: 0, ready: 0 })
    assert.equal(partialNoOpen.donePct, 25)
    assert.equal(partialNoOpen.blockedPct, 25)
    assert.equal(partialNoOpen.openPct, 0)

    const win = new MiniWindow()
    const restore = installDom(win)
    const rootEl = win.document.createElement('div')
    win.document.body.appendChild(rootEl)
    const root = ReactDOMClient.createRoot(rootEl as unknown as HTMLElement)
    try {
      const model = mapDetailPageModelOf({
        map: { type: 'map', key: '2', number: 2, title: '阶段进度条地图', destination: '' },
        bucket: {
          mode: 'real',
          items: [
            { key: '1', number: 1, title: '已完成', state: 'CLOSED' },
            { key: '2', number: 2, title: '已阻塞', state: 'OPEN', labels: ['wayfinder:task'], blockedBy: [3] },
            { key: '3', number: 3, title: '可接任务', state: 'OPEN', labels: ['wayfinder:research'] },
            { key: '4', number: 4, title: '在办任务', state: 'OPEN', labels: ['wayfinder:task'], claimedBy: 'alice' },
          ],
        },
        cardIdPrefix: 's06',
        effortId: 'demo',
        actionOf: (r) => ctrlMod.sourceActionOfRow(r),
        textOf: (k, p) => zhTr.tr(k, p),
      })

      await React.act(async () => {
        root.render(React.createElement(MapProfileHeader, {
          profile: model.profile,
          counts: model.counts,
          feed: model.feed,
          locale: 'zh',
          tr: zhTr.tr,
          liveSyncing: false,
          feedErrorMessage: '',
          feedPartial: false,
          feedSource: 'live',
          containerActionLabel: '推进地图',
          hasSourceUrl: false,
          onRetry: () => {},
          onOpenContainerArchive: () => {},
          onOpenContainerSource: () => {},
          onTriggerContainerAction: () => {},
        }))
      })

      const stageBar = rootEl.querySelector('[data-testid="map-v2-stage-bar"]') as MiniElement
      assert.ok(stageBar, '应渲染分段语义阶段进度条 .ms-stage-bar')
      assert.equal(stageBar.classList.contains('ms-stage-bar'), true)
      assert.equal(stageBar.getAttribute('role'), 'group')
      assert.equal(stageBar.getAttribute('aria-label'), zhTr.tr('map.stageProgressAria'))

      const segDone = rootEl.querySelector('.ms-stage-seg--done') as MiniElement
      const segBlocked = rootEl.querySelector('.ms-stage-seg--blocked') as MiniElement
      const segOpen = rootEl.querySelector('.ms-stage-seg--open') as MiniElement
      assert.equal(segDone.style.width, '25%')
      assert.equal(segBlocked.style.width, '25%')
      assert.equal(segOpen.style.width, '50%')
      assert.equal(segDone.getAttribute('data-count'), '1')
      assert.equal(segBlocked.getAttribute('data-count'), '1')
      assert.equal(segOpen.getAttribute('data-count'), '2')
      // 零裸色值：组件不内联任何色值，仅输出 width 百分比
      for (const seg of [segDone, segBlocked, segOpen]) {
        assert.equal(/#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\(/i.test(seg.style.cssText), false)
      }
      // 保留现有 progressbar 兼容既有测试
      const progressTrack = rootEl.querySelector('[data-testid="map-v2-progress-track"]')
      assert.equal(progressTrack?.getAttribute('role'), 'progressbar')
      assert.equal(progressTrack?.getAttribute('aria-valuenow'), '25')

      // 英文环境 aria-label 校验
      await React.act(async () => {
        root.render(React.createElement(MapProfileHeader, {
          profile: model.profile,
          counts: model.counts,
          feed: model.feed,
          locale: 'en',
          tr: enTr.tr,
          liveSyncing: false,
          feedErrorMessage: '',
          feedPartial: false,
          feedSource: 'live',
          containerActionLabel: 'Advance Map',
          hasSourceUrl: false,
          onRetry: () => {},
          onOpenContainerArchive: () => {},
          onOpenContainerSource: () => {},
          onTriggerContainerAction: () => {},
        }))
      })
      assert.equal(
        rootEl.querySelector('[data-testid="map-v2-stage-bar"]')?.getAttribute('aria-label'),
        enTr.tr('map.stageProgressAria'),
      )

      const headerSrc = fsSync.readFileSync(
        path.join(REPO_ROOT, 'src', 'web', 'features', 'map-v2', 'MapProfileHeader.tsx'),
        'utf8',
      )
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(headerSrc), false, 'MapProfileHeader.tsx 不得包含裸十六进制色值')
    } finally {
      await React.act(async () => { root.unmount() })
      restore()
    }
  })

  it('地图卡片方向键导航：ArrowDown/ArrowUp 循环移焦，跳过输入框、组词态、修饰键、展开浮层与抽屉打开态', async () => {
    const win = new MiniWindow()
    const restore = installDom(win)
    const rootEl = win.document.createElement('div')
    win.document.body.appendChild(rootEl)
    const root = ReactDOMClient.createRoot(rootEl as unknown as HTMLElement)
    try {
      const dummyInput = win.document.createElement('input')
      const dummyDetails = win.document.createElement('details')
      dummyDetails.setAttribute('open', '')
      const dummyMenuBtn = win.document.createElement('button')
      dummyDetails.appendChild(dummyMenuBtn)

      assert.equal(shouldHandleCardArrowKey({ key: 'ArrowDown' }, false), 'down')
      assert.equal(shouldHandleCardArrowKey({ key: 'ArrowUp' }, false), 'up')
      assert.equal(shouldHandleCardArrowKey({ key: 'ArrowDown' }, true), null, '抽屉打开态应跳过')
      assert.equal(shouldHandleCardArrowKey({ key: 'ArrowDown', isComposing: true }, false), null, '组词态应跳过')
      assert.equal(shouldHandleCardArrowKey({ key: 'ArrowDown', keyCode: 229 }, false), null, 'keyCode 229 组词态应跳过')
      assert.equal(shouldHandleCardArrowKey({ key: 'ArrowDown', ctrlKey: true }, false), null, 'Ctrl 修饰键应跳过')
      assert.equal(shouldHandleCardArrowKey({ key: 'ArrowDown', metaKey: true }, false), null, 'Meta 修饰键应跳过')
      assert.equal(shouldHandleCardArrowKey({ key: 'ArrowDown', altKey: true }, false), null, 'Alt 修饰键应跳过')
      assert.equal(shouldHandleCardArrowKey({ key: 'ArrowDown', shiftKey: true }, false), null, 'Shift 修饰键应跳过')
      assert.equal(shouldHandleCardArrowKey({ key: 'ArrowDown', target: dummyInput as unknown as EventTarget }, false), null, '输入框应跳过')
      assert.equal(shouldHandleCardArrowKey({ key: 'ArrowDown', target: dummyMenuBtn as unknown as EventTarget }, false), null, '展开浮层应跳过')

      const model = mapDetailPageModelOf({
        map: { type: 'map', key: '3', number: 3, title: '键盘导航图', destination: '' },
        bucket: {
          mode: 'real',
          items: [
            { key: '1', number: 1, title: '卡片一', state: 'OPEN', labels: ['wayfinder:task'] },
            { key: '2', number: 2, title: '卡片二', state: 'OPEN', labels: ['wayfinder:task'] },
            { key: '3', number: 3, title: '卡片三', state: 'CLOSED' },
          ],
        },
        cardIdPrefix: 's06-nav',
        effortId: 'demo',
        actionOf: (r) => ctrlMod.sourceActionOfRow(r),
        textOf: (k, p) => zhTr.tr(k, p),
      })

      await React.act(async () => {
        root.render(React.createElement(TicketCardWall, {
          model,
          locale: 'zh',
          tr: zhTr.tr,
          drawerOpen: false,
        }))
      })

      const cards = rootEl.querySelectorAll('.ms-map-card')
      assert.equal(cards.length, 3)

      // 卡片 1 -> ArrowDown -> 卡片 2
      cards[0].focus()
      await React.act(async () => {
        cards[0].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowDown' }))
      })
      assert.equal(win.document.activeElement, cards[1], 'ArrowDown 应将焦点移至下一张卡片')

      // 卡片 2 内按钮 -> ArrowDown -> 卡片 3
      const btn2 = cards[1].querySelector('button') as MiniElement
      await React.act(async () => {
        btn2.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowDown' }))
      })
      assert.equal(win.document.activeElement, cards[2], '在卡片内部按钮按 ArrowDown 应移至下一张卡片')

      // 卡片 3 -> ArrowDown -> 循环回卡片 1
      await React.act(async () => {
        cards[2].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowDown' }))
      })
      assert.equal(win.document.activeElement, cards[0], '末卡按 ArrowDown 应循环回到首卡')

      // 卡片 1 -> ArrowUp -> 循环回卡片 3
      await React.act(async () => {
        cards[0].dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'ArrowUp' }))
      })
      assert.equal(win.document.activeElement, cards[2], '首卡按 ArrowUp 应循环到末卡')

      // 组词态、修饰键、输入框均不移动焦点
      const activeBeforeSkip = win.document.activeElement
      const evComp = new MiniKeyboardEvent('keydown', { key: 'ArrowDown', isComposing: true })
      const evCtrl = new MiniKeyboardEvent('keydown', { key: 'ArrowDown', ctrlKey: true })
      await React.act(async () => {
        cards[2].dispatchEvent(evComp)
        cards[2].dispatchEvent(evCtrl)
      })
      assert.equal(evComp.defaultPrevented, false)
      assert.equal(evCtrl.defaultPrevented, false)
      assert.equal(win.document.activeElement, activeBeforeSkip)

      // 抽屉打开态不响应 ArrowDown / ArrowUp
      await React.act(async () => {
        root.render(React.createElement(TicketCardWall, {
          model,
          locale: 'zh',
          tr: zhTr.tr,
          drawerOpen: true,
        }))
      })
      const evDrawer = new MiniKeyboardEvent('keydown', { key: 'ArrowDown' })
      await React.act(async () => {
        cards[0].dispatchEvent(evDrawer)
      })
      assert.equal(evDrawer.defaultPrevented, false, 'drawerOpen=true 时不得拦截方向键')
      assert.equal(win.document.activeElement, activeBeforeSkip)
    } finally {
      await React.act(async () => { root.unmount() })
      restore()
    }
  })

  it('MapTicketDetailDrawer（R19 N6 & N1）：单点 role="alert" 错误播报与 detail.labelRemoveAria', async () => {
    const win = new MiniWindow()
    const restore = installDom(win)
    const rootEl = win.document.createElement('div')
    win.document.body.appendChild(rootEl)
    const root = ReactDOMClient.createRoot(rootEl as unknown as HTMLElement)

    const fakeApi = {
      getSwitchEpoch: () => 1,
      call: async (route: string) => {
        if (route === '/api/v1/tickets.detail') {
          return {
            ok: true,
            data: {
              ticket: {
                key: '77',
                title: '错误播报与标签 aria 测试票',
                state: 'OPEN',
                body: '正文',
                labels: [{ name: 'wayfinder:task', color: '2563eb' }],
                comments: [],
              },
            },
          }
        }
        if (route === '/api/v1/tickets.patch') {
          return { ok: false, error: { code: 'internal', message: '写入失败原因' } }
        }
        if (route === '/api/v1/tickets.comments') {
          return { ok: false, error: { code: 'internal', message: '评论写入失败' } }
        }
        return { ok: true, data: {} }
      },
    }
    const baseProps = {
      activeCwd: '/repo',
      ticketKey: '77',
      fallbackTitle: '错误播报与标签 aria 测试票',
      fallbackUrl: '',
      scope: { effort: 'demo' },
      containerKind: 'map' as const,
      api: fakeApi as never,
      sync: { applyWriteRev: async () => {} } as never,
      host: { openExternal: () => {}, openFile: () => {} } as never,
      promptText: 'run',
      actionLabel: '执行',
      actionDisabled: false,
      onClose: () => {},
      onDeliverPrompt: async () => ({ ok: true, via: 'message' as const }),
      flashToast: () => {},
    }

    try {
      await React.act(async () => {
        root.render(React.createElement(MapTicketDetailDrawer, { ...baseProps, locale: 'zh', tr: zhTr.tr }))
        await flushMicrotasks(4)
      })

      // R19 N1：中文移除标签按钮 aria-label 必须来自 detail.labelRemoveAria
      const rmBtnZh = rootEl.querySelector('[data-testid="map-v2-detail-remove-label-wayfinder:task"]') as MiniElement
      assert.equal(
        rmBtnZh.getAttribute('aria-label'),
        zhTr.tr('detail.labelRemoveAria', { name: 'wayfinder:task' }),
      )

      // R19 N6-1：标签添加失败 -> 仅 1 个 role="alert"（局部 labelError，不叠加顶部 errorMsg）
      const labelInput = rootEl.querySelector('[data-testid="map-v2-detail-add-label-input"]') as MiniInputElement
      const labelBtn = rootEl.querySelector('[data-testid="map-v2-detail-add-label-btn"]') as MiniElement
      await setControlValue(labelInput, 'new-tag', React.act)
      await React.act(async () => {
        labelBtn.click()
        await flushMicrotasks(4)
      })
      const alertsAfterLabel = rootEl.querySelectorAll('[role="alert"]')
      assert.equal(alertsAfterLabel.length, 1, '标签保存失败时仅应存在一个 role="alert"')
      assert.equal(alertsAfterLabel[0].getAttribute('data-testid'), 'map-v2-detail-label-error')
      assert.equal(rootEl.querySelector('[data-testid="map-v2-detail-error"]'), null)

      // R19 N6-2：评论提交失败 -> 仅 1 个 role="alert"（局部 commentError，清除前次 labelError 且不叠加顶部 errorMsg）
      const cmtInput = rootEl.querySelector('[data-testid="map-v2-detail-comment-input"]') as MiniTextAreaElement
      const cmtForm = rootEl.querySelector('.ms-comment-form') as MiniElement
      await setControlValue(cmtInput, '测试评论', React.act)
      await React.act(async () => {
        cmtForm.dispatchEvent(new MiniEvent('submit', { bubbles: true, cancelable: true }))
        await flushMicrotasks(4)
      })
      const alertsAfterComment = rootEl.querySelectorAll('[role="alert"]')
      assert.equal(alertsAfterComment.length, 1, '评论提交失败时仅应存在一个 role="alert"')
      assert.equal(alertsAfterComment[0].getAttribute('data-testid'), 'map-v2-detail-comment-error')
      assert.equal(rootEl.querySelector('[data-testid="map-v2-detail-error"]'), null)

      // R19 N6-3：普通状态变更（关闭工单）失败 -> 仅 1 个 role="alert"（顶部 errorMsg，清除前次 commentError）
      const toggleBtn = rootEl.querySelector('[data-testid="map-v2-detail-toggle-state-btn"]') as MiniElement
      await React.act(async () => {
        toggleBtn.click()
        await flushMicrotasks(4)
      })
      const alertsAfterPatch = rootEl.querySelectorAll('[role="alert"]')
      assert.equal(alertsAfterPatch.length, 1, '工单变更失败时仅应存在一个 role="alert"')
      assert.equal(alertsAfterPatch[0].getAttribute('data-testid'), 'map-v2-detail-error')

      // R19 N1：英文移除标签按钮 aria-label
      await React.act(async () => {
        root.render(React.createElement(MapTicketDetailDrawer, { ...baseProps, locale: 'en', tr: enTr.tr }))
        await flushMicrotasks(2)
      })
      const rmBtnEn = rootEl.querySelector('[data-testid="map-v2-detail-remove-label-wayfinder:task"]') as MiniElement
      assert.equal(
        rmBtnEn.getAttribute('aria-label'),
        enTr.tr('detail.labelRemoveAria', { name: 'wayfinder:task' }),
      )
    } finally {
      await React.act(async () => { root.unmount() })
      restore()
    }
  })
})
