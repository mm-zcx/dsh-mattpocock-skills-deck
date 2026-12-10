/**
 * tests/shell-start-conversation-target-project.test.mts
 *
 * Wave 3 / Map `sidecar-ux-polish` 缺陷票 #03 端到端回归测试：
 *   1. hooks/sync-workspace.mjs 写入 ANTIGRAVITY_PROJECT_ID 到 byConversation 与 byWorkspace（多工作区互不覆盖、空值不冲旧值）；
 *   2. POST /api/v1/shell.startConversation 命中 byWorkspace 缓存，以目标 projectId + title 调用 CreateConversation；
 *   3. 未命中 byWorkspace 时按目标 cwd 匹配 byConversation 调 GetConversation 反查 projectId，回写 byWorkspace 后建新会话；
 *   4. 目标目录无任何历史映射时返回 workspace_not_found（detail.reason = 'project_id_not_found'），绝不误发其他项目 projectId；
 *   5. 前端 AppShell 在跨项目（hostCwd=mattpocock-skills-deck, activeCwd=WeiShu_main）点【新会话】：
 *      - 成功分支调用 /api/v1/shell.startConversation + host.openConversation，绝不调用 host.startConversation；
 *      - project_id_not_found 失败分支复制提示词并提示防串台，绝不回退到 host.startConversation；
 *      - 同项目未配置会话服务（runtime_unavailable）时安全回退 host.startConversation。
 */

import * as assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import { registerHooks } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as esbuild from 'esbuild'

import { createSidecarAssembly } from '../src/server/assembly.js'
import { createWebRouteHandler } from '../src/server/http/web-routes.js'
import { createSidecarServices } from '../src/server/services/index.js'
import { WEB_ROUTES } from '../src/shared/api-contract/index.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOOK_SCRIPT = path.join(REPO_ROOT, 'hooks', 'sync-workspace.mjs')
const WEB_TOKEN = 'test-shell-start-conv-token'

// 注册测试内 .tsx 即时转译钩子，使 Node 24 可直接运行 React 19 AppShell.tsx
let tsxHookRegistered = false
if (!tsxHookRegistered) {
  tsxHookRegistered = true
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
          // 忽略非 file: 上下文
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
}

// ---------------------------------------------------------------------------
// 轻量零依赖 DOM 夹具（仅供本测试渲染真实 React 19 AppShell）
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

  get cssText(): string {
    return Array.from(this.props.entries()).map(([k, v]) => `${k}: ${v};`).join(' ')
  }

  set cssText(_v: string) {}
  setProperty(name: string, val: string | null): void {
    if (!val) this.props.delete(name)
    else this.props.set(name, val)
  }
  getPropertyValue(name: string): string {
    return this.props.get(name) ?? ''
  }
  removeProperty(name: string): string {
    const prev = this.props.get(name) ?? ''
    this.props.delete(name)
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

class MiniNode {
  readonly nodeType: number
  readonly ownerDocument: MiniDocument
  parentNode: MiniNode | null = null
  childNodes: MiniNode[] = []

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
      const items = [...child.childNodes]
      for (const item of items) this.insertBefore(item, ref)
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
  private readonly listeners = new Map<string, Set<(ev: MiniEvent) => void>>()
  id = ''
  className = ''
  disabled = false
  type = ''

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
  }
  getAttribute(name: string): string | null {
    if (name === 'id' && this.id) return this.id
    if (name === 'class' && this.className) return this.className
    return this.attributes.get(name) ?? null
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name)
    if (name === 'id') this.id = ''
    else if (name === 'class') this.className = ''
  }
  hasAttribute(name: string): boolean { return this.attributes.has(name) }
  addEventListener(type: string, fn: (ev: MiniEvent) => void): void {
    let set = this.listeners.get(type)
    if (!set) { set = new Set(); this.listeners.set(type, set) }
    set.add(fn)
  }
  removeEventListener(type: string, fn: (ev: MiniEvent) => void): void { this.listeners.get(type)?.delete(fn) }
  dispatchEvent(ev: MiniEvent): boolean {
    ev.target = this
    const chain: MiniNode[] = []
    let cur: MiniNode | null = this
    while (cur) { chain.push(cur); cur = cur.parentNode }
    for (const node of chain) {
      if (node instanceof MiniElement) {
        ev.currentTarget = node
        for (const fn of Array.from(node.listeners.get(ev.type) ?? [])) {
          fn.call(node, ev)
          if (ev.immediateStopped) break
        }
      }
      if (!ev.bubbles || ev.propagationStopped) break
    }
    return !ev.defaultPrevented
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = []
    const match = (el: MiniElement): boolean => {
      const mAttr = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/)
      if (mAttr) return el.getAttribute(mAttr[1]) === mAttr[2]
      return false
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
  getBoundingClientRect() { return { x: 0, y: 0, width: 400, height: 700, top: 0, left: 0, right: 400, bottom: 700 } }
  focus(): void {}
}

