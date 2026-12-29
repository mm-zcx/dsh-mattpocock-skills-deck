/**
 * tests/r13-a11y-keyboard-flows.test.mts
 *
 * Wave 4 R13 无障碍、键盘操作与微交互收口专项验证：
 *   1. ChecksData.snapshotStats 在检查页的完整展示、字段缺省省略、未知存储类型人话兜底、空对象/缺失隐藏与切仓清理；
 *   2. BackendSelectorSection 切换后端期间保留 `backend-switch-note` 占位（visibility: hidden + aria-hidden），消除垂直跳动；
 *   3. CheckStepCard 为重复按钮补齐含步骤标题的 aria-label；
 *   4. suggest-bubble `setStatus` 已移出 `setActiveIdx` state updater，且卡片补齐 `role="region"`；
 *   5. board / map-v2 / settings / skills 表单关联（aria-label / aria-describedby）、分组语义、aria-pressed、aria-busy 与 aria-expanded 契约，并确认 BoardList 行内边框变量未被破坏。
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
  get lastChild(): MiniNode | null { return this.childNodes[this.childNodes.length - 1] ?? null }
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

const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)) }
function deferred<T>() {
  let resolve!: (val: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}
const readRepo = (rel: string) => fsSync.readFileSync(path.join(REPO_ROOT, rel), 'utf8')

const React = (await import('react')).default as typeof import('react')
const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
const { createClientStore } = await import('../src/web/state/store.js')
const { ChecksFeature } = await import('../src/web/features/checks/index.js')
const identityTr = (key: string) => key

describe('R13 无障碍、键盘操作与微交互收口', () => {
  it('检查页：snapshotStats 全量/缺省/未知兜底展示、BackendSelectorSection 切换零跳动占位、CheckStepCard aria-label', async (t) => {
    const restore = installDom()
    const rootEl = document.createElement('div') as unknown as MiniElement
    document.body.appendChild(rootEl as unknown as Node)
    const root = ReactDOMClient.createRoot(rootEl as unknown as Element)
    t.after(async () => {
      await React.act(async () => { root.unmount() })
      restore()
    })

    const store = createClientStore({ initialTab: 'checks' })
    let currentCwd = '/repo/r13-full'
    store.setActiveWorkspace(currentCwd, 'follow', 1)
    let nextStats: Record<string, unknown> | undefined = {
      bytes: 2048,
      issueRows: 12,
      mode: 'writable',
      storageKind: 'local',
    }
    const selectGate = deferred<{ ok: true; data: { cwd: string; backendId: string } }>()

    const api = {
      getSwitchEpoch: () => 1,
      call: async (route: string) => {
        if (route === '/api/v1/workspace.detect') {
          return {
            ok: true as const,
            data: {
              cwd: currentCwd,
              backendId: 'markdown',
              source: 'auto',
              candidates: [
                { id: 'markdown', available: true },
                { id: 'github', available: true },
              ],
            },
          }
        }
        if (route === '/api/v1/checks.list' || route === '/api/v1/checks.run') {
          return {
            ok: true as const,
            data: {
              cwd: currentCwd,
              backendId: 'markdown',
              passed: 0,
              total: 1,
              items: [{ id: 'gh:authed', title: '登录状态检查', status: 'fail', detail: '未登录' }],
              ...(nextStats ? { snapshotStats: nextStats } : {}),
            },
          }
        }
        if (route === '/api/v1/workspace.selectBackend') return selectGate.promise
        return { ok: false as const, error: { code: 'internal' as const, message: 'unexpected' } }
      },
    }

    const renderChecks = async (cwd: string) => {
      await React.act(async () => {
        root.render(
          React.createElement(ChecksFeature, {
            store,
            api: api as unknown as Parameters<typeof ChecksFeature>[0]['api'],
            host: { copyText: async () => true } as unknown as Parameters<typeof ChecksFeature>[0]['host'],
            sync: { refreshCurrent: async () => {} } as unknown as Parameters<typeof ChecksFeature>[0]['sync'],
            locale: 'zh',
            tr: identityTr,
            renderPrompt: () => '',
            activeCwd: cwd,
            isNarrow: false,
            flashToast: () => {},
            deliverPrompt: async () => ({ ok: true as const, via: 'agent' as const }),
            openTab: () => {},
          }),
        )
        await flush()
      })
    }

    // 1) 全量 snapshotStats 人话中文展示（零裸英文枚举）
    await renderChecks(currentCwd)
    const statsBox = rootEl.querySelector('[data-testid="checks-snapshot-stats"]')
    assert.ok(statsBox, '存在 snapshotStats 时应渲染本地快照状态区')
    assert.equal(statsBox.getAttribute('aria-label'), '本地快照状态')
    assert.equal(statsBox.querySelector('[data-testid="snapshot-stat-bytes"]')?.textContent, '大小：2.0 KB')
    assert.equal(statsBox.querySelector('[data-testid="snapshot-stat-rows"]')?.textContent, '任务数：12 条')
    assert.equal(statsBox.querySelector('[data-testid="snapshot-stat-mode"]')?.textContent, '读写模式：可读写')
    assert.equal(statsBox.querySelector('[data-testid="snapshot-stat-storage"]')?.textContent, '存储类型：本地磁盘')
    assert.ok(!/writable|readonly|local|network/i.test(statsBox.textContent), '中文界面不得暴露英文枚举词')

    // 2) CheckStepCard 重复操作按钮带含步骤标题的 aria-label
    assert.equal(rootEl.querySelector('[data-testid="check-step-recheck-gh:authed"]')?.getAttribute('aria-label'), '重检「登录状态检查」')
    assert.equal(rootEl.querySelector('[data-testid="check-step-copy-gh:authed"]')?.getAttribute('aria-label'), '复制「登录状态检查」的诊断信息')
    assert.equal(rootEl.querySelector('[data-testid="check-step-fix-gh:authed"]')?.getAttribute('aria-label'), '修复「登录状态检查」')
    assert.equal(rootEl.querySelector('[data-testid="check-step-copy-raw-gh:authed"]')?.getAttribute('aria-label'), '复制「登录状态检查」的错误原文')

    // 3) BackendSelectorSection 切换期间保留 note 占位防止垂直抖动
    const listGroup = rootEl.querySelector('[data-testid="backend-candidates-list"]')
    assert.equal(listGroup?.getAttribute('role'), 'group')
    const ghCard = rootEl.querySelector('[data-testid="backend-card-github"]')
    assert.ok(ghCard)
    await React.act(async () => { ghCard.click() })
    const noteDuringSwitch = rootEl.querySelector('[data-testid="backend-switch-note"]')
    assert.ok(noteDuringSwitch, '切换期间 backend-switch-note 必须保留占位节点，禁止卸载引发垂直跳动')
    assert.equal(noteDuringSwitch.getAttribute('data-switching'), 'true')
    assert.equal(noteDuringSwitch.getAttribute('aria-hidden'), 'true')
    assert.equal(noteDuringSwitch.style.visibility, 'hidden')

    await React.act(async () => {
      selectGate.resolve({ ok: true, data: { cwd: currentCwd, backendId: 'github' } })
      await flush()
    })

    // 4) 部分字段与未知存储类型优雅兜底
    currentCwd = '/repo/r13-partial'
    nextStats = { bytes: 512, mode: 'readonly', storageKind: 'custom-weird-fs' }
    await renderChecks(currentCwd)
    const partialBox = rootEl.querySelector('[data-testid="checks-snapshot-stats"]')
    assert.ok(partialBox)
    assert.equal(partialBox.querySelector('[data-testid="snapshot-stat-bytes"]')?.textContent, '大小：512 字节')
    assert.equal(partialBox.querySelector('[data-testid="snapshot-stat-rows"]'), null, '缺省任务数应省略')
    assert.equal(partialBox.querySelector('[data-testid="snapshot-stat-mode"]')?.textContent, '读写模式：只读')
    assert.equal(partialBox.querySelector('[data-testid="snapshot-stat-storage"]')?.textContent, '存储类型：其他存储')
    assert.ok(!partialBox.textContent.includes('custom-weird-fs'), '未知存储类型不得裸露原始字符串')

    // 5) snapshotStats 缺失或为空对象时隐藏区块
    currentCwd = '/repo/r13-empty'
    nextStats = undefined
    await renderChecks(currentCwd)
    assert.equal(rootEl.querySelector('[data-testid="checks-snapshot-stats"]'), null)
    currentCwd = '/repo/r13-blank-obj'
    nextStats = {}
    await renderChecks(currentCwd)
    assert.equal(rootEl.querySelector('[data-testid="checks-snapshot-stats"]'), null)
  })

  it('suggest-bubble：setStatus 已移出 setActiveIdx updater 且卡片具备 region 语义', () => {
    const src = readRepo('src/web/inline/suggest-bubble/index.tsx')
    const selectMatch = src.match(/const selectIndex\s*=\s*\([^)]*\)\s*=>\s*\{([\s\S]*?)\n  \}/)
    assert.ok(selectMatch, '应存在 selectIndex 函数')
    const body = selectMatch[1]
    assert.equal(/setActiveIdx\s*\(\s*\([^)]*\)\s*=>/.test(body), false, 'selectIndex 不得在 setActiveIdx updater 内触发 setStatus 副作用')
    assert.ok(body.includes('setStatus(') && body.includes('setActiveIdx(nextIdx)'), '应先判断是否变更再独立调用 setStatus 与 setActiveIdx')
    assert.ok(src.includes('className="ag-sug-card" role="region" aria-label='), '建议详情卡片应具备 role="region"')
    for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End']) {
      assert.ok(src.includes(`'${key}'`), `suggest-bubble 应支持键盘键 ${key}`)
    }
  })

  it('全量 ARIA / 键盘契约与 BoardList 行内边框变量保持', () => {
    const boardFilters = readRepo('src/web/features/board/BoardFilters.tsx')
    assert.ok(boardFilters.includes('aria-busy={refreshing || undefined}'))
    assert.ok(boardFilters.includes('data-testid="board-quick-filters"') && boardFilters.includes("role=\"group\""))
    assert.ok(boardFilters.includes('aria-label={locale === \'zh\' ? \'快捷筛选\' : \'Quick filters\'}'))
    assert.ok(boardFilters.includes('aria-label={locale === \'zh\' ? \'标签筛选\' : \'Label filters\'}'))

    const boardList = readRepo('src/web/features/board/BoardList.tsx')
    assert.ok(boardList.includes('var(--ms-map-purple)'), 'BoardList 必须保留探索地图紫色边框变量')
    assert.ok(boardList.includes('var(--ms-spec-blue)'), 'BoardList 必须保留规格容器蓝色边框变量')

    const createForm = readRepo('src/web/features/board/CreateTicketForm.tsx')
    assert.ok(createForm.includes('aria-label={locale === \'zh\' ? \'可选标签\' : \'Optional labels\'}'))
    assert.ok(createForm.includes("aria-describedby={ignoredReservedLabels.length > 0 ? 'ms-create-labels-warning' : undefined}"))
    assert.ok(createForm.includes('id="ms-create-labels-warning"'))
    assert.ok(createForm.includes("aria-label={tr(scopeKind === 'feature' ? 'create.scopeFeature' : 'create.scopeEffort')}"))

    const comments = readRepo('src/web/features/board/TicketComments.tsx')
    assert.ok(comments.includes("aria-label={locale === 'zh' ? '评论内容' : 'Comment'}"))

    const detailLabels = readRepo('src/web/features/board/TicketDetailLabels.tsx')
    assert.ok(detailLabels.includes("aria-label={locale === 'zh' ? '分诊状态切换' : 'Triage state'}"))
    assert.ok(detailLabels.includes('aria-pressed={active}'))
    assert.ok(detailLabels.includes("aria-label={tr('detail.addLabelPlaceholder')}"))

    const colorRow = readRepo('src/web/features/board/LabelColorRow.tsx')
    assert.ok(colorRow.includes('aria-describedby={invalid ? errorId : undefined}'))
    assert.ok(colorRow.includes('id={errorId}'))

    const mapDrawer = readRepo('src/web/features/map-v2/MapTicketDetailDrawer.tsx')
    assert.ok(mapDrawer.includes("aria-label={locale === 'zh' ? '阶段与分诊状态切换' : 'Stage and triage state'}"))
    assert.ok(mapDrawer.includes("aria-describedby={labelError ? 'map-v2-detail-label-error' : undefined}"))
    assert.ok(mapDrawer.includes("aria-describedby={commentError ? 'map-v2-detail-comment-error' : undefined}"))

    const tplCard = readRepo('src/web/features/settings/TemplateItemCard.tsx')
    assert.ok(tplCard.includes('aria-expanded={isEditing}'))
    assert.ok(tplCard.includes('aria-describedby={errorMessage ? errorId : undefined}'))

    const skillsList = readRepo('src/web/features/skills/SkillsList.tsx')
    assert.ok(skillsList.includes('`查看技能 /${item.name} 详情`'))
    assert.ok(skillsList.includes('`发送技能 /${item.name}`'))
  })
})
