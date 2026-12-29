/**
 * tests/s09-checks-visual-diagnostics.test.mts
 *
 * Wave C S09 环境检查页可视化诊断升级专项验证：
 *   1. 跨页签从 store.ts WorkspaceBucket.checks.snapshotStats 持久化读取快照读数（挂载即显、降级回包保留、切仓不串）；
 *   2. 检查结果语义比例健康条（.ms-checks-health-bar、role="group"、aria-label、三段百分比宽度合计 100%、空步骤隐藏、零裸色值）；
 *   3. 一键复制完整诊断摘要（Markdown 内容完整、凭据脱敏、copied===true 才显示成功态、失败/抛错绝不假报「已复制」）；
 *   4. 静态约束（单文件 ≤350 有效行、纯可剥离 TS、零 node:* 导入、ChecksHealthBar 零裸色值）。
 */

import * as assert from 'node:assert/strict'
import * as fsSync from 'node:fs'
import { registerHooks } from 'node:module'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CHECKS_DIR = path.join(REPO_ROOT, 'src', 'web', 'features', 'checks')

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
      } catch {}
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

class MiniNode {
  readonly nodeType: number
  readonly nodeName: string
  ownerDocument: MiniDocument | null
  parentNode: MiniNode | null = null
  childNodes: MiniNode[] = []
  private readonly listeners = new Map<string, Array<(e: MiniEvent) => void>>()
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
    const i = this.parentNode.childNodes.indexOf(this)
    return i >= 0 && i + 1 < this.parentNode.childNodes.length ? this.parentNode.childNodes[i + 1] : null
  }
  appendChild<T extends MiniNode>(child: T): T { return this.insertBefore(child, null) }
  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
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
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join('') }
  set textContent(v: string) {
    for (const c of [...this.childNodes]) c.parentNode = null
    this.childNodes = []
    if (v && this.ownerDocument) this.appendChild(this.ownerDocument.createTextNode(String(v)))
  }
  addEventListener(type: string, fn: (e: MiniEvent) => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(fn)
    this.listeners.set(type, list)
  }
  removeEventListener(type: string, fn: (e: MiniEvent) => void): void {
    const list = this.listeners.get(type)
    if (list) this.listeners.set(type, list.filter((x) => x !== fn))
  }
  dispatchEvent(ev: MiniEvent): boolean {
    if (!ev.target) ev.target = this
    let cur: MiniNode | null = this
    while (cur && !ev.propagationStopped) {
      ev.currentTarget = cur
      for (const fn of [...(cur.listeners.get(ev.type) ?? [])]) fn(ev)
      if (!ev.bubbles) break
      cur = cur.parentNode
    }
    return !ev.defaultPrevented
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

function matchSingle(el: MiniElement, sel: string): boolean {
  let rest = sel.trim()
  const tag = rest.match(/^[A-Za-z][A-Za-z0-9-]*/)
  if (tag) {
    if (el.tagName.toLowerCase() !== tag[0].toLowerCase()) return false
    rest = rest.slice(tag[0].length)
  }
  while (rest.length > 0) {
    if (rest.startsWith('[')) {
      const end = rest.indexOf(']')
      const expr = rest.slice(1, end).trim()
      rest = rest.slice(end + 1)
      const eq = expr.indexOf('=')
      if (eq < 0) {
        if (!el.hasAttribute(expr)) return false
      } else {
        const k = expr.slice(0, eq).trim()
        const v = expr.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
        if (el.getAttribute(k) !== v) return false
      }
    } else if (rest.startsWith('.')) {
      const m = rest.slice(1).match(/^[A-Za-z0-9_-]+/)
      if (!m || !el.className.split(/\s+/).includes(m[0])) return false
      rest = rest.slice(1 + m[0].length)
    } else {
      return false
    }
  }
  return true
}

class MiniElement extends MiniNode {
  readonly tagName: string
  readonly attrs = new Map<string, string>()
  readonly style: Record<string, string> = {}
  constructor(tag: string, doc: MiniDocument) { super(1, tag.toUpperCase(), doc); this.tagName = tag.toUpperCase() }
  get namespaceURI(): string { return 'http://www.w3.org/1999/xhtml' }
  get className(): string { return this.getAttribute('class') ?? '' }
  set className(v: string) { this.setAttribute('class', v) }
  setAttribute(k: string, v: string): void { this.attrs.set(k.toLowerCase(), String(v)) }
  getAttribute(k: string): string | null { return this.attrs.get(k.toLowerCase()) ?? null }
  removeAttribute(k: string): void { this.attrs.delete(k.toLowerCase()) }
  hasAttribute(k: string): boolean { return this.attrs.has(k.toLowerCase()) }
  querySelectorAll(sel: string): MiniElement[] {
    const out: MiniElement[] = []
    const walk = (n: MiniNode): void => {
      for (const c of n.childNodes) {
        if (c instanceof MiniElement) {
          if (matchSingle(c, sel)) out.push(c)
          walk(c)
        }
      }
    }
    walk(this)
    return out
  }
  querySelector(sel: string): MiniElement | null { return this.querySelectorAll(sel)[0] ?? null }
  click(): void {
    if (this.hasAttribute('disabled')) return
    this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }))
  }
}