class MiniInputElement extends MiniElement {
  private _val = ''
  oninput: unknown = null
  onchange: unknown = null
  get value(): string { return this._val }
  set value(v: string) { this._val = String(v ?? '') }
}

class MiniSelectElement extends MiniElement {
  private _val = ''
  onchange: unknown = null
  get value(): string { return this._val }
  set value(v: string) { this._val = String(v ?? '') }
  get options(): MiniOptionElement[] {
    return this.childNodes.filter((c): c is MiniOptionElement => c instanceof MiniOptionElement)
  }
}

class MiniOptionElement extends MiniElement {
  selected = false
  defaultSelected = false
  value = ''
}

class MiniHTMLIFrameElement extends MiniElement {}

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
    if (t === 'iframe') return new MiniHTMLIFrameElement(t, this)
    return new MiniElement(t, this)
  }
  createElementNS(_ns: string, tag: string): MiniElement { return this.createElement(tag) }
  createTextNode(text: string): MiniText { return new MiniText(text, this) }
  createComment(text: string): MiniComment { return new MiniComment(text, this) }
  createDocumentFragment(): MiniFragment { return new MiniFragment(this) }
  addEventListener(): void {}
  removeEventListener(): void {}
  querySelector(selector: string): MiniElement | null { return this.documentElement.querySelector(selector) }
  querySelectorAll(selector: string): MiniElement[] { return this.documentElement.querySelectorAll(selector) }
}

