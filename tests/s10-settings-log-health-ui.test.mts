/**
 * tests/s10-settings-log-health-ui.test.mts
 *
 * 第二期 Wave C S10 验收测试：
 *   1. 诊断日志健康条（LogHealthStrip / LogsSection）：健康/告警/截断/缺省与非法结构优雅隐藏、无障碍语义与零凭据泄露；
 *   2. 模板编辑器实时占位符芯片（extractDraftPlaceholders / TemplateItemCard）：提取、去重、实时跟随草稿与空隐藏；
 *   3. Ctrl/Cmd+S 保存快捷键（isSaveShortcutKey / TemplateItemCard）：正常保存、组词态跳过、防连点与空草稿确认保护。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import { registerHooks } from 'node:module'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FAKE_TOKEN = 'ghp_1234567890abcdef123456'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.js') && (specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL) {
      try {
        const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier.slice(0, -3) + '.tsx')
        if (fsSync.existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true }
      } catch {}
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.tsx')) {
      const code = esbuild.transformSync(fsSync.readFileSync(fileURLToPath(url), 'utf8'), {
        loader: 'tsx', jsx: 'automatic', format: 'esm', target: 'es2020', sourcefile: fileURLToPath(url),
      }).code
      return { format: 'module', source: code, shortCircuit: true }
    }
    return nextLoad(url, context)
  },
})

class MiniEvent {
  readonly type: string
  readonly bubbles: boolean
  readonly cancelable: boolean
  key = ''; keyCode = 0; isComposing = false; ctrlKey = false; metaKey = false; altKey = false; shiftKey = false
  target: unknown = null; currentTarget: unknown = null
  defaultPrevented = false; propagationStopped = false; immediateStopped = false
  constructor(type: string, init: Record<string, unknown> = {}) {
    this.type = type; this.bubbles = Boolean(init.bubbles); this.cancelable = init.cancelable !== false
    for (const k of ['key', 'keyCode', 'isComposing', 'ctrlKey', 'metaKey', 'altKey', 'shiftKey'] as const) {
      if (init[k] !== undefined) (this as unknown as Record<string, unknown>)[k] = init[k]
    }
  }
  preventDefault(): void { if (this.cancelable) this.defaultPrevented = true }
  stopPropagation(): void { this.propagationStopped = true }
  stopImmediatePropagation(): void { this.propagationStopped = true; this.immediateStopped = true }
  composedPath(): unknown[] { return this.target ? [this.target] : [] }
}

class MiniNode {
  readonly nodeType: number
  readonly nodeName: string
  ownerDocument: MiniDocument | null
  parentNode: MiniNode | null = null
  childNodes: MiniNode[] = []
  private listeners = new Map<string, Array<{ fn: (e: MiniEvent) => void; capture: boolean }>>()
  constructor(nodeType: number, nodeName: string, doc: MiniDocument | null) {
    this.nodeType = nodeType; this.nodeName = nodeName; this.ownerDocument = doc
  }
  get parentElement(): MiniElement | null { return this.parentNode?.nodeType === 1 ? (this.parentNode as MiniElement) : null }
  get firstChild(): MiniNode | null { return this.childNodes[0] ?? null }
  get nextSibling(): MiniNode | null {
    const p = this.parentNode; const i = p ? p.childNodes.indexOf(this) : -1
    return p && i >= 0 && i + 1 < p.childNodes.length ? p.childNodes[i + 1] : null
  }
  appendChild<T extends MiniNode>(c: T): T { return this.insertBefore(c, null) }
  insertBefore<T extends MiniNode>(c: T, ref: MiniNode | null): T {
    if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this
    const i = ref ? this.childNodes.indexOf(ref) : -1
    if (i >= 0) this.childNodes.splice(i, 0, c); else this.childNodes.push(c)
    return c
  }
  removeChild<T extends MiniNode>(c: T): T {
    const i = this.childNodes.indexOf(c)
    if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null }
    return c
  }
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join('') }
  set textContent(v: string) {
    for (const c of [...this.childNodes]) c.parentNode = null; this.childNodes = []
    if (v && this.ownerDocument) this.appendChild(this.ownerDocument.createTextNode(String(v)))
  }
  addEventListener(type: string, fn: (e: MiniEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const list = this.listeners.get(type) ?? []; list.push({ fn, capture }); this.listeners.set(type, list)
  }
  removeEventListener(type: string, fn: (e: MiniEvent) => void, opts?: boolean | { capture?: boolean }): void {
    const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
    const list = this.listeners.get(type)
    if (list) this.listeners.set(type, list.filter((x) => !(x.fn === fn && x.capture === capture)))
  }
  dispatchEvent(ev: MiniEvent): boolean {
    if (!ev.target) ev.target = this
    const path: MiniNode[] = []
    for (let cur: MiniNode | null = this; cur; cur = cur.parentNode) path.push(cur)
    const run = (node: MiniNode, cap: boolean) => {
      ev.currentTarget = node
      for (const x of [...(node.listeners.get(ev.type) ?? [])]) { if (x.capture === cap) x.fn(ev); if (ev.immediateStopped) break }
    }
    for (let i = path.length - 1; i >= 0 && !ev.propagationStopped; i--) run(path[i], true)
    for (let i = 0; i < (ev.bubbles ? path.length : 1) && !ev.propagationStopped; i++) run(path[i], false)
    return !ev.defaultPrevented
  }
}

class MiniText extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) { super(3, '#text', doc); this.data = String(data) }
  get nodeValue(): string { return this.data }
  set nodeValue(v: string) { this.data = String(v) }
  get textContent(): string { return this.data }
  set textContent(v: string) { this.data = String(v) }
}

function matchesSelector(el: MiniElement, sel: string): boolean {
  let rest = sel.trim()
  const tag = rest.match(/^[A-Za-z][A-Za-z0-9-]*/)
  if (tag) {
    if (el.tagName.toLowerCase() !== tag[0].toLowerCase()) return false
    rest = rest.slice(tag[0].length)
  }
  while (rest.length > 0) {
    if (rest.startsWith('.')) {
      const m = rest.slice(1).match(/^[A-Za-z0-9_-]+/)
      if (!m || !(el.getAttribute('class') || '').split(/\s+/).includes(m[0])) return false
      rest = rest.slice(1 + m[0].length)
    } else if (rest.startsWith('[')) {
      const end = rest.indexOf(']')
      if (end < 0) return false
      const expr = rest.slice(1, end).trim()
      rest = rest.slice(end + 1)
      const eq = expr.indexOf('=')
      if (eq < 0) { if (!el.hasAttribute(expr)) return false }
      else if (el.getAttribute(expr.slice(0, eq).trim()) !== expr.slice(eq + 1).trim().replace(/^["']|["']$/g, '')) return false
    } else return false
  }
  return true
}

class MiniElement extends MiniNode {
  readonly tagName: string
  readonly style = new Map<string, string>()
  readonly attrs = new Map<string, string>()
  constructor(tagName: string, doc: MiniDocument) { super(1, tagName.toUpperCase(), doc); this.tagName = tagName.toUpperCase() }
  get namespaceURI(): string { return 'http://www.w3.org/1999/xhtml' }
  get className(): string { return this.getAttribute('class') || '' }
  set className(v: string) { this.setAttribute('class', v) }
  setAttribute(n: string, v: string): void { this.attrs.set(n.toLowerCase(), String(v)) }
  getAttribute(n: string): string | null { return this.attrs.get(n.toLowerCase()) ?? null }
  removeAttribute(n: string): void { this.attrs.delete(n.toLowerCase()) }
  hasAttribute(n: string): boolean { return this.attrs.has(n.toLowerCase()) }
  focus(): void { if (this.ownerDocument) this.ownerDocument.activeElementRef = this }
  blur(): void {}
  select(): void {}
  querySelectorAll(sel: string): MiniElement[] {
    const out: MiniElement[] = []
    const walk = (n: MiniNode): void => {
      for (const c of n.childNodes) {
        if (c instanceof MiniElement) { if (matchesSelector(c, sel)) out.push(c); walk(c) }
      }
    }
    walk(this)
    return out
  }
  querySelector(sel: string): MiniElement | null { return this.querySelectorAll(sel)[0] ?? null }
}

class MiniTextAreaElement extends MiniElement { value = ''; defaultValue = ''; disabled = false; readOnly = false }

class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement
  readonly head: MiniElement
  readonly body: MiniElement
  activeElementRef: MiniElement
  oninput: unknown = null; onchange: unknown = null
  readonly defaultView: MiniWindow
  constructor(win: MiniWindow) {
    super(9, '#document', null); this.ownerDocument = this; this.defaultView = win
    this.documentElement = new MiniElement('html', this)
    this.head = new MiniElement('head', this); this.body = new MiniElement('body', this)
    this.activeElementRef = this.body
    this.appendChild(this.documentElement); this.documentElement.appendChild(this.head); this.documentElement.appendChild(this.body)
  }
  get activeElement(): MiniElement { return this.activeElementRef }
  createElement(tag: string): MiniElement { return tag.toLowerCase() === 'textarea' ? new MiniTextAreaElement(tag, this) : new MiniElement(tag, this) }
  createElementNS(_ns: string, tag: string): MiniElement { return this.createElement(tag) }
  createTextNode(data: string): MiniText { return new MiniText(data, this) }
  createComment(): MiniNode { return new MiniNode(8, '#comment', this) }
}

class MiniWindow {
  readonly document = new MiniDocument(this)
  readonly navigator = { userAgent: 'node-test-dom', platform: process.platform === 'win32' ? 'Win32' : 'Linux' }
  Node = MiniNode; Element = MiniElement; HTMLElement = MiniElement; SVGElement = MiniElement
  HTMLIFrameElement = MiniElement; HTMLTextAreaElement = MiniTextAreaElement; Text = MiniText; Event = MiniEvent
  getComputedStyle = () => ({ getPropertyValue: () => '' })
}

function installGlobalDom(win: MiniWindow): () => void {
  const g = globalThis as Record<string, unknown>
  const entries: Array<[string, unknown]> = [
    ['window', win], ['document', win.document], ['navigator', win.navigator], ['Node', MiniNode],
    ['Element', MiniElement], ['HTMLElement', MiniElement], ['SVGElement', MiniElement],
    ['HTMLIFrameElement', MiniElement], ['HTMLTextAreaElement', MiniTextAreaElement], ['Text', MiniText],
    ['Event', MiniEvent], ['getComputedStyle', win.getComputedStyle], ['IS_REACT_ACT_ENVIRONMENT', true],
  ]
  const prev = new Map(entries.map(([k]) => [k, Object.getOwnPropertyDescriptor(g, k)]))
  for (const [k, v] of entries) Object.defineProperty(g, k, { configurable: true, writable: true, value: v })
  return () => { for (const [k, d] of prev) { if (d) Object.defineProperty(g, k, d); else delete g[k] } }
}

const restoreBoot = installGlobalDom(new MiniWindow())
const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
restoreBoot()

const { LogsSection } = await import('../src/web/features/settings/LogsSection.tsx')
const { normalizeLogHealthSummary } = await import('../src/web/features/settings/LogHealthStrip.tsx')
const { TemplateItemCard, isSaveShortcutKey } = await import('../src/web/features/settings/TemplateItemCard.tsx')
const { extractDraftPlaceholders } = await import('../src/web/features/settings/settings-utils.js')
const { tr } = await import('../src/web/shell/i18n.js')

const noopAsync = async () => {}
const noopReset = async () => true

async function mountNode(element: React.ReactElement, fn: (rootEl: MiniElement, rerender: (el: React.ReactElement) => Promise<void>) => Promise<void>) {
  const win = new MiniWindow()
  const restore = installGlobalDom(win)
  const rootEl = win.document.createElement('div')
  win.document.body.appendChild(rootEl)
  const root = ReactDOMClient.createRoot(rootEl as unknown as Element)
  try {
    await React.act(async () => { root.render(element) })
    await fn(rootEl, async (nextEl) => { await React.act(async () => { root.render(nextEl) }) })
  } finally {
    await React.act(async () => { root.unmount() })
    restore()
  }
}

describe('S10 设置与诊断日志可视化健康条与模板编辑效率升级', () => {
  it('1. 静态门禁：零裸色值、纯可剥离 TS、有效行数 ≤350', () => {
    for (const rel of [
      'src/web/features/settings/LogHealthStrip.tsx',
      'src/web/features/settings/LogsSection.tsx',
      'src/web/features/settings/TemplateItemCard.tsx',
      'src/web/features/settings/settings-utils.ts',
      'tests/s10-settings-log-health-ui.test.mts',
    ]) {
      const src = fsSync.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
      const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
      const eff = src.split(/\r?\n/).filter((l) => {
        const t = l.trim()
        return t.length > 0 && !t.startsWith('//') && !t.startsWith('/*') && !t.startsWith('*')
      }).length
      assert.ok(eff <= 350, `${rel} 有效行数 ${eff} 超过 350`)
      if (rel.startsWith('src/')) {
        assert.equal(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(stripped), false, `${rel} 不得出现裸色值`)
        assert.equal(/\benum\s+\w+/.test(stripped), false, `${rel} 不得使用 enum`)
        assert.equal(/\blocalStorage\b/.test(stripped), false, `${rel} 不得使用 localStorage`)
      }
    }
  })

  it('2. 纯工具函数：logSummary 归一化校验、占位符去重提取与 Ctrl/Cmd+S 判定', () => {
    assert.equal(normalizeLogHealthSummary(undefined), null)
    assert.equal(normalizeLogHealthSummary(null), null)
    assert.equal(normalizeLogHealthSummary({ date: '2026-12-29', totalLines: -1, counts: { info: 0, warn: 0, error: 0 }, topEvents: [] }), null)
    assert.equal(normalizeLogHealthSummary({ date: '2026-12-29', totalLines: 1, counts: null, topEvents: [] }), null)
    const sanitized = normalizeLogHealthSummary({
      date: '2026-12-29', totalLines: 12, counts: { info: 10, warn: 2, error: 0 }, truncated: true, secretField: FAKE_TOKEN,
      topEvents: [
        { event: 'chain.flow', count: 5 }, { event: FAKE_TOKEN, count: 9 }, { event: '../etc/passwd', count: 3 },
        { event: 'a b c', count: 2 }, { event: 'ev.2', count: 1 }, { event: 'ev.3', count: 1 },
        { event: 'ev.4', count: 1 }, { event: 'ev.5', count: 1 }, { event: 'ev.6', count: 1 },
      ],
    })
    assert.ok(sanitized)
    assert.equal(sanitized.topEvents.length, 5)
    assert.equal(JSON.stringify(sanitized).includes(FAKE_TOKEN), false)
    assert.equal(sanitized.truncated, true)

    assert.deepEqual(extractDraftPlaceholders('Check {url}, {title}, {url}, {issue-id}, {{shared:x}}, {}, { }, {"a":1}'), ['url', 'title', 'issue-id'])
    assert.deepEqual(extractDraftPlaceholders('plain text'), [])

    assert.equal(isSaveShortcutKey({ key: 's', ctrlKey: true }), true)
    assert.equal(isSaveShortcutKey({ key: 'S', metaKey: true }), true)
    assert.equal(isSaveShortcutKey({ key: 's' }), false)
    assert.equal(isSaveShortcutKey({ key: 's', ctrlKey: true, altKey: true }), false)
    assert.equal(isSaveShortcutKey({ key: 's', ctrlKey: true, shiftKey: true }), false)
    assert.equal(isSaveShortcutKey({ key: 's', ctrlKey: true, isComposing: true }), false)
    assert.equal(isSaveShortcutKey({ key: 's', metaKey: true, keyCode: 229 }), false)
    assert.equal(isSaveShortcutKey({ key: 's', ctrlKey: true, nativeEvent: { isComposing: true } }), false)
  })

  it('3. LogsSection 健康条：健康/告警/截断/缺省与非法结构优雅隐藏', async () => {
    const baseProps = {
      locale: 'zh' as const, tr: (k: string, vars?: Record<string, string | number>) => tr('zh', k, vars),
      loading: false, error: null, exportResult: null, copyFallbackVisible: false, busyAction: null,
      onRefreshStatus: noopAsync, onToggleSwitch: noopAsync, onExportLogs: noopAsync,
      onOpenDir: noopAsync, onClearLogs: noopReset, onCopyExportPath: noopAsync,
    }
    const baseStatus = { enabled: false, level: 'info', logDir: '/cache/logs', fileCount: 1 }

    await mountNode(
      React.createElement(LogsSection, {
        ...baseProps,
        status: { ...baseStatus, logSummary: { date: '2026-12-29', totalLines: 8, counts: { info: 8, warn: 0, error: 0 }, topEvents: [{ event: 'chain.flow', count: 3 }] } },
      }),
      async (rootEl, rerender) => {
        const strip = rootEl.querySelector('.ms-log-health-strip')
        assert.ok(strip)
        assert.equal(strip.getAttribute('role'), 'region')
        assert.equal(strip.getAttribute('aria-label'), tr('zh', 'logs.healthSummaryTitle'))
        assert.equal(strip.getAttribute('data-health-state'), 'clean')
        assert.equal(rootEl.querySelector('.ms-log-health-pill')?.textContent, tr('zh', 'logs.healthClean'))
        assert.ok(rootEl.querySelector('[data-testid="logs-health-total"]')?.textContent.includes('8 行'))
        assert.ok(rootEl.querySelector('[data-testid="logs-health-event-chain.flow"]')?.textContent.includes('chain.flow ×3'))

        await rerender(React.createElement(LogsSection, {
          ...baseProps,
          status: { ...baseStatus, enabled: true, level: 'debug', logSummary: { date: '2026-12-29', totalLines: 42, counts: { info: 39, warn: 2, error: 1 }, topEvents: [{ event: 'host.call.fail', count: 2 }], truncated: true } },
        }))
        assert.equal(rootEl.querySelector('.ms-log-health-strip')?.getAttribute('data-truncated'), 'true')
        assert.equal(rootEl.querySelector('.ms-log-health-pill')?.textContent, tr('zh', 'logs.healthWarnCount', { count: 3 }))
        assert.ok(rootEl.querySelector('[data-testid="logs-health-total"]')?.textContent.includes('仅最近片段'))

        await rerender(React.createElement(LogsSection, { ...baseProps, status: baseStatus }))
        assert.equal(rootEl.querySelector('.ms-log-health-strip'), null)
        await rerender(React.createElement(LogsSection, { ...baseProps, status: { ...baseStatus, logSummary: { broken: true } as never } }))
        assert.equal(rootEl.querySelector('.ms-log-health-strip'), null)
      },
    )
  })

  it('4. TemplateItemCard：实时占位符芯片去重展示与 Ctrl/Cmd+S 保存（含组词态跳过与防重）', async () => {
    let saves = 0
    const makeProps = (overrides: Record<string, unknown> = {}) => ({
      id: 'tpl.diagnose' as const, locale: 'zh' as const, overrideText: null as string | null,
      isExpanded: true, isEditing: true, isSaving: false, draftText: 'Inspect {url} then check {title} and {url}',
      onToggleExpand: () => {}, onStartEdit: () => {}, onCancelEdit: () => {}, onDraftChange: () => {},
      onSave: async () => { saves += 1 }, onReset: noopReset, ...overrides,
    })

    await mountNode(React.createElement(TemplateItemCard, makeProps()), async (rootEl, rerender) => {
      assert.deepEqual(rootEl.querySelector('.ms-tpl-placeholder-chips')?.querySelectorAll('[role="listitem"]').map((e) => e.textContent), ['{url}', '{title}'])
      const area = rootEl.querySelector('[data-testid="tpl-textarea-tpl.diagnose"]')!

      const ctrlSave = new MiniEvent('keydown', { bubbles: true, cancelable: true, key: 's', ctrlKey: true })
      await React.act(async () => { area.dispatchEvent(ctrlSave) })
      assert.equal(ctrlSave.defaultPrevented, true); assert.equal(saves, 1)

      const cmdSave = new MiniEvent('keydown', { bubbles: true, cancelable: true, key: 'S', metaKey: true })
      await React.act(async () => { area.dispatchEvent(cmdSave) })
      assert.equal(cmdSave.defaultPrevented, true); assert.equal(saves, 2)

      const imeSave = new MiniEvent('keydown', { bubbles: true, cancelable: true, key: 's', ctrlKey: true, isComposing: true })
      await React.act(async () => { area.dispatchEvent(imeSave) })
      assert.equal(imeSave.defaultPrevented, false); assert.equal(saves, 2)

      await rerender(React.createElement(TemplateItemCard, makeProps({ isSaving: true })))
      await React.act(async () => { area.dispatchEvent(new MiniEvent('keydown', { bubbles: true, cancelable: true, key: 's', ctrlKey: true })) })
      assert.equal(saves, 2)

      await rerender(React.createElement(TemplateItemCard, makeProps({ draftText: 'Only {path} remains' })))
      assert.deepEqual(rootEl.querySelector('.ms-tpl-placeholder-chips')?.querySelectorAll('[role="listitem"]').map((e) => e.textContent), ['{path}'])
      await rerender(React.createElement(TemplateItemCard, makeProps({ draftText: 'No variables' })))
      assert.equal(rootEl.querySelector('.ms-tpl-placeholder-chips'), null)

      await rerender(React.createElement(TemplateItemCard, makeProps({ overrideText: 'old {url}', draftText: '   ' })))
      await React.act(async () => { area.dispatchEvent(new MiniEvent('keydown', { bubbles: true, cancelable: true, key: 's', ctrlKey: true })) })
      assert.equal(saves, 2)
      assert.ok(rootEl.querySelector('[data-testid="tpl-reset-confirm-box-tpl.diagnose"]'))
    })
  })
})