class MiniButtonElement extends MiniElement {
  get disabled(): boolean { return this.hasAttribute('disabled') }
  set disabled(v: boolean) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled') }
}

class MiniDocument extends MiniNode {
  readonly body: MiniElement
  readonly documentElement: MiniElement
  readonly defaultView: MiniWindow
  constructor(win: MiniWindow) {
    super(9, '#document', null)
    this.ownerDocument = this
    this.defaultView = win
    this.documentElement = new MiniElement('html', this)
    this.body = new MiniElement('body', this)
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.body)
  }
  get activeElement(): MiniElement { return this.body }
  createElement(tag: string): MiniElement {
    return tag.toLowerCase() === 'button' ? new MiniButtonElement(tag, this) : new MiniElement(tag, this)
  }
  createElementNS(_ns: string, tag: string): MiniElement { return this.createElement(tag) }
  createTextNode(d: string): MiniText { return new MiniText(d, this) }
  createComment(d: string): MiniComment { return new MiniComment(d, this) }
}

class MiniHTMLIFrameElement extends MiniElement {}

class MiniWindow {
  readonly document: MiniDocument
  Node = MiniNode
  Element = MiniElement
  HTMLElement = MiniElement
  HTMLButtonElement = MiniButtonElement
  HTMLIFrameElement = MiniHTMLIFrameElement
  Event = MiniEvent
  constructor() { this.document = new MiniDocument(this) }
  addEventListener(): void {}
  removeEventListener(): void {}
}

function installDom(): () => void {
  const win = new MiniWindow()
  const g = globalThis as Record<string, unknown>
  const map: Record<string, unknown> = {
    window: win, document: win.document, Node: MiniNode, Element: MiniElement,
    HTMLElement: MiniElement, HTMLButtonElement: MiniButtonElement,
    HTMLIFrameElement: MiniHTMLIFrameElement, Event: MiniEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const prev = new Map<string, PropertyDescriptor | undefined>()
  for (const [k, v] of Object.entries(map)) {
    prev.set(k, Object.getOwnPropertyDescriptor(g, k))
    Object.defineProperty(g, k, { configurable: true, writable: true, value: v })
  }
  return () => {
    for (const [k, d] of prev.entries()) {
      if (d) Object.defineProperty(g, k, d)
      else delete g[k]
    }
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0))
}

