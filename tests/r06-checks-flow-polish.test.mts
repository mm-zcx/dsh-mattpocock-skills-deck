/**
 * tests/r06-checks-flow-polish.test.mts
 *
 * R06 环境检查与后端切换页签操作动线优化专项单测：
 *   1. 纯函数校验：凭证预览脱敏、来源兜底大白话、未初始化一步步引导、全量/单条重检播报；
 *   2. 静态规范检查：零 enum、零构造函数参数属性、零 node:* 导入、零裸定时器常量、全目录单文件 ≤350 有效行；
 *   3. React 19 真实渲染交互：
 *      - 失败项修复防连点（disabled + aria-busy + 明确文案）；
 *      - 全量与单条重检完成/失败 `aria-live` 反馈；
 *      - 错误原文折叠块（<details>）脱敏展示与一键复制结果提示（含失败提示）；
 *      - 未初始化工作区引导卡片与切换后端同步锁防重 + 状态反馈。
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
// 轻量零依赖 DOM 夹具（供 Node 24 下运行真实 React 19 createRoot + act）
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
const {
  formatDetectSource,
  redactCredentialPreview,
} = await import('../src/web/features/checks/checks-model.js')
const {
  buildChecksRunFeedback,
  buildOnboardingGuideSteps,
} = await import('../src/web/features/checks/checks-guidance.js')

const identityTr = (key: string) => key

describe('R06 环境检查与后端切换页签操作动线优化', () => {
  it('纯函数：凭证脱敏、来源兜底、未初始化一步步引导与重检结果播报', () => {
    const raw = 'Authorization: Bearer abcdefghijklmnop token=ghp_1234567890abcdef password=mysecret123 path=/repo/ok'
    const redacted = redactCredentialPreview(raw)
    assert.ok(!redacted.includes('abcdefghijklmnop'), 'Bearer 令牌必须脱敏')
    assert.ok(!redacted.includes('ghp_1234567890abcdef'), 'ghp 令牌必须脱敏')
    assert.ok(!redacted.includes('mysecret123'), 'password 值必须脱敏')
    assert.ok(redacted.includes('/repo/ok'), '普通路径不应被误脱敏')

    assert.equal(formatDetectSource('mystery_internal_src', identityTr, 'zh'), '其他来源')
    assert.equal(formatDetectSource('user', identityTr, 'zh'), '显式绑定')

    const unbound = buildOnboardingGuideSteps({
      activeBackendId: null,
      candidates: [{ id: 'markdown', label: '本地 Markdown', available: true, active: false, reason: '' }],
      steps: [],
      locale: 'zh',
    })
    assert.equal(unbound.length, 3)
    assert.equal(unbound[0].state, 'current')
    assert.ok(unbound[0].detail.includes('1 个可用选项'))

    const boundUninit = buildOnboardingGuideSteps({
      activeBackendId: 'markdown',
      candidates: [{ id: 'markdown', label: '本地 Markdown', available: true, active: true, reason: '' }],
      steps: [
        { id: 'gh:authed', title: '登录', status: 'fail', tone: 'fail', detail: '未登录', hint: '' },
        { id: 'tracker:initialized', title: '未初始化', status: 'fail', tone: 'fail', detail: '', hint: '' },
      ],
      locale: 'zh',
    })
    assert.equal(boundUninit.length, 3)
    assert.equal(boundUninit[0].state, 'done')
    assert.ok(boundUninit[1].title.includes('前置') || boundUninit[1].title.includes('前面'))

    const ready = buildOnboardingGuideSteps({
      activeBackendId: 'markdown',
      candidates: [{ id: 'markdown', label: '本地 Markdown', available: true, active: true, reason: '' }],
      steps: [{ id: 'tracker:initialized', title: '已初始化', status: 'done', tone: 'pass', detail: '', hint: '' }],
      locale: 'zh',
    })
    assert.deepEqual(ready, [])

    const singleFail = buildChecksRunFeedback({
      data: {
        cwd: '/ws',
        backendId: 'github',
        passed: 0,
        total: 1,
        items: [{ id: 'gh:authed', title: '登录 GitHub', status: 'fail', detail: 'token=ghp_1234567890abcdef invalid' }],
      },
      targetStep: { id: 'gh:authed', title: '登录 GitHub', status: 'fail', tone: 'fail', detail: 'old', hint: '' },
      locale: 'zh',
      tr: identityTr,
    })
    assert.equal(singleFail.feedback.tone, 'fail')
    assert.ok(!singleFail.feedback.text.includes('ghp_1234567890abcdef'), '单条重检播报也不应泄露令牌原文')
  })

  it('静态规范：checks 目录单文件 ≤350 有效行、零 enum/参数属性/node:* 导入/裸定时器常量', () => {
    const files = fsSync.readdirSync(CHECKS_DIR).filter((f) => f.endsWith('.ts') || f.endsWith('.tsx'))
    assert.ok(files.length >= 5)
    for (const file of files) {
      const content = fsSync.readFileSync(path.join(CHECKS_DIR, file), 'utf8')
      const eff = content.split(/\r?\n/).filter((l) => {
        const t = l.trim()
        return t !== '' && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*')
      }).length
      assert.ok(eff <= 350, `${file} 有效行 ${eff} 超过 350`)
      assert.ok(!/\benum\s+[A-Z]/.test(content), `${file} 不允许使用 enum`)
      assert.ok(!/constructor\s*\([^)]*\b(public|private|protected|readonly)\b/.test(content), `${file} 不允许使用参数属性`)
      assert.ok(!/from\s+['"]node:/.test(content), `${file} 不允许引入 node:*`)
      assert.ok(!/setTimeout\s*\([^,]+,\s*\d+/.test(content), `${file} 不允许手写 setTimeout 数字常量`)
    }
  })

  it('交互验收：防连点修复、单条/全量重检 aria-live、错误原文脱敏复制与失败提示、后端切换锁', async (t) => {
    const restore = installDom()
    const rootEl = document.createElement('div') as unknown as MiniElement
    document.body.appendChild(rootEl as unknown as Node)
    const root = ReactDOMClient.createRoot(rootEl as unknown as Element)
    t.after(async () => {
      await React.act(async () => { root.unmount() })
      restore()
    })

    const cwd = '/repo/r06-demo'
    const store = createClientStore({ initialTab: 'checks' })
    store.setActiveWorkspace(cwd, 'follow', 1)

    let selectCalls = 0
    let checksRunCalls = 0
    let deliverCalls = 0
    let nextCopyResult = true
    const copiedTexts: string[] = []
    const toasts: string[] = []

    const selectGate = deferred<{ ok: true; data: { cwd: string; backendId: string } }>()
    const fixGate = deferred<{ ok: true; via: 'agent' }>()
    const runGate1 = deferred<{ ok: true; data: { cwd: string; backendId: string; passed: number; total: number; items: Array<Record<string, unknown>> } }>()

    let detectBackendId: string | null = null
    let detectSource = 'unset'
    let failNextRun = false

    const api = {
      getSwitchEpoch: () => 1,
      call: async (route: string) => {
        if (route === '/api/v1/workspace.detect') {
          return {
            ok: true as const,
            data: {
              cwd,
              backendId: detectBackendId,
              source: detectSource,
              candidates: [
                { id: 'markdown', available: true },
                { id: 'github', available: true },
                { id: 'gitlab', available: false, reason: '未检测到 GitLab 远端' },
              ],
            },
          }
        }
        if (route === '/api/v1/checks.list') {
          return {
            ok: true as const,
            data: {
              cwd,
              backendId: detectBackendId,
              passed: 0,
              total: 2,
              items: [
                { id: 'gh:authed', title: '登录 GitHub', status: 'fail', detail: 'Bearer secret_token_123456 failed' },
                { id: 'tracker:initialized', title: '工作区未初始化', status: 'fail', detail: '缺少配置文件' },
              ],
            },
          }
        }
        if (route === '/api/v1/workspace.selectBackend') {
          selectCalls += 1
          const res = await selectGate.promise
          detectBackendId = res.data.backendId
          detectSource = 'explicit'
          return res
        }
        if (route === '/api/v1/checks.run') {
          checksRunCalls += 1
          if (checksRunCalls === 1) return runGate1.promise
          if (failNextRun) {
            return { ok: false as const, error: { code: 'timeout' as const, message: '检查超时' } }
          }
          return {
            ok: true as const,
            data: {
              cwd,
              backendId: detectBackendId,
              passed: 2,
              total: 2,
              items: [
                { id: 'gh:authed', title: '登录 GitHub', status: 'done' },
                { id: 'tracker:initialized', title: '工作区已初始化', status: 'done' },
              ],
            },
          }
        }
        return { ok: false as const, error: { code: 'internal' as const, message: 'unexpected route' } }
      },
    }

    await React.act(async () => {
      root.render(
        React.createElement(ChecksFeature, {
          store,
          api: api as unknown as Parameters<typeof ChecksFeature>[0]['api'],
          host: { copyText: async (text: string) => { copiedTexts.push(text); return nextCopyResult } } as unknown as Parameters<typeof ChecksFeature>[0]['host'],
          sync: { refreshCurrent: async () => {} } as unknown as Parameters<typeof ChecksFeature>[0]['sync'],
          locale: 'zh',
          tr: identityTr,
          renderPrompt: () => '',
          activeCwd: cwd,
          isNarrow: false,
          flashToast: (m: string) => { toasts.push(m) },
          deliverPrompt: async () => {
            deliverCalls += 1
            return fixGate.promise
          },
          openTab: () => {},
        }),
      )
      await flush()
    })

    // 1) 未绑定工作区显示一步步引导卡片
    assert.ok(rootEl.querySelector('[data-testid="backend-onboarding-guide"]'), '未绑定后端时应渲染引导卡片')
    assert.ok(rootEl.querySelector('[data-testid="backend-guide-step-1"]'))
    assert.ok(rootEl.querySelector('[data-testid="backend-switch-note"]'))

    // 2) 切换后端同步锁防重与 aria-busy
    const mdCard = rootEl.querySelector('[data-testid="backend-card-markdown"]')
    const ghCard = rootEl.querySelector('[data-testid="backend-card-github"]')
    assert.ok(mdCard && ghCard)
    await React.act(async () => {
      mdCard.click()
      ghCard.click()
      mdCard.click()
    })
    assert.equal(selectCalls, 1, '挂起期间快速连点只允许发 1 次切换请求')
    assert.equal(mdCard.getAttribute('aria-busy'), 'true')
    assert.ok(mdCard.hasAttribute('disabled'))
    assert.ok(ghCard.hasAttribute('disabled'))
    assert.ok(mdCard.textContent.includes('切换中'))

    await React.act(async () => {
      selectGate.resolve({ ok: true, data: { cwd, backendId: 'markdown' } })
      await flush()
    })
    const backendBanner = rootEl.querySelector('[data-testid="backend-feedback-banner"]')
    assert.ok(backendBanner && backendBanner.getAttribute('aria-live') === 'polite')
    assert.ok(backendBanner.textContent.includes('旧数据已保留'))

    // 3) 错误原文折叠块（<details>）默认收起且一键复制脱敏内容 + 成功/失败提示
    const rawDetails = rootEl.querySelector('[data-testid="check-step-error-details-gh:authed"]')
    assert.ok(rawDetails && rawDetails.tagName === 'DETAILS')
    assert.equal(rawDetails.hasAttribute('open'), false)
    const rawPre = rootEl.querySelector('[data-testid="check-step-error-pre-gh:authed"]')
    assert.ok(rawPre && !rawPre.textContent.includes('secret_token_123456'))

    const copyRawBtn = rootEl.querySelector('[data-testid="check-step-copy-raw-gh:authed"]')
    assert.ok(copyRawBtn)
    await React.act(async () => {
      copyRawBtn.click()
      await flush()
    })
    assert.equal(copiedTexts.length, 1)
    assert.ok(!copiedTexts[0].includes('secret_token_123456'))
    assert.ok(rootEl.querySelector('[data-testid="check-step-raw-copy-status-gh:authed"]')?.textContent.includes('已复制错误原文'))

    nextCopyResult = false
    await React.act(async () => {
      copyRawBtn.click()
      await flush()
    })
    assert.ok(rootEl.querySelector('[data-testid="check-step-raw-copy-status-gh:authed"]')?.textContent.includes('复制失败'))

    // 4) 失败项修复动作防连点：disabled + aria-busy + 明确文案
    const fixBtn1 = rootEl.querySelector('[data-testid="check-step-fix-gh:authed"]')
    const fixBtn2 = rootEl.querySelector('[data-testid="check-step-fix-tracker:initialized"]')
    assert.ok(fixBtn1 && fixBtn2)
    await React.act(async () => {
      fixBtn1.click()
      fixBtn2.click()
    })
    assert.equal(deliverCalls, 1, '修复请求挂起期间双击只投递一次')
    assert.equal(fixBtn1.getAttribute('aria-busy'), 'true')
    assert.ok(fixBtn1.hasAttribute('disabled'))
    assert.ok(fixBtn2.hasAttribute('disabled'))
    assert.ok(fixBtn1.textContent.includes('正在提交修复'))
    assert.ok(!fixBtn2.textContent.includes('正在提交修复'), '非当前修复项只禁用不冒充提交中')

    await React.act(async () => {
      fixGate.resolve({ ok: true, via: 'agent' })
      await flush()
    })

    // 5) 单条重检防连点 + 完成后 aria-live 播报
    const stepRecheck = rootEl.querySelector('[data-testid="check-step-recheck-gh:authed"]')
    const allRecheck = rootEl.querySelector('[data-testid="checks-recheck-btn"]')
    assert.ok(stepRecheck && allRecheck)
    await React.act(async () => {
      stepRecheck.click()
      allRecheck.click()
    })
    assert.equal(checksRunCalls, 1)
    assert.equal(stepRecheck.getAttribute('aria-busy'), 'true')
    assert.ok(allRecheck.hasAttribute('disabled'))

    await React.act(async () => {
      runGate1.resolve({
        ok: true,
        data: {
          cwd,
          backendId: 'markdown',
          passed: 1,
          total: 2,
          items: [
            { id: 'gh:authed', title: '登录 GitHub', status: 'done' },
            { id: 'tracker:initialized', title: '工作区未初始化', status: 'fail', detail: '缺少配置文件' },
          ],
        },
      })
      await flush()
    })
    const checksBanner = rootEl.querySelector('[data-testid="checks-feedback-banner"]')
    assert.ok(checksBanner && checksBanner.getAttribute('aria-live') === 'polite')
    assert.ok(checksBanner.textContent.includes('已通过检查'))

    // 6) 全量重检失败时明确展示 alert
    failNextRun = true
    await React.act(async () => {
      allRecheck.click()
      await flush()
    })
    assert.ok(rootEl.querySelector('[data-testid="checks-error-banner"]')?.textContent.includes('检查超时'))

    // 7) 全量重检全部通过后播报「全部 2 项已通过」
    failNextRun = false
    await React.act(async () => {
      allRecheck.click()
      await flush()
    })
    assert.ok(rootEl.querySelector('[data-testid="checks-feedback-banner"]')?.textContent.includes('全部 2 项已通过'))
    assert.ok(toasts.length > 0)
  })
})