class MiniWindow {
  readonly document: MiniDocument
  innerWidth = 420
  innerHeight = 760
  Node = MiniNode
  Element = MiniElement
  HTMLElement = MiniElement
  SVGElement = MiniElement
  HTMLIFrameElement = MiniHTMLIFrameElement
  HTMLInputElement = MiniInputElement
  HTMLTextAreaElement = MiniInputElement
  HTMLSelectElement = MiniSelectElement
  HTMLOptionElement = MiniOptionElement
  DocumentFragment = MiniFragment
  Text = MiniText
  Comment = MiniComment
  Event = MiniEvent
  MutationObserver = MiniMutationObserver
  ResizeObserver = MiniResizeObserver
  constructor() {
    this.document = new MiniDocument(this)
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  getComputedStyle() { return { backgroundColor: '#ffffff', color: '#111111' } }
}

class MiniMutationObserver {
  observe(): void {}
  disconnect(): void {}
}

class MiniResizeObserver {
  observe(): void {}
  disconnect(): void {}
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
  setGlobal('SVGElement', MiniElement)
  setGlobal('HTMLIFrameElement', MiniHTMLIFrameElement)
  setGlobal('HTMLInputElement', MiniInputElement)
  setGlobal('HTMLTextAreaElement', MiniInputElement)
  setGlobal('HTMLSelectElement', MiniSelectElement)
  setGlobal('HTMLOptionElement', MiniOptionElement)
  setGlobal('Event', MiniEvent)
  setGlobal('MutationObserver', MiniMutationObserver)
  setGlobal('ResizeObserver', MiniResizeObserver)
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
  for (let i = 0; i < n; i += 1) {
    await new Promise((r) => setTimeout(r, 0))
  }
}

describe('Wave 3 缺陷票 #03：跨项目新会话精确路由到目标项目，严禁串台到旧项目', () => {
  it('1. hooks/sync-workspace.mjs 将 ANTIGRAVITY_PROJECT_ID / payload.projectId 写入 byConversation 与 byWorkspace 且多工作区互不覆盖', async (t) => {
    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-03-hook-'))
    t.after(async () => {
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    })

    const dataDir = path.join(tmpRoot, 'plugin-data')
    const projMsd = path.join(tmpRoot, 'mattpocock-skills-deck')
    const projWeiShu = path.join(tmpRoot, 'WeiShu_main')
    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(projMsd, { recursive: true })
    await fsp.mkdir(projWeiShu, { recursive: true })

    const runHook = (payload: Record<string, unknown>, extraEnv: Record<string, string | undefined> = {}) => {
      const env: Record<string, string | undefined> = { ...process.env, PLUGIN_DATA: dataDir }
      delete env.ANTIGRAVITY_PROJECT_ID
      Object.assign(env, extraEnv)
      const res = spawnSync(process.execPath, [HOOK_SCRIPT], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
        env,
        windowsHide: true,
      })
      assert.equal(res.status, 0, `hook 执行失败: ${res.stderr}`)
      return JSON.parse(res.stdout.trim()) as Record<string, unknown>
    }

    // 1a. 通过环境变量 ANTIGRAVITY_PROJECT_ID 写入 mattpocock-skills-deck
    runHook(
      {
        hookEventName: 'SessionStart',
        conversationId: 'conv-msd',
        cwd: projMsd,
        workspacePaths: [projMsd],
      },
      { ANTIGRAVITY_PROJECT_ID: '  proj-id-msd  ' },
    )

    // 1b. 通过 payload.projectId 写入 WeiShu_main（不覆盖 mattpocock-skills-deck）
    runHook({
      hookEventName: 'PreInvocation',
      invocationNum: 0,
      conversationId: 'conv-weishu',
      cwd: projWeiShu,
      workspacePaths: [projWeiShu],
      projectId: 'proj-id-weishu',
    })

    // 1c. 再次触发 conv-msd 且不带 projectId 时，已有 projectId 不被空值冲掉，且 byWorkspace 保留双项目
    runHook({
      hookEventName: 'SessionStart',
      conversationId: 'conv-msd',
      cwd: projMsd,
      workspacePaths: [projMsd],
    })

    const statePath = path.join(dataDir, 'host-workspace.json')
    const written = JSON.parse(await fsp.readFile(statePath, 'utf8')) as {
      byConversation: Record<string, { cwd: string; projectId?: string }>
      byWorkspace: Record<string, { cwd: string; projectId: string; conversationId: string; updatedAt: number }>
    }

    assert.equal(written.byConversation['conv-msd']?.projectId, 'proj-id-msd')
    assert.equal(written.byConversation['conv-weishu']?.projectId, 'proj-id-weishu')

    const keyMsd = process.platform === 'win32' ? path.resolve(projMsd).toLowerCase() : path.resolve(projMsd)
    const keyWeiShu = process.platform === 'win32' ? path.resolve(projWeiShu).toLowerCase() : path.resolve(projWeiShu)
    assert.equal(written.byWorkspace[keyMsd]?.projectId, 'proj-id-msd')
    assert.equal(written.byWorkspace[keyMsd]?.conversationId, 'conv-msd')
    assert.equal(written.byWorkspace[keyWeiShu]?.projectId, 'proj-id-weishu')
    assert.equal(written.byWorkspace[keyWeiShu]?.conversationId, 'conv-weishu')

    // 1d. 超过 60 条时仅保留最近 60 条 byWorkspace
    const manyExisting: Record<string, { cwd: string; projectId: string; conversationId: string; updatedAt: number }> = {}
    for (let i = 1; i <= 62; i += 1) {
      const k = `/fake/ws-${i}`
      manyExisting[k] = { cwd: k, projectId: `p-${i}`, conversationId: `c-${i}`, updatedAt: i }
    }
    const existingObj = JSON.parse(await fsp.readFile(statePath, 'utf8')) as Record<string, unknown>
    existingObj.byWorkspace = manyExisting
    await fsp.writeFile(statePath, JSON.stringify(existingObj, null, 2), 'utf8')
    runHook({
      hookEventName: 'SessionStart',
      conversationId: 'conv-msd',
      cwd: projMsd,
      workspacePaths: [projMsd],
      projectId: 'proj-id-msd',
    })
    const trimmed = JSON.parse(await fsp.readFile(statePath, 'utf8')) as {
      byWorkspace: Record<string, unknown>
    }
    assert.equal(Object.keys(trimmed.byWorkspace).length, 60)
    assert.equal(Boolean(trimmed.byWorkspace['/fake/ws-1']), false)
    assert.equal(Boolean(trimmed.byWorkspace[keyMsd]), true)
  })

  it('2-4. /api/v1/shell.startConversation 命中 byWorkspace、反查 GetConversation 并回写、无映射拒绝且不泄 CSRF', async (t) => {
    assert.equal(WEB_ROUTES.shellStartConversation.path, '/api/v1/shell.startConversation')
    assert.equal(WEB_ROUTES.shellStartConversation.method, 'POST')

    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-03-srv-'))
    const dataDir = path.join(tmpRoot, 'plugin-data')
    const homeDir = path.join(tmpRoot, 'home')
    const pluginRoot = path.join(tmpRoot, 'plugin-root')
    const dirMsd = path.join(tmpRoot, 'mattpocock-skills-deck')
    const dirWeiShu = path.join(tmpRoot, 'WeiShu_main')
    const dirUnmapped = path.join(tmpRoot, 'unmapped-proj')

    await fsp.mkdir(dataDir, { recursive: true })
    await fsp.mkdir(homeDir, { recursive: true })
    await fsp.mkdir(path.join(pluginRoot, 'skills', 'wayfinder'), { recursive: true })
    await fsp.writeFile(path.join(pluginRoot, 'skills', 'wayfinder', 'SKILL.md'), '# wayfinder\n', 'utf8')
    await fsp.mkdir(dirMsd, { recursive: true })
    await fsp.mkdir(dirWeiShu, { recursive: true })
    await fsp.mkdir(dirUnmapped, { recursive: true })

    const secretCsrf = 'super-secret-csrf-token-never-leak-xyz'
    const rpcCalls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = []
    let nextCreatedSeq = 0

    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : String(input)
      const headersObj: Record<string, string> = {}
      const rawHeaders = new Headers(init?.headers || {})
      rawHeaders.forEach((v, k) => { headersObj[k.toLowerCase()] = v })
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
      rpcCalls.push({ url, headers: headersObj, body })

      if (url.endsWith('/product.v1.ConversationService/GetConversation')) {
        if (body.conversationId === 'conv-weishu-latest') {
          return new Response(
            JSON.stringify({
              conversation: {
                id: 'conv-weishu-latest',
                metadata: { project_id: 'proj-weishu-from-rpc' },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
        return new Response(JSON.stringify({}), { status: 404, headers: { 'Content-Type': 'application/json' } })
      }

      if (url.endsWith('/product.v1.ConversationService/CreateConversation')) {
        nextCreatedSeq += 1
        return new Response(
          JSON.stringify({
            conversation: { id: `new-conv-${nextCreatedSeq}` },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      return new Response('unexpected url', { status: 500 })
    }

    const assembly = await createSidecarAssembly({
      pluginRoot,
      dataDir,
      homeDir,
      pluginVersion: '2.0.0-test',
      stderrWrite: () => {},
    })
    const services = createSidecarServices(assembly, {
      shell: {
        fetchImpl: mockFetch,
        env: {
          ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:45678',
          ANTIGRAVITY_CSRF_TOKEN: secretCsrf,
        },
      },
    })
    const handleWeb = createWebRouteHandler(services, { webToken: WEB_TOKEN })
    const server = http.createServer(async (req, res) => {
      if (await handleWeb(req, res)) return
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}`

    t.after(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await assembly.dispose()
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    })

    const postStart = async (payload: Record<string, unknown>) => {
      const resp = await globalThis.fetch(`${baseUrl}/api/v1/shell.startConversation`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Sidecar-Token': WEB_TOKEN,
        },
        body: JSON.stringify(payload),
      })
      const json = (await resp.json()) as {
        ok: boolean
        data?: { conversationId: string; projectId: string; cwd: string; title?: string }
        error?: { code: string; message: string; detail?: Record<string, unknown> }
      }
      return { status: resp.status, json }
    }

    // 预置 host-workspace.json：
    // - byWorkspace 仅含 mattpocock-skills-deck
    // - byConversation 含 mattpocock-skills-deck 与两条 WeiShu_main 历史会话（无 projectId，模拟老数据）
    const canonMsd = await assembly.canonicalKey(dirMsd)
    const wsKeyMsd = process.platform === 'win32' ? path.resolve(canonMsd).toLowerCase() : path.resolve(canonMsd)
    await fsp.writeFile(
      path.join(dataDir, 'host-workspace.json'),
      JSON.stringify(
        {
          cwd: dirMsd,
          byWorkspace: {
            [wsKeyMsd]: {
              cwd: dirMsd,
              projectId: 'proj-msd-cached',
              conversationId: 'conv-msd-1',
              updatedAt: 1000,
            },
          },
          byConversation: {
            'conv-msd-1': { cwd: dirMsd, workspacePaths: [dirMsd], projectId: 'proj-msd-cached', updatedAt: 1500 },
            'conv-weishu-old': { cwd: dirWeiShu, workspacePaths: [dirWeiShu], updatedAt: 2000 },
            'conv-weishu-latest': { cwd: dirWeiShu, workspacePaths: [dirWeiShu], updatedAt: 3000 },
          },
        },
        null,
        2,
      ),
      'utf8',
    )

    // 用例 2：命中 byWorkspace 缓存（mattpocock-skills-deck），直接调用 CreateConversation（不走 GetConversation）
    const resMsd = await postStart({
      cwd: dirMsd,
      message: '在 MSD 项目创建新会话',
      title: '[#101] MSD 任务',
    })
    assert.equal(resMsd.status, 200)
    assert.equal(resMsd.json.ok, true)
    assert.equal(resMsd.json.data?.projectId, 'proj-msd-cached')
    assert.equal(resMsd.json.data?.conversationId, 'new-conv-1')
    assert.equal(resMsd.json.data?.title, '[#101] MSD 任务')
    assert.equal(rpcCalls.length, 1)
    assert.ok(rpcCalls[0].url.endsWith('/product.v1.ConversationService/CreateConversation'))
    assert.equal(rpcCalls[0].headers['connect-protocol-version'], '1')
    assert.equal(rpcCalls[0].headers['x-antigravity-csrf-token'], secretCsrf)
    assert.deepEqual(rpcCalls[0].body, {
      projectId: 'proj-msd-cached',
      title: '[#101] MSD 任务',
      prompt: [{ text: '在 MSD 项目创建新会话' }],
    })

    // 用例 3：WeiShu_main 未命中 byWorkspace -> 匹配 byConversation 最新会话并调 GetConversation 反查 -> 回写 byWorkspace -> CreateConversation
    rpcCalls.length = 0
    const resWeiShu1 = await postStart({
      cwd: dirWeiShu,
      message: '推进微枢地图 #01',
      title: '[#01] 微枢地图',
      fallbackConversationId: 'conv-msd-1',
    })
    assert.equal(resWeiShu1.status, 200)
    assert.equal(resWeiShu1.json.ok, true)
    assert.equal(resWeiShu1.json.data?.projectId, 'proj-weishu-from-rpc')
    assert.equal(resWeiShu1.json.data?.conversationId, 'new-conv-2')
    assert.equal(rpcCalls.length, 2, '应先调 GetConversation 再调 CreateConversation')
    assert.ok(rpcCalls[0].url.endsWith('/product.v1.ConversationService/GetConversation'))
    assert.deepEqual(rpcCalls[0].body, { conversationId: 'conv-weishu-latest' })
    assert.ok(rpcCalls[1].url.endsWith('/product.v1.ConversationService/CreateConversation'))
    assert.deepEqual(rpcCalls[1].body, {
      projectId: 'proj-weishu-from-rpc',
      title: '[#01] 微枢地图',
      prompt: [{ text: '推进微枢地图 #01' }],
    })

    // 确认已原子回写到 host-workspace.json 的 byWorkspace，且未覆盖 mattpocock-skills-deck
    const afterCache = JSON.parse(await fsp.readFile(path.join(dataDir, 'host-workspace.json'), 'utf8')) as {
      byWorkspace: Record<string, { projectId: string; conversationId: string }>
    }
    const canonWeiShu = await assembly.canonicalKey(dirWeiShu)
    const wsKeyWeiShu = process.platform === 'win32' ? path.resolve(canonWeiShu).toLowerCase() : path.resolve(canonWeiShu)
    assert.equal(afterCache.byWorkspace[wsKeyWeiShu]?.projectId, 'proj-weishu-from-rpc')
    assert.equal(afterCache.byWorkspace[wsKeyMsd]?.projectId, 'proj-msd-cached')

    // 再次针对 WeiShu_main 创建会话应直接命中缓存，不再调用 GetConversation
    rpcCalls.length = 0
    const resWeiShu2 = await postStart({
      cwd: dirWeiShu,
      message: '微枢第二次新会话',
      title: '[#02] 微枢二期',
    })
    assert.equal(resWeiShu2.status, 200)
    assert.equal(rpcCalls.length, 1, '命中回写后的 byWorkspace 缓存后不应再调 GetConversation')
    assert.ok(rpcCalls[0].url.endsWith('/product.v1.ConversationService/CreateConversation'))
    assert.equal(rpcCalls[0].body.projectId, 'proj-weishu-from-rpc')

    // 用例 4：无任何映射的目标工作区，即使带了 fallbackConversationId=conv-msd-1，也绝不串台借用 MSD 的 projectId
    rpcCalls.length = 0
    const resUnmapped = await postStart({
      cwd: dirUnmapped,
      message: '未初始化过的项目提示词',
      title: '[#99] 禁止串台',
      fallbackConversationId: 'conv-msd-1',
    })
    assert.equal(resUnmapped.status, 404)
    assert.equal(resUnmapped.json.ok, false)
    assert.equal(resUnmapped.json.error?.code, 'workspace_not_found')
    assert.equal(resUnmapped.json.error?.detail?.reason, 'project_id_not_found')
    assert.equal(rpcCalls.length, 0, '未找到目标项目映射时绝不可调用 GetConversation 或 CreateConversation')

    // 确认错误路径下也不泄露 CSRF 令牌原文
    const serialized = JSON.stringify(resUnmapped.json)
    assert.equal(serialized.includes(secretCsrf), false)

    // 用例 4b：校验参数校验、上游错误脱敏与缺环境变量返回 runtime_unavailable
    const badMsg = await postStart({ cwd: dirMsd, message: '   ' })
    assert.equal(badMsg.status, 400)
    assert.equal(badMsg.json.error?.code, 'invalid_input')

    const noEnvShell = createSidecarServices(assembly, {
      shell: { fetchImpl: mockFetch, env: {} },
    }).shell
    const missingEnvRes = await noEnvShell.startConversation({ cwd: dirMsd, message: 'hello' })
    assert.equal(missingEnvRes.ok, false)
    if (!missingEnvRes.ok) {
      assert.equal(missingEnvRes.error.code, 'runtime_unavailable')
    }

    const errLeakShell = createSidecarServices(assembly, {
      shell: {
        env: { ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:45678', ANTIGRAVITY_CSRF_TOKEN: secretCsrf },
        fetchImpl: async () => new Response(`bad token ${secretCsrf}`, { status: 401 }),
      },
    }).shell
    const leakRes = await errLeakShell.startConversation({ cwd: dirMsd, message: 'hello' })
    assert.equal(leakRes.ok, false)
    if (!leakRes.ok) {
      assert.equal(leakRes.error.code, 'auth_required')
      assert.equal(leakRes.error.message.includes(secretCsrf), false)
    }
  })

  it('5. 前端 AppShell 跨项目（hostCwd=mattpocock-skills-deck, activeCwd=WeiShu_main）点【新会话】精确建会话与防串台护栏', async (t) => {
    const restoreDom = installMiniDom(new MiniWindow())
    const React = (await import('react')).default as typeof import('react')
    const ReactDOMClient = (await import('react-dom/client')) as typeof import('react-dom/client')
    restoreDom()
    const webMod = await import('../src/web/index.js')

    const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'msd-03-ui-'))
    const dirMsd = path.join(tmpRoot, 'mattpocock-skills-deck')
    const dirWeiShu = path.join(tmpRoot, 'WeiShu_main')
    await fsp.mkdir(dirMsd, { recursive: true })
    await fsp.mkdir(dirWeiShu, { recursive: true })

    const win = new MiniWindow()
    const undoDom = installMiniDom(win)
    let root: ReturnType<typeof ReactDOMClient.createRoot> | null = null

    let sync: ReturnType<typeof webMod.createSyncController> | null = null
    let api: ReturnType<typeof webMod.createWebApiClient> | null = null
    let host: ReturnType<typeof webMod.createSidecarHostBridge> | null = null

    t.after(async () => {
      sync?.stop()
      api?.dispose()
      host?.dispose()
      if (root) {
        await React.act(async () => {
          root?.unmount()
          await flushTicks(2)
        })
      }
      undoDom()
      await fsp.rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
    })

    // 模拟不同场景：
    //   'cross-ok' -> /api/v1/shell.startConversation 成功创建 WeiShu_main 新会话
    //   'cross-not-found' -> /api/v1/shell.startConversation 返回 project_id_not_found
    //   'same-offline' -> 同项目场景下返回 runtime_unavailable
    let scenario: 'cross-ok' | 'cross-not-found' | 'same-offline' = 'cross-ok'
    const startApiPayloads: Array<Record<string, unknown>> = []
    const hostStartCalls: Array<{ message: string; title?: string }> = []
    const hostToggleCalls: string[] = []
    const copiedTexts: string[] = []
    const capturedOutcomes: Array<{ ok: boolean; via: string; id?: string; error?: string }> = []

    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : String(input)
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {}
      const jsonResp = (payload: unknown, status = 200) =>
        new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })

      if (url.endsWith('/api/v1/prefs.get')) return jsonResp({ ok: true, data: { prefs: { 'matt-deck:locale': 'zh' } } })
      if (url.endsWith('/api/v1/workspace.list')) {
        return jsonResp({
          ok: true,
          data: {
            resolvedCwd: dirMsd,
            workspaces: [
              { cwd: dirMsd, name: 'mattpocock-skills-deck', backendId: 'markdown', active: true },
              { cwd: dirWeiShu, name: 'WeiShu_main', backendId: 'markdown', active: false },
            ],
          },
        })
      }
      if (url.endsWith('/api/v1/snapshot.read')) {
        return jsonResp({ ok: true, data: { cwd: body.cwd || dirWeiShu, backendId: 'markdown', rev: 1, updatedAt: Date.now(), snapshot: { issues: [], maps: [] } } })
      }
      if (url.endsWith('/api/v1/checks.list')) {
        return jsonResp({ ok: true, data: { cwd: body.cwd || dirWeiShu, backendId: 'markdown', items: [], passed: 0, total: 0 } })
      }
      if (url.endsWith('/api/v1/workspace.labelColors.list')) {
        return jsonResp({ ok: true, data: { cwd: body.cwd || dirWeiShu, backendId: 'markdown', rows: [] } })
      }
      if (url.endsWith('/api/v1/workspace.attention')) {
        return jsonResp({ ok: true, data: { activeRoots: [dirMsd], maxActiveRoots: 2 } })
      }
      if (url.endsWith('/api/v1/shell.startConversation')) {
        startApiPayloads.push(body)
        if (scenario === 'cross-ok') {
          return jsonResp({
            ok: true,
            data: {
              conversationId: 'conv-weishu-created-99',
              projectId: 'proj-weishu',
              cwd: dirWeiShu,
              title: body.title,
            },
          })
        }
        if (scenario === 'cross-not-found') {
          return jsonResp(
            {
              ok: false,
              error: {
                code: 'workspace_not_found',
                message: '未找到目标工作区对应的 Antigravity 项目映射',
                detail: { reason: 'project_id_not_found', cwd: dirWeiShu },
              },
            },
            404,
          )
        }
        return jsonResp(
          {
            ok: false,
            error: {
              code: 'runtime_unavailable',
              message: '未检测到 Antigravity 会话服务连接信息',
            },
          },
          503,
        )
      }
      return jsonResp({ ok: true, data: {} })
    }

    const store = webMod.createClientStore()
    api = webMod.createWebApiClient({ fetchImpl: mockFetch })
    host = webMod.createSidecarHostBridge({
      clipboardWrite: async (text) => {
        copiedTexts.push(text)
        return true
      },
      sidecarApi: {
        conversationId: 'conv-msd-initial',
        getWorkspaceUris: async () => [pathToFileURL(dirMsd).href],
        agent: {
          startConversation: async (message, title) => {
            hostStartCalls.push({ message, title })
            return { ok: true }
          },
        },
        ui: {
          toggleConversation: (convId) => {
            hostToggleCalls.push(convId)
          },
          setTabTitle: () => {},
        },
      },
    })
    sync = webMod.createSyncController({
      api,
      store,
      host,
      pollIntervalMs: 600_000,
      attentionIntervalMs: 600_000,
      windowObj: win as never,
      documentObj: win.document as never,
      ResizeObserverCtor: MiniResizeObserver as unknown as typeof ResizeObserver,
    })

    let triggerNewSession: ((cwdOverride?: string) => Promise<void>) | null = null
    const ProbeTab = (props: { activeCwd: string; deliverPrompt: (text: string, opts?: Record<string, unknown>) => Promise<{ ok: boolean; via: string; id?: string; error?: string }> }) => {
      triggerNewSession = async (cwdOverride?: string) => {
        const outcome = await props.deliverPrompt('请推进微枢任务 #03', {
          mode: 'new-session',
          title: '[#03] 微枢新会话',
          label: '[#03] 微枢新会话',
          cwd: cwdOverride ?? props.activeCwd,
        })
        capturedOutcomes.push(outcome)
      }
      return React.createElement('div', { 'data-testid': 'probe-tab' }, props.activeCwd)
    }

    const rootEl = win.document.createElement('div')
    rootEl.id = 'root'
    win.document.body.appendChild(rootEl)
    root = ReactDOMClient.createRoot(rootEl as unknown as Element)

    await React.act(async () => {
      root!.render(
        React.createElement(webMod.AppShell, {
          store,
          api: api!,
          host: host!,
          sync: sync!,
          featureOverrides: { board: ProbeTab as never },
        }),
      )
      await sync!.start()
      await flushTicks(8)
    })

    // 切到「微枢」（activeCwd = dirWeiShu, hostCwd 仍为 dirMsd）
    await React.act(async () => {
      await sync!.switchWorkspace(dirWeiShu)
      await flushTicks(8)
    })
    assert.equal(store.getState().view.hostCwd, dirMsd)
    assert.equal(store.getState().view.activeCwd, dirWeiShu)
    assert.ok(triggerNewSession)

    // 5a. 跨项目成功分支：走 /api/v1/shell.startConversation + host.openConversation，绝不调用 host.startConversation
    scenario = 'cross-ok'
    await React.act(async () => {
      await triggerNewSession!()
      await flushTicks(4)
    })
    assert.equal(startApiPayloads.length, 1)
    assert.equal(startApiPayloads[0].cwd, dirWeiShu)
    assert.equal(startApiPayloads[0].title, '[#03] 微枢新会话')
    assert.deepEqual(hostToggleCalls, ['conv-weishu-created-99'])
    assert.equal(hostStartCalls.length, 0, '跨项目新会话成功时绝不允许调用旧桥 host.startConversation')
    assert.deepEqual(capturedOutcomes[0], {
      ok: true,
      via: 'new-session',
      id: 'conv-weishu-created-99',
    })

    // 5b. 跨项目失败（project_id_not_found）分支：复制剪贴板并弹出防串台提示，绝不回退到 host.startConversation
    scenario = 'cross-not-found'
    await React.act(async () => {
      await triggerNewSession!()
      await flushTicks(4)
    })
    assert.equal(hostStartCalls.length, 0, '跨项目受阻时严禁回退调用 host.startConversation 防串台')
    assert.equal(copiedTexts.length, 1)
    assert.ok(copiedTexts[0].includes('请推进微枢任务 #03'))
    assert.equal(capturedOutcomes[1]?.ok, true)
    assert.equal(capturedOutcomes[1]?.via, 'clipboard')
    const toastText = rootEl.querySelector('[data-testid="shell-toast"]')?.textContent ?? ''
    assert.ok(toastText.includes('避免串台到其他项目'), `应展示防串台提示，实得: ${toastText}`)

    // 5b-2. 跨项目且后端返回 runtime_unavailable 时，仍因 hostCwd !== targetCwd 拒绝串台回退
    scenario = 'same-offline'
    await React.act(async () => {
      await triggerNewSession!()
      await flushTicks(4)
    })
    assert.equal(hostStartCalls.length, 0, '跨项目即使遇到 runtime_unavailable 也绝不可回退调用 host.startConversation')
    assert.equal(copiedTexts.length, 2)
    assert.equal(capturedOutcomes[2]?.via, 'clipboard')

    // 5c. 同项目场景（hostCwd === dirMsd, activeCwd === dirMsd）且返回 runtime_unavailable 时，安全回退 host.startConversation
    scenario = 'same-offline'
    await React.act(async () => {
      await sync!.switchWorkspace(dirMsd)
      await flushTicks(8)
    })
    await React.act(async () => {
      await triggerNewSession!(dirMsd)
      await flushTicks(4)
    })
    assert.equal(hostStartCalls.length, 1, '同项目离线场景应安全回退调用 host.startConversation')
    assert.equal(hostStartCalls[0].title, '[#03] 微枢新会话')
    assert.equal(capturedOutcomes[3]?.via, 'new-session')

    sync.stop()
    api.dispose()
    host.dispose()
  })
})