function deferred<T>() {
  let resolve!: (val: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
const { createClientStore } = await import('../src/web/state/store.js')
const { ChecksFeature } = await import('../src/web/features/checks/index.js')
const { ChecksHealthBar } = await import('../src/web/features/checks/ChecksHealthBar.js')
const {
  buildFullDiagnosticReport,
  computeChecksHealthBreakdown,
} = await import('../src/web/features/checks/checks-diagnostics-summary.js')

const COPY_MAP: Readonly<Record<string, string>> = {
  'checks.healthSummaryAria': '检查结果占比',
  'checks.copyFullReport': '复制完整诊断摘要',
  'checks.copyFullReportOk': '已复制完整诊断摘要',
  'env.stepCopyFail': '复制失败，请检查剪贴板权限',
}
const tr = (key: string) => COPY_MAP[key] ?? key

describe('S09 环境检查页可视化诊断升级', () => {
  it('纯函数：健康条百分比合计精确 100%，完整诊断摘要脱敏凭据且保留关键读数', () => {
    const empty = computeChecksHealthBreakdown([])
    assert.equal(empty.total, 0)
    assert.equal(empty.passPct + empty.warnPct + empty.failPct, 0)

    const mixed = computeChecksHealthBreakdown([
      { id: 'a', title: 'A', status: 'done', tone: 'pass', detail: '', hint: '' },
      { id: 'b', title: 'B', status: 'pending', tone: 'pending', detail: 'Bearer secret_abc123456', hint: '' },
      { id: 'c', title: 'C', status: 'fail', tone: 'fail', detail: 'token=ghp_1234567890abcdef api_key=sk_live_999999', hint: 'password=mysecretpass' },
    ])
    assert.equal(mixed.pass, 1)
    assert.equal(mixed.warn, 1)
    assert.equal(mixed.fail, 1)
    assert.equal(Math.round((mixed.passPct + mixed.warnPct + mixed.failPct) * 100) / 100, 100)

    const report = buildFullDiagnosticReport({
      cwd: '/repo/s09-demo?token=glpat-secret123456789',
      backendId: 'github',
      steps: [
        { id: 'env:home', title: '主目录', status: 'done', tone: 'pass', detail: '', hint: '' },
        { id: 'gh:installed', title: 'gh 工具', status: 'pending', tone: 'pending', detail: 'Bearer secret_abc123456', hint: '安装 gh' },
        { id: 'gh:authed', title: '登录状态', status: 'fail', tone: 'fail', detail: 'token=ghp_1234567890abcdef invalid', hint: 'password=mysecretpass' },
      ],
      snapshotStats: { bytes: 4096, issueRows: 12, mode: 'writable', storageKind: 'local' },
      locale: 'zh',
    })
    assert.ok(report.includes('GitHub (github)'))
    assert.ok(report.includes('通过 1 / 警告 1 / 失败 1'))
    assert.ok(report.includes('gh:authed'))
    assert.ok(report.includes('gh:installed'))
    assert.ok(report.includes('4.0 KB') && report.includes('12 条') && report.includes('本地磁盘'))
    assert.ok(!report.includes('secret_abc123456'))
    assert.ok(!report.includes('ghp_1234567890abcdef'))
    assert.ok(!report.includes('glpat-secret123456789'))
    assert.ok(!report.includes('mysecretpass'))
    assert.ok(report.includes('/repo/s09-demo'))
  })

  it('健康条组件：空步骤不渲染，混合状态具备语义类名、无障碍属性与百分比宽度', async (t) => {
    const restore = installDom()
    const rootEl = document.createElement('div') as unknown as MiniElement
    document.body.appendChild(rootEl as unknown as Node)
    const root = ReactDOMClient.createRoot(rootEl as unknown as Element)
    t.after(async () => {
      await React.act(async () => { root.unmount() })
      restore()
    })

    await React.act(async () => {
      root.render(React.createElement(ChecksHealthBar, { steps: [], locale: 'zh', tr }))
    })
    assert.equal(rootEl.querySelector('.ms-checks-health-bar'), null)

    await React.act(async () => {
      root.render(React.createElement(ChecksHealthBar, {
        steps: [
          { id: '1', title: '1', status: 'done', tone: 'pass', detail: '', hint: '' },
          { id: '2', title: '2', status: 'done', tone: 'pass', detail: '', hint: '' },
          { id: '3', title: '3', status: 'pending', tone: 'pending', detail: '', hint: '' },
          { id: '4', title: '4', status: 'fail', tone: 'fail', detail: '', hint: '' },
        ],
        locale: 'zh',
        tr,
      }))
    })
    const bar = rootEl.querySelector('.ms-checks-health-bar')
    assert.ok(bar)
    assert.equal(bar.getAttribute('role'), 'group')
    assert.equal(bar.getAttribute('aria-label'), '检查结果占比')
    assert.equal(bar.querySelector('.ms-checks-health-seg--pass')?.style.width, '50%')
    assert.equal(bar.querySelector('.ms-checks-health-seg--warn')?.style.width, '25%')
    assert.equal(bar.querySelector('.ms-checks-health-seg--fail')?.style.width, '25%')
  })

  it('ChecksFeature：跨页签持久化读取 snapshotStats、健康条联动与完整报告复制防假成功', async (t) => {
    const restore = installDom()
    const rootEl = document.createElement('div') as unknown as MiniElement
    document.body.appendChild(rootEl as unknown as Node)
    const root = ReactDOMClient.createRoot(rootEl as unknown as Element)
    t.after(async () => {
      await React.act(async () => { root.unmount() })
      restore()
    })

    const cwd = '/repo/s09-tab-switch'
    const store = createClientStore({ initialTab: 'checks' })
    store.setActiveWorkspace(cwd, 'follow', 1)
    store.applyChecks(cwd, {
      cwd,
      backendId: 'github',
      passed: 1,
      total: 3,
      items: [
        { id: 'env:home', title: '主目录', status: 'done' },
        { id: 'gh:installed', title: 'gh 工具', status: 'pending', detail: '等待校验' },
        { id: 'gh:authed', title: '登录状态', status: 'fail', detail: 'Authorization: Bearer topsecretvalue99' },
      ],
      snapshotStats: { bytes: 2048, issueRows: 7, mode: 'readonly', storageKind: 'network' },
    })

    const listGate = deferred<{ ok: true; data: { cwd: string; backendId: string; passed: number; total: number; items: Array<Record<string, unknown>> } }>()
    let copyBehavior: 'ok' | 'false' | 'throw' = 'ok'
    const copied: string[] = []
    const toasts: string[] = []

    const api = {
      getSwitchEpoch: () => 1,
      call: async (route: string) => {
        if (route === '/api/v1/workspace.detect') {
          return { ok: true as const, data: { cwd, backendId: 'github', source: 'explicit', candidates: [{ id: 'github', available: true }] } }
        }
        if (route === '/api/v1/checks.list') return listGate.promise
        return { ok: false as const, error: { code: 'internal' as const, message: 'unexpected' } }
      },
    }

    const renderChecks = async (targetCwd: string) => {
      await React.act(async () => {
        root.render(React.createElement(ChecksFeature, {
          store,
          api: api as unknown as Parameters<typeof ChecksFeature>[0]['api'],
          host: {
            copyText: async (text: string) => {
              copied.push(text)
              if (copyBehavior === 'throw') throw new Error('clipboard denied')
              return copyBehavior === 'ok'
            },
          } as unknown as Parameters<typeof ChecksFeature>[0]['host'],
          sync: { refreshCurrent: async () => {} } as unknown as Parameters<typeof ChecksFeature>[0]['sync'],
          locale: 'zh',
          tr,
          renderPrompt: () => '',
          activeCwd: targetCwd,
          isNarrow: false,
          flashToast: (m: string) => { toasts.push(m) },
          deliverPrompt: async () => ({ ok: true as const, via: 'agent' as const }),
          openTab: () => {},
        }))
        await flush()
      })
    }

    // 模拟从其他页签切回：checks.list 仍挂起，应立即展示 store 中持久化的 snapshotStats
    await renderChecks(cwd)
    assert.equal(rootEl.querySelector('[data-testid="snapshot-stat-bytes"]')?.textContent, '大小：2.0 KB')
    assert.equal(rootEl.querySelector('[data-testid="snapshot-stat-rows"]')?.textContent, '任务数：7 条')
    assert.equal(rootEl.querySelector('[data-testid="snapshot-stat-mode"]')?.textContent, '读写模式：只读')
    assert.equal(rootEl.querySelector('[data-testid="snapshot-stat-storage"]')?.textContent, '存储类型：网络盘')

    // 降级回包未带 snapshotStats，仍保持持久化读数不丢失
    await React.act(async () => {
      listGate.resolve({
        ok: true,
        data: {
          cwd,
          backendId: 'github',
          passed: 1,
          total: 3,
          items: [
            { id: 'env:home', title: '主目录', status: 'done' },
            { id: 'gh:installed', title: 'gh 工具', status: 'pending', detail: '等待校验' },
            { id: 'gh:authed', title: '登录状态', status: 'fail', detail: 'Authorization: Bearer topsecretvalue99' },
          ],
        },
      })
      await flush()
    })
    assert.equal(rootEl.querySelector('[data-testid="snapshot-stat-bytes"]')?.textContent, '大小：2.0 KB')

    // 复制成功：仅 copied === true 时显示已复制成功态且不包含明文凭据
    const copyBtn = rootEl.querySelector('[data-testid="checks-copy-full-report-btn"]')
    assert.ok(copyBtn)
    assert.equal(copyBtn.textContent, '复制完整诊断摘要')
    await React.act(async () => { copyBtn.click(); await flush() })
    assert.equal(copied.length, 1)
    assert.ok(!copied[0].includes('topsecretvalue99'))
    assert.ok(copied[0].includes('2.0 KB') && copied[0].includes('GitHub (github)'))
    assert.equal(copyBtn.textContent, '已复制完整诊断摘要')
    assert.equal(rootEl.querySelector('[data-testid="checks-copy-full-report-status"]')?.getAttribute('role'), 'status')

    // 复制返回 false：绝不假报「已复制」
    copyBehavior = 'false'
    await React.act(async () => { copyBtn.click(); await flush() })
    assert.equal(copyBtn.textContent, '复制完整诊断摘要')
    assert.equal(rootEl.querySelector('[data-testid="checks-copy-full-report-status"]')?.getAttribute('role'), 'alert')
    assert.ok(toasts[toasts.length - 1]?.includes('复制失败'))

    // 复制抛异常：同样绝不假报成功
    copyBehavior = 'throw'
    await React.act(async () => { copyBtn.click(); await flush() })
    assert.equal(copyBtn.textContent, '复制完整诊断摘要')
    assert.equal(rootEl.querySelector('[data-testid="checks-copy-full-report-status"]')?.getAttribute('role'), 'alert')

    // 切仓后不串用旧工作区的 snapshotStats
    await renderChecks('/repo/s09-other-ws')
    assert.equal(rootEl.querySelector('[data-testid="checks-snapshot-stats"]'), null)
  })

  it('静态规范：checks 文件 ≤350 有效行、纯可剥离 TS、ChecksHealthBar 零裸色值', () => {
    const files = fsSync.readdirSync(CHECKS_DIR).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    for (const file of files) {
      const content = fsSync.readFileSync(path.join(CHECKS_DIR, file), 'utf8')
      const eff = content.split(/\r?\n/).filter((l) => {
        const t = l.trim()
        return t !== '' && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*')
      }).length
      assert.ok(eff <= 350, `${file} 有效行 ${eff} 超过 350`)
      assert.ok(!/\benum\s+[A-Z]/.test(content), `${file} 禁止使用 enum`)
      assert.ok(!/from\s+['"]node:/.test(content), `${file} 禁止导入 node:*`)
    }
    const barSrc = fsSync.readFileSync(path.join(CHECKS_DIR, 'ChecksHealthBar.tsx'), 'utf8')
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(barSrc), 'ChecksHealthBar 禁止裸十六进制色值')
    assert.ok(!/\brgba?\s*\(|\bhsla?\s*\(/i.test(barSrc), 'ChecksHealthBar 禁止裸 rgb/hsl 色值')
  })
})
