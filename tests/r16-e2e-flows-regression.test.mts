/**
 * tests/r16-e2e-flows-regression.test.mts —— Wave 4 R16 端到端流程回归测试套件。
 *
 * 覆盖 R01–R12 已合入的核心公共契约与真实磁盘/渲染最终状态（不耦合私有细节，不依赖 R13–R15 新增实现）：
 *   1. 日志与预检链路（R01 / R09 / R12）：
 *      - 预检短缓存 TTL 60s 生效、force 绕过与失败不缓存；
 *      - detectionService / probeChainEnv 非空 opId 透传与兜底生成；
 *      - 服务端错误中文映射、凭据脱敏、内部 IPC 异常不泄露路径/堆栈/令牌、日志导出有界截断与批量脱敏；
 *      - 真实 SidecarAssembly + Markdown 工作区写后版本号 meta.rev 单调一致与 ChecksData.snapshotStats 契约形状；
 *      - 通知中心瞬时非 ENOENT 读盘失败不覆写既有历史、坏 JSON 可恢复重写与凭据脱敏。
 *   2. 薄 MCP 与钩子（R10）：
 *      - 4s 默认退避阶梯、不可达回执提示、写操作断连绝不重发与诊断脱敏；
 *      - workspace-resolver 多工作树精确匹配、brain/ 穿越过滤、Windows 盘符归一化与同毫秒变更刷新；
 *      - hooks/sync-workspace.mjs 畸形输入/缺环境变量 fail-open、坏 JSON 恢复与并发原子写零 .tmp 残留；
 *      - deck_context 非空 refId 透传对齐 preflightCacheKey，空值不破坏既有调用形状。
 *   3. 关键 UI 流程与安全渲染（R02–R08 / R11）：
 *      - safe-markdown 表格/嵌套任务清单/长 URL/围栏配对/XSS 拦截且无内部占位符泄露；
 *      - CardMoreMenu 同屏互斥展开、点击外部收起不抢焦点、输入法组词态 Escape 不收起与正常 Escape 回焦；
 *      - API 客户端超时/断连/取消/5xx 统一中文错误净化与重连原因净化；
 *      - 主壳（AppShell + 工作区消歧）、检查页（脱敏/引导/重检反馈）、设置页（键盘索引/Escape/草稿脏态）、
 *        内联组件（动作投递/主题同步）与 DetailShell 关键契约联动冒烟。
 */

import * as assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import { registerHooks } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import * as esbuild from 'esbuild'
import type { App } from '@modelcontextprotocol/ext-apps'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// 注册测试内 .tsx 即时转译钩子，使 Node 24 可直接渲染真实 React 19 TSX 组件。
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

import { createSidecarAssembly, type SidecarAssembly } from '../src/server/assembly.js'
import { startInternalIpcServer } from '../src/server/http/ipc-server.js'
import { createSidecarServices } from '../src/server/services/index.js'
import {
  humanizeErrorMessage,
  redactReplayableSecrets,
} from '../src/server/services/error-sanitize.js'
import { MAX_LOG_BATCH_ENTRIES } from '../src/server/services/log-export-guard.js'
import { createSettingsLogsService } from '../src/server/services/settings-logs-service.js'
import { mapHostErrorToApiErr } from '../src/server/services/shared.js'
import { IPC_ROUTES, type ChecksSnapshotStats } from '../src/shared/api-contract/index.js'
import {
  DEFAULT_PREFLIGHT_COALESCE_TTL_MS,
  clearPreflightCoalesceCache,
  preflightCacheKey,
  runPreflightCoalesced,
} from '../src/tracker/kernel/preflight.js'
import { createDetectionService } from '../src/tracker/detection/detectionService.js'
import { probeChainEnv } from '../src/refresh/rooms/host/chain-env-map.js'
import { createNotificationStore } from '../src/refresh/rooms/host/notification-store.js'
import {
  createThinMcpIpcClient,
  DEFAULT_IPC_BACKOFF_SCHEDULE_MS,
  DEFAULT_MAX_CONNECT_WAIT_MS,
  isSidecarUnreachablePayload,
  SidecarWriteDisconnectedError,
} from '../src/mcp/ipc-client.js'
import { sanitizeDiagnosticText } from '../src/mcp/ipc-transport.js'
import { createThinWorkspaceResolver } from '../src/mcp/workspace-resolver.js'
import { createDeckContext } from '../src/deck/tools/context.js'
import { chooseWorkspace, makeDecideStub } from './lib/deck-decide-stub.js'
import {
  extractMarkdownHeadings,
  renderSafeMarkdown,
  sanitizeMarkdownUrl,
} from '../src/web/shared/safe-markdown.js'
import { createWebApiClient } from '../src/web/api/client.js'
import { normalizeServerError } from '../src/web/api/client-helpers.js'
import { createClientStore } from '../src/web/state/store.js'
import type { SyncController } from '../src/web/state/sync-controller.js'
import type { SidecarHostBridge } from '../src/web/shell/sidecar-host.js'
import { formatWorkspaceDisplayNames } from '../src/web/shell/workspace-display.js'
import {
  formatDetectSource,
  redactCredentialPreview,
} from '../src/web/features/checks/checks-model.js'
import {
  buildChecksRunFeedback,
  buildOnboardingGuideSteps,
} from '../src/web/features/checks/checks-guidance.js'
import {
  isCancelEscapeKey,
  isTemplateDraftDirty,
  resolveNextSubtabIndex,
} from '../src/web/features/settings/settings-utils.js'
import { tr } from '../src/web/shell/i18n.js'
import { createHostThemeSync } from '../src/web/inline/host-theme.js'
import {
  buildStatusPrompts,
  deliverPromptViaApp,
  formatBackendLabel,
  requestPrefsNarrow,
  resolveToolbarNextIndex,
} from '../src/web/inline/status-bar/status-bar-actions.js'

const { CardMoreMenu } = await import('../src/web/shared/CardMoreMenu.js')
const { DetailShell } = await import('../src/web/shared/DetailShell.js')
const { AppShell } = await import('../src/web/shell/AppShell.js')

const execFileAsync = promisify(execFile)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const HOOK_SCRIPT = path.join(REPO_ROOT, 'hooks', 'sync-workspace.mjs')

const FAKE_GH_TOKEN = 'ghp_r16mockToken1234567890'
const FAKE_HEX_TOKEN = 'b'.repeat(64)
const FAKE_CSRF = 'csrf-r16-secret-xyz'

async function withTempDir<T>(prefix: string, fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), prefix))
  try {
    return await fn(dir)
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

async function closeHttpServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

// ---------------------------------------------------------------------------
// 轻量零依赖 DOM 夹具（专供 Node 24 下运行真实 React 19 createRoot + act）
// ---------------------------------------------------------------------------

class MiniStyle {
  private readonly props = new Map<string, string>()
  setProperty(k: string, v: string | null): void {
    if (!v) this.props.delete(k)
    else this.props.set(k, String(v))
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
  readonly isComposing: boolean
  readonly keyCode: number
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
  readonly repeat = false

  constructor(
    type: string,
    init: {
      key?: string
      code?: string
      isComposing?: boolean
      keyCode?: number
      ctrlKey?: boolean
      metaKey?: boolean
      altKey?: boolean
      shiftKey?: boolean
    } = {},
  ) {
    super(type, { bubbles: true, cancelable: true })
    this.key = init.key ?? ''
    this.code = init.code ?? ''
    this.isComposing = Boolean(init.isComposing)
    this.keyCode = init.keyCode ?? (this.key ? this.key.charCodeAt(0) : 0)
    this.ctrlKey = Boolean(init.ctrlKey)
    this.metaKey = Boolean(init.metaKey)
    this.altKey = Boolean(init.altKey)
    this.shiftKey = Boolean(init.shiftKey)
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
    return i >= 0 ? (this.parentNode.childNodes[i + 1] ?? null) : null
  }
  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const i = this.parentNode.childNodes.indexOf(this)
    return i > 0 ? this.parentNode.childNodes[i - 1] : null
  }
  get textContent(): string { return this.childNodes.map((c) => c.textContent).join('') }
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null
    this.childNodes = []
    if (v && this.ownerDocument) this.appendChild(this.ownerDocument.createTextNode(String(v)))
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
  contains(other: unknown): boolean {
    let cur = other as MiniNode | null
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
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
    this.listeners.set(type, list.filter((e) => !(e.fn === fn && e.capture === capture)))
  }
  dispatchEvent(ev: MiniEvent): boolean {
    if (!ev.target) ev.target = this
    const chain: MiniNode[] = []
    let cur: MiniNode | null = this
    while (cur) { chain.push(cur); cur = cur.parentNode }
    const doc = this.ownerDocument
    if (doc && chain[chain.length - 1] !== doc) chain.push(doc)
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const node = chain[i]
      ev.currentTarget = node
      for (const entry of [...(node.listeners.get(ev.type) ?? [])]) {
        if (!entry.capture) continue
        entry.fn.call(node, ev)
        if (ev.immediateStopped) return !ev.defaultPrevented
      }
      if (ev.propagationStopped) return !ev.defaultPrevented
    }
    const end = ev.bubbles ? chain.length : 1
    for (let i = 0; i < end; i += 1) {
      const node = chain[i]
      ev.currentTarget = node
      for (const entry of [...(node.listeners.get(ev.type) ?? [])]) {
        if (entry.capture) continue
        entry.fn.call(node, ev)
        if (ev.immediateStopped) return !ev.defaultPrevented
      }
      if (ev.propagationStopped) break
    }
    return !ev.defaultPrevented
  }
}

class MiniText extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) { super(3, '#text', doc); this.data = String(data) }
  override get textContent(): string { return this.data }
  override set textContent(v: string) { this.data = String(v) }
  get nodeValue(): string { return this.data }
  set nodeValue(v: string) { this.data = String(v) }
}

class MiniComment extends MiniNode {
  data: string
  constructor(data: string, doc: MiniDocument) { super(8, '#comment', doc); this.data = String(data) }
  override get textContent(): string { return '' }
}

class MiniFragment extends MiniNode {
  constructor(doc: MiniDocument) { super(11, '#document-fragment', doc) }
}

class MiniElement extends MiniNode {
  readonly tagName: string
  readonly attrs = new Map<string, string>()
  readonly style = new MiniStyle()
  id = ''
  className = ''
  title = ''
  type = ''
  disabled = false
  hidden = false

  constructor(tag: string, doc: MiniDocument) {
    super(1, tag.toUpperCase(), doc)
    this.tagName = tag.toUpperCase()
  }
  get namespaceURI(): string { return 'http://www.w3.org/1999/xhtml' }
  get children(): MiniElement[] { return this.childNodes.filter((c): c is MiniElement => c instanceof MiniElement) }
  get open(): boolean { return this.hasAttribute('open') }
  set open(val: boolean) {
    if (val) this.setAttribute('open', '')
    else this.removeAttribute('open')
  }
  setAttribute(name: string, val: string): void {
    const k = String(name).toLowerCase()
    const v = String(val)
    this.attrs.set(k, v)
    if (k === 'id') this.id = v
    else if (k === 'class') this.className = v
    else if (k === 'title') this.title = v
    else if (k === 'hidden') this.hidden = true
  }
  getAttribute(name: string): string | null {
    const k = String(name).toLowerCase()
    if (k === 'id' && this.id) return this.id
    if (k === 'class' && this.className) return this.className
    if (k === 'title' && this.title) return this.title
    return this.attrs.get(k) ?? null
  }
  removeAttribute(name: string): void {
    const k = String(name).toLowerCase()
    this.attrs.delete(k)
    if (k === 'id') this.id = ''
    else if (k === 'class') this.className = ''
    else if (k === 'title') this.title = ''
    else if (k === 'hidden') this.hidden = false
  }
  hasAttribute(name: string): boolean { return this.attrs.has(String(name).toLowerCase()) }
  focus(): void { if (this.ownerDocument) this.ownerDocument.activeElement = this }
  click(): void {
    this.focus()
    this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }))
  }
  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = []
    const match = (el: MiniElement): boolean => {
      const mAttr = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/)
      if (mAttr) return el.getAttribute(mAttr[1]) === mAttr[2]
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
  hidden = false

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
  hasFocus(): boolean { return true }
  createElement(tag: string): MiniElement {
    const t = tag.toLowerCase()
    if (t === 'select') return new MiniSelectElement(t, this)
    if (t === 'option') return new MiniOptionElement(t, this)
    return new MiniElement(t, this)
  }
  createElementNS(_ns: string, tag: string): MiniElement { return this.createElement(tag) }
  createTextNode(data: string): MiniText { return new MiniText(data, this) }
  createComment(data: string): MiniComment { return new MiniComment(data, this) }
  createDocumentFragment(): MiniFragment { return new MiniFragment(this) }
  querySelector(selector: string): MiniElement | null { return this.documentElement.querySelector(selector) }
  querySelectorAll(selector: string): MiniElement[] { return this.documentElement.querySelectorAll(selector) }
}

async function withMiniDom(fn: (ctx: { document: MiniDocument; rootEl: MiniElement }) => Promise<void>): Promise<void> {
  const g = globalThis as Record<string, unknown>
  class MiniHTMLIFrameElement extends MiniElement {}
  const win: Record<string, unknown> = {
    Event: MiniEvent,
    KeyboardEvent: MiniKeyboardEvent,
    Node: MiniNode,
    Element: MiniElement,
    HTMLElement: MiniElement,
    HTMLIFrameElement: MiniHTMLIFrameElement,
    HTMLSelectElement: MiniSelectElement,
    HTMLOptionElement: MiniOptionElement,
    DocumentFragment: MiniFragment,
    Text: MiniText,
    Comment: MiniComment,
    ShadowRoot: class ShadowRoot {},
    addEventListener() {},
    removeEventListener() {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    getComputedStyle() { return { backgroundColor: '#ffffff', color: '#111111' } },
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
    HTMLIFrameElement: MiniHTMLIFrameElement,
    HTMLSelectElement: MiniSelectElement,
    HTMLOptionElement: MiniOptionElement,
    DocumentFragment: MiniFragment,
    Text: MiniText,
    Comment: MiniComment,
    ShadowRoot: class ShadowRoot {},
    Event: MiniEvent,
    KeyboardEvent: MiniKeyboardEvent,
    getComputedStyle: win.getComputedStyle,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  for (const [k, v] of Object.entries(globals)) {
    saved.set(k, Object.getOwnPropertyDescriptor(g, k))
    Object.defineProperty(g, k, { configurable: true, writable: true, value: v })
  }
  const rootEl = doc.createElement('div')
  rootEl.id = 'root'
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

async function flushTicks(n = 6): Promise<void> {
  for (let i = 0; i < n; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

// ===========================================================================
// 1. 日志与预检链路（R01 / R09 / R12）
// ===========================================================================

describe('R16-1 日志、预检、版本号一致性与通知中心端到端回归（R01 / R09 / R12）', () => {
  it('预检 60s 短缓存 TTL 生效、force 绕过且失败不缓存', async () => {
    assert.equal(DEFAULT_PREFLIGHT_COALESCE_TTL_MS, 60_000)

    const scope = {}
    clearPreflightCoalesceCache(undefined, scope)
    const key = preflightCacheKey('github', 'D:/Code/R16Demo', 'org/r16')
    let clock = 1_000_000
    let calls = 0
    const run = async () => {
      calls += 1
      return { ok: true as const, seq: calls }
    }

    assert.equal((await runPreflightCoalesced(key, run, { scope, now: () => clock })).seq, 1)
    clock += 25_000
    assert.equal((await runPreflightCoalesced(key, run, { scope, now: () => clock })).seq, 1)
    clock += 30_000
    assert.equal((await runPreflightCoalesced(key, run, { scope, now: () => clock })).seq, 1)
    assert.equal((await runPreflightCoalesced(key, run, { scope, now: () => clock, force: true })).seq, 2)
    clock += 60_000
    assert.equal((await runPreflightCoalesced(key, run, { scope, now: () => clock })).seq, 3)

    const failKey = preflightCacheKey('github', 'D:/Code/R16Fail', 'org/r16-fail')
    let failCount = 0
    const runFailOnce = async () => {
      failCount += 1
      return { ok: failCount > 1 }
    }
    assert.equal((await runPreflightCoalesced(failKey, runFailOnce, { scope, now: () => clock })).ok, false)
    assert.equal((await runPreflightCoalesced(failKey, runFailOnce, { scope, now: () => clock })).ok, true)
    assert.equal(failCount, 2)
  })

  it('detectionService 与 probeChainEnv 透传/生成非空 opId', async () => {
    const selectOpIds: string[] = []
    const preflightOpIds: string[] = []
    const ref = { backend: 'github', refId: 'org/r16', name: 'org/r16', url: '' }
    const registry = {
      has: (id: string) => id === 'github',
      describe: () => ref,
      select: async (_h: unknown, ctx: unknown) => {
        selectOpIds.push(String((ctx as { opId?: unknown } | null)?.opId ?? ''))
        return { backendId: 'github', source: 'auto', ref }
      },
      get: (id: string) => (id === 'github'
        ? {
            preflight: async (_h: unknown, ctx: unknown) => {
              preflightOpIds.push(String((ctx as { opId?: unknown } | null)?.opId ?? ''))
              return { ok: true }
            },
          }
        : null),
    }
    const decideBackend = Object.assign(
      async (_cwd: string, opts: Record<string, unknown>) => {
        const auto = opts.autodetect as ((h: unknown, c: unknown) => Promise<unknown>) | undefined
        if (auto) await auto({ cwd: 'D:/Code/R16Detect' }, { caller: 'r16-e2e' })
        return { origin: 'auto', backendId: 'github', canWrite: true }
      },
      { selectionFromOutlet: () => ({ backendId: 'github', source: 'auto' as const, ref }) },
    )
    const detection = createDetectionService({
      registry,
      getPlatform: async () => ({ fs: null, path: { join: (a: string, b: string) => `${a}/${b}` } }),
      decideBackend,
    })

    await detection.detect({ cwd: 'D:/Code/R16Detect' }, { force: true, skipSkillProbes: true })
    assert.ok(selectOpIds[0].length > 0)
    assert.equal(selectOpIds[0], preflightOpIds[0])

    await detection.detect({ cwd: 'D:/Code/R16Detect' }, { force: true, skipSkillProbes: true, opId: '  r16-op-7  ' })
    assert.equal(selectOpIds[1], 'r16-op-7')
    assert.equal(preflightOpIds[1], 'r16-op-7')

    const seenChain: string[] = []
    const probe = probeChainEnv(
      {
        getRepoKey: async () => ({ owner: 'acme', name: 'r16' }),
        openSession: async () => ({
          ok: true,
          backendId: 'github',
          call: async (fn) => fn(
            {
              preflight: async (_h, ctx) => {
                seenChain.push(String((ctx as { opId?: string }).opId ?? ''))
                return { ok: true }
              },
              getCurrentUser: async (_r, ctx) => {
                seenChain.push(String((ctx as { opId?: string }).opId ?? ''))
                return { ok: true, data: { login: 'r16' } }
              },
            },
            { opId: '   ', platform: {} },
          ),
        }),
      },
      'D:/Code/R16Chain',
      { backendId: 'github' },
    )
    await probe.preflightOnce()
    await probe.viewer()
    assert.equal(seenChain.length, 2)
    assert.ok(seenChain[0].length > 0)
    assert.equal(seenChain[0], seenChain[1])
  })

  it('服务端错误映射与 IPC 异常脱敏、日志导出有界截断及批量凭据脱敏', async () => {
    await withTempDir('msd-r16-logs-', async (root) => {
      const dataDir = path.join(root, 'data')
      const logDir = path.join(dataDir, 'cache', 'logs')
      await fsp.mkdir(logDir, { recursive: true })

      assert.equal(
        humanizeErrorMessage("Error: ENOENT: no such file 'C:\\Users\\alice\\secret.txt'\n    at fs.js:1:1", '失败'),
        '未找到所需的文件或目录',
      )
      const redacted = redactReplayableSecrets(`Authorization: Bearer ${FAKE_GH_TOKEN} token=${FAKE_HEX_TOKEN} password=plain-pass`)
      assert.equal(redacted.includes(FAKE_GH_TOKEN), false)
      assert.equal(redacted.includes(FAKE_HEX_TOKEN), false)
      assert.equal(redacted.includes('plain-pass'), false)

      const mapped = mapHostErrorToApiErr({ reason: 'no-backend', error: 'no-backend' })
      assert.equal(mapped.error.code, 'backend_unselected')

      // 真实 IPC 服务端异常响应脱敏
      const diagnostics: Array<Record<string, unknown>> = []
      const ipc = await startInternalIpcServer({
        dataDir,
        onDiagnostic: (entry) => diagnostics.push(entry as unknown as Record<string, unknown>),
        handlers: {
          deckExec: async () => {
            throw new Error(`Crash path=C:\\Users\\bob\\x.sqlite token=${FAKE_HEX_TOKEN}`)
          },
          statusBarRead: async () => ({
            cwd: root,
            workspaceName: 'r16',
            backendId: 'markdown',
            counts: { ready: 0, bugs: 0, diagnostics: 0, checksPassed: 0, checksTotal: 0 },
            prefs: {},
            updatedAt: Date.now(),
          }),
          prefsMutate: async () => ({ prefs: {} }),
        },
      })
      try {
        const resp = await fetch(`http://127.0.0.1:${ipc.port}${IPC_ROUTES.deckExec.path}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${ipc.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ tool: 'deck_context' }),
        })
        assert.equal(resp.status, 500)
        const payload = (await resp.json()) as { ok: boolean; error: { code: string; message: string } }
        assert.equal(payload.error.code, 'internal')
        assert.equal(payload.error.message.includes('bob'), false)
        assert.equal(payload.error.message.includes(FAKE_HEX_TOKEN), false)
        assert.equal(JSON.stringify(diagnostics).includes(FAKE_HEX_TOKEN), false)
      } finally {
        await ipc.close()
      }

      // 超大日志文件导出有界截断且脱敏
      const rawLog = path.join(logDir, 'oversized.log')
      const head = 'OLD_ENTRY_'.repeat(1000) + '\n'
      const tail = `TAIL Authorization: Bearer ${FAKE_GH_TOKEN} token=${FAKE_HEX_TOKEN} password=my-pwd\n`
      await fsp.writeFile(rawLog, head + tail, 'utf8')

      let capturedBatch: { entries: Array<{ fields: Record<string, unknown> }>; droppedCount?: number } | null = null
      const mockAssembly = {
        ports: { env: { pluginRoot: REPO_ROOT, dataDir, cacheDir: path.join(dataDir, 'cache') } },
        logger: {
          handleLogExport: async () => ({ ok: true, path: rawLog, bytes: head.length + tail.length }),
          handleLogBatch: async (batch: { entries: Array<{ fields: Record<string, unknown> }>; droppedCount?: number }) => {
            capturedBatch = batch
            return { ok: true, accepted: batch.entries.length }
          },
        },
      } as unknown as SidecarAssembly

      const logsSvc = createSettingsLogsService(mockAssembly, {
        maxExportBytes: 4096,
        maxSingleFileBytes: 4096,
      })
      const expRes = await logsSvc.logsExport({ cwd: root })
      assert.equal(expRes.ok, true)
      assert.ok(expRes.data.sizeBytes < head.length)
      const exported = await fsp.readFile(expRes.data.exportPath, 'utf8')
      assert.match(exported, /TAIL/)
      assert.equal(exported.includes(FAKE_GH_TOKEN), false)
      assert.equal(exported.includes(FAKE_HEX_TOKEN), false)
      assert.equal(exported.includes('my-pwd'), false)

      const batchEntries = Array.from({ length: MAX_LOG_BATCH_ENTRIES + 8 }, (_, idx) => ({
        level: 'info',
        event: `ui.r16.${idx}`,
        fields: { note: `Bearer ${FAKE_GH_TOKEN}`, csrfToken: FAKE_CSRF },
      }))
      const batchRes = await logsSvc.logsBatch({ entries: batchEntries })
      assert.equal(batchRes.ok, true)
      assert.ok(capturedBatch !== null)
      const got = capturedBatch as { entries: Array<{ fields: Record<string, unknown> }>; droppedCount?: number }
      assert.equal(got.entries.length, MAX_LOG_BATCH_ENTRIES)
      assert.equal(got.droppedCount, 8)
      assert.equal(JSON.stringify(got.entries[0].fields).includes(FAKE_GH_TOKEN), false)
      assert.equal(got.entries[0].fields.csrfToken, '[REDACTED]')
    })
  })

  it('真实 SidecarAssembly + Markdown 工作区写后 meta.rev 一致性与 ChecksData.snapshotStats 契约', async () => {
    await withTempDir('msd-r16-e2e-', async (root) => {
      const dataDir = path.join(root, 'data')
      const homeDir = path.join(root, 'home')
      const wsDir = path.join(root, 'workspace')
      await fsp.mkdir(dataDir, { recursive: true })
      await fsp.mkdir(homeDir, { recursive: true })
      await fsp.mkdir(path.join(wsDir, 'docs', 'agents'), { recursive: true })
      await fsp.writeFile(path.join(wsDir, 'docs', 'agents', 'workspace.yaml'), 'name: r16-e2e\n', 'utf8')
      await fsp.mkdir(path.join(wsDir, '.scratch'), { recursive: true })
      await fsp.writeFile(path.join(wsDir, '.scratch', 'README.md'), '# R16 E2E\n', 'utf8')

      const assembly = await createSidecarAssembly({
        pluginRoot: REPO_ROOT,
        dataDir,
        homeDir,
        pluginVersion: '2.0.0-r16',
        stderrWrite: () => {},
      })
      try {
        const services = createSidecarServices(assembly)
        const selected = await services.workspace.selectBackend({ cwd: wsDir, backendId: 'markdown' })
        assert.equal(selected.ok, true)

        const created = await services.tickets.create({ cwd: wsDir, kind: 'issue', title: 'R16 回归验证工单' })
        assert.equal(created.ok, true)
        const revAfterCreate = created.meta?.rev ?? 0
        assert.ok(revAfterCreate >= 1)

        const snapAfterCreate = await services.snapshot.read({ cwd: wsDir })
        assert.equal(snapAfterCreate.ok, true)
        assert.equal(snapAfterCreate.data.rev, revAfterCreate)

        const key = String(created.data.key ?? '1')
        const patched = await services.tickets.patch({ cwd: wsDir, key, patch: { status: 'open' } })
        assert.equal(patched.ok, true)
        const revAfterPatch = patched.meta?.rev ?? 0
        assert.ok(revAfterPatch >= revAfterCreate)

        const refreshed = await services.snapshot.refresh({ cwd: wsDir, reason: 'manual' })
        assert.equal(refreshed.ok, true)
        assert.equal(refreshed.data.rev, refreshed.meta?.rev)
        assert.ok((refreshed.data.rev ?? 0) >= revAfterPatch)

        const checks = await services.checksSkills.listChecks({ cwd: wsDir, lang: 'zh' })
        assert.equal(checks.ok, true)
        const stats: ChecksSnapshotStats | undefined = checks.data.snapshotStats
        assert.ok(stats, '真实工作区 checks.list 应返回 snapshotStats')
        assert.equal(typeof stats?.bytes, 'number')
        assert.ok((stats?.bytes ?? 0) > 0)
        assert.equal(typeof stats?.issueRows, 'number')
        assert.ok((stats?.issueRows ?? 0) >= 1)
        assert.equal(stats?.mode, 'writable')
        assert.equal(stats?.storageKind, 'local')
      } finally {
        await assembly.dispose()
      }
    })
  })

  it('通知中心瞬时非 ENOENT 读盘失败不覆写历史，坏 JSON 可恢复且脱敏凭据', async () => {
    await withTempDir('msd-r16-notify-', async (dir) => {
      let clock = 5_000_000
      let transientErr: Error | null = null
      let writes = 0
      const filePath = path.join(dir, 'notification-events__acme__r16.json')
      const store = createNotificationStore({
        fs: {
          resolve: async (p: string) => p,
          readText: async (p: string) => {
            if (transientErr) throw transientErr
            return fsSync.readFileSync(p, 'utf8')
          },
          writeText: async (p: string, txt: string) => {
            writes += 1
            fsSync.writeFileSync(p, txt, 'utf8')
          },
        },
        getPlatform: async () => ({
          fs: { resolve: async (p: string) => p },
          path: { join: (...xs: string[]) => path.join(...xs) },
        }),
        getCacheDir: async () => dir,
        getRepoKey: async () => ({ owner: 'acme', name: 'r16' }),
        now: () => clock,
        retentionMs: 600_000,
        dedupeMs: 60_000,
        maxEvents: 50,
      })

      assert.equal(await store.noteSnapshot({ fallback: 'rest', fallbackReason: 'quota' }, '/ws-r16'), 1)
      const snapshotBefore = fsSync.readFileSync(filePath, 'utf8')

      transientErr = Object.assign(new Error('file busy'), { code: 'EBUSY' })
      clock += 1000
      assert.equal(await store.noteRefreshFailure('/ws-r16', `Bearer ${FAKE_GH_TOKEN}`), null)
      assert.equal(writes, 1)
      assert.equal(fsSync.readFileSync(filePath, 'utf8'), snapshotBefore)

      transientErr = null
      fsSync.writeFileSync(filePath, '{broken', 'utf8')
      clock += 1000
      assert.equal(await store.noteRefreshFailure('/ws-r16', `Bearer ${FAKE_GH_TOKEN}`), 1)
      const events = await store.read('/ws-r16')
      assert.equal(events.length, 1)
      assert.equal(String(events[0].params.reason ?? '').includes(FAKE_GH_TOKEN), false)
    })
  })
})

// ===========================================================================
// 2. 薄 MCP 与钩子（R10）
// ===========================================================================

describe('R16-2 薄 MCP 代理、多工作树路径归一化、钩子并发原子写与 refId 透传（R10）', () => {
  it('退避 4s 阶梯、断连提示、写操作断连禁重发与诊断文本脱敏', async () => {
    await withTempDir('msd-r16-mcp-', async (root) => {
      assert.equal(DEFAULT_MAX_CONNECT_WAIT_MS, 4000)
      assert.equal(DEFAULT_IPC_BACKOFF_SCHEDULE_MS.reduce((a, b) => a + b, 0), 4000)

      const discPath = path.join(root, 'sidecar-ipc.json')
      const unreachableClient = createThinMcpIpcClient({
        discoveryFilePath: discPath,
        backoffScheduleMs: [10, 20],
        maxConnectWaitMs: 60,
      })
      const unreachable = await unreachableClient.checkHealth()
      assert.equal(isSidecarUnreachablePayload(unreachable), true)
      if (isSidecarUnreachablePayload(unreachable)) {
        assert.match(unreachable.message, /尚未发往 Sidecar/)
      }

      const cleaned = sanitizeDiagnosticText(`fail Bearer ${FAKE_GH_TOKEN} token=${FAKE_HEX_TOKEN}\n    at secret (x.ts:1:1)`)
      assert.equal(cleaned.includes(FAKE_GH_TOKEN), false)
      assert.equal(cleaned.includes(FAKE_HEX_TOKEN), false)
      assert.equal(cleaned.includes('at secret'), false)
      assert.match(cleaned, /Bearer \*\*\*/)

      let writeHits = 0
      const server = http.createServer((req, res) => {
        if (req.url === '/ipc/v1/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, data: { pid: process.pid, instanceId: 'r16-inst', version: '2.0.0', uptimeMs: 1, webPort: 0 } }))
          return
        }
        if (req.url === '/ipc/v1/deck.exec') {
          writeHits += 1
          req.resume()
          req.on('end', () => res.socket?.destroy())
          return
        }
        res.writeHead(404)
        res.end()
      })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      try {
        const port = (server.address() as { port: number }).port
        await fsp.writeFile(
          discPath,
          JSON.stringify({
            schemaVersion: 1,
            host: '127.0.0.1',
            port,
            pid: process.pid,
            instanceId: 'r16-inst',
            token: FAKE_HEX_TOKEN,
            pluginVersion: '2.0.0',
            startedAt: Date.now(),
          }),
          'utf8',
        )

        const live = createThinMcpIpcClient({
          discoveryFilePath: discPath,
          backoffScheduleMs: [10, 20],
          maxConnectWaitMs: 120,
          requestTimeoutMs: 2000,
        })
        await assert.rejects(
          () => live.execDeckTool({ tool: 'deck_issue_create', args: { title: 'x' }, cwd: root, sessionId: 's-r16' }),
          (err: unknown) => err instanceof SidecarWriteDisconnectedError && err.code === 'write_disconnected_after_send',
        )
        assert.equal(writeHits, 1, '写操作发出后断连严禁自动重发')
      } finally {
        await closeHttpServer(server)
      }
    })
  })

  it('多工作树路径归一化防 brain/ 穿越并支持同毫秒内容变更刷新', async () => {
    await withTempDir('msd-r16-resolver-', async (root) => {
      const dataDir = path.join(root, 'plugin_data')
      const repoMain = path.join(root, 'Repo')
      const repoWt = path.join(root, 'Repo-wt')
      const repoSub = path.join(root, 'Repo', 'sub')
      const brainDir = path.join(root, '.gemini', 'antigravity', 'brain', 's1', 'scratch')
      const brainTraversal = path.join(root, '.gemini', 'antigravity', 'worktrees', 'p', '..', '..', 'brain', 's2')
      for (const d of [dataDir, repoMain, repoWt, repoSub, brainDir]) {
        await fsp.mkdir(d, { recursive: true })
      }

      const statePath = path.join(dataDir, 'host-workspace.json')
      await fsp.writeFile(
        statePath,
        JSON.stringify({
          cwd: brainTraversal,
          conversationId: 'conv-top',
          workspacePaths: [brainDir, repoMain],
          byConversation: {
            'conv-main': { cwd: repoMain, workspacePaths: [repoMain, repoWt], updatedAt: 900 },
            'conv-wt': { cwd: repoWt, workspacePaths: [repoWt], updatedAt: 100 },
            'conv-sub': { cwd: repoSub, workspacePaths: [repoSub], updatedAt: 200 },
          },
        }),
        'utf8',
      )

      const resolver = createThinWorkspaceResolver({ dataDir, env: {} })
      assert.equal(await resolver.resolveCwd(), repoMain)
      assert.equal(await resolver.resolveSessionId(repoWt), 'conv-wt')
      assert.equal(await resolver.resolveSessionId(repoSub), 'conv-sub')
      assert.equal(await resolver.resolveSessionId(repoMain), 'conv-main')
      if (process.platform === 'win32') {
        const flipped = `${repoWt[0].toLowerCase()}${repoWt.slice(1).replace(/\\/g, '/')}/`
        assert.equal(await resolver.resolveSessionId(flipped), 'conv-wt')
      }

      const prevStat = await fsp.stat(statePath)
      const tmp = `${statePath}.tmp`
      await fsp.writeFile(
        tmp,
        JSON.stringify({
          cwd: repoWt,
          conversationId: 'conv-wt-new',
          workspacePaths: [repoWt],
          byConversation: { 'conv-wt-new': { cwd: repoWt, workspacePaths: [repoWt], updatedAt: 2000 } },
        }),
        'utf8',
      )
      await fsp.utimes(tmp, prevStat.atime, prevStat.mtime)
      await fsp.rename(tmp, statePath)
      assert.equal(await resolver.resolveSessionId(repoWt), 'conv-wt-new')
    })
  })

  it('hooks/sync-workspace.mjs fail-open、坏 JSON 恢复、并发原子写与异常零 .tmp 残留', async () => {
    await withTempDir('msd-r16-hook-', async (root) => {
      const dataDir = path.join(root, 'plugin_data')
      const repoA = path.join(root, 'RepoA')
      const repoB = path.join(root, 'RepoB')
      const traversal = path.join(root, '.gemini', 'antigravity', 'worktrees', 'p', '..', '..', 'brain', 'bad')
      await fsp.mkdir(dataDir, { recursive: true })
      await fsp.mkdir(repoA, { recursive: true })
      await fsp.mkdir(repoB, { recursive: true })

      for (const raw of ['', '{bad-json', 'null', '[]']) {
        const out = execFileSync(process.execPath, [HOOK_SCRIPT], {
          input: raw,
          encoding: 'utf8',
          env: { ...process.env, PLUGIN_DATA: dataDir },
        })
        assert.equal(out.trim(), '{}')
      }

      const statePath = path.join(dataDir, 'host-workspace.json')
      await fsp.writeFile(statePath, '{corrupted', 'utf8')
      execFileSync(process.execPath, [HOOK_SCRIPT], {
        input: JSON.stringify({
          hookEventName: 'SessionStart',
          conversationId: 'c-r16-recover',
          cwd: traversal,
          workspacePaths: [traversal, repoA],
        }),
        encoding: 'utf8',
        env: { ...process.env, PLUGIN_DATA: dataDir },
      })
      const recovered = JSON.parse(await fsp.readFile(statePath, 'utf8')) as { cwd: string; workspacePaths: string[] }
      assert.equal(recovered.cwd, repoA)
      assert.deepEqual(recovered.workspacePaths, [repoA])

      await Promise.all(
        Array.from({ length: 6 }, (_, i) => {
          const child = execFileAsync(process.execPath, [HOOK_SCRIPT], {
            env: { ...process.env, PLUGIN_DATA: dataDir },
          })
          child.child.stdin?.end(
            JSON.stringify({
              hookEventName: 'SessionStart',
              conversationId: `c-r16-${i}`,
              cwd: i % 2 === 0 ? repoA : repoB,
            }),
          )
          return child
        }),
      )
      const parsed = JSON.parse(await fsp.readFile(statePath, 'utf8')) as { cwd: string }
      assert.ok(parsed.cwd === repoA || parsed.cwd === repoB)
      assert.deepEqual((await fsp.readdir(dataDir)).filter((f) => f.endsWith('.tmp')), [])

      const blockedDir = path.join(root, 'blocked_data')
      await fsp.mkdir(path.join(blockedDir, 'host-workspace.json'), { recursive: true })
      const blockedOut = execFileSync(process.execPath, [HOOK_SCRIPT], {
        input: JSON.stringify({ hookEventName: 'SessionStart', conversationId: 'c-block', cwd: repoA }),
        encoding: 'utf8',
        env: { ...process.env, PLUGIN_DATA: blockedDir },
      })
      assert.equal(blockedOut.trim(), '{}')
      assert.deepEqual((await fsp.readdir(blockedDir)).filter((f) => f.endsWith('.tmp')), [])
    })
  })

  it('context.ts 非空 refId 透传对齐 preflightCacheKey，空值保持 { cwd } 原样', async () => {
    const seen: Array<Record<string, unknown>> = []
    const cwd = path.resolve(REPO_ROOT)
    chooseWorkspace(cwd, 'stub')

    const makeDeps = (refId: string, opCtxRefId?: string) => {
      const tracker = {
        async preflight(handle: Record<string, unknown>) {
          seen.push(handle)
          return { ok: true }
        },
        async list() { return { ok: true, data: [] } },
      }
      const registry = {
        select: async () => ({
          backendId: 'stub',
          source: 'explicit',
          ref: { backend: 'stub', refId, name: refId, url: '' },
          pending: false,
        }),
        get: () => tracker,
        has: () => true,
        modules: () => [{ id: 'stub', budget: { kind: 'off-network', countsRequests: false, countsPoints: false, independentBuckets: false } }],
        describe: () => ({ backend: 'stub', refId, name: refId, url: '' }),
      }
      return {
        registry,
        decideBackend: makeDecideStub(registry),
        estimate: () => ({ points: 1, requests: 1, tickets: 0, withinCallCap: true, shards: 1, perShard: 60, text: '' }),
        costInputFrom: () => ({ tool: 'deck_context' }),
        backendCtx: opCtxRefId ? { refId: opCtxRefId } : {},
        handleFor: (s: { cwd?: string }) => ({ cwd: s?.cwd || '' }),
        canonicalKey: async (raw: string) => raw,
        workspaceKeyOf: () => 'ws-r16',
        toolTimeoutMs: 2000,
        toolMarginMs: 500,
        now: () => Date.now(),
      }
    }

    const exec = { agent: { session: { cwd, id: 's-r16' } } }
    const withRef = await createDeckContext(makeDeps('owner/r16')).run(exec, {}) as { ok: boolean }
    assert.equal(withRef.ok, true)
    assert.deepEqual(seen[0], { cwd, refId: 'owner/r16' })
    assert.equal(preflightCacheKey('stub', cwd, seen[0].refId), preflightCacheKey('stub', cwd, 'owner/r16'))

    await createDeckContext(makeDeps('   ')).run(exec, {})
    assert.deepEqual(seen[1], { cwd })
    assert.equal('refId' in seen[1], false)

    await createDeckContext(makeDeps('', 'org/ctx-r16')).run(exec, {})
    assert.deepEqual(seen[2], { cwd, refId: 'org/ctx-r16' })
  })
})

// ===========================================================================
// 3. 关键 UI 流程与安全渲染（R02–R08 / R11）
// ===========================================================================

describe('R16-3 安全 Markdown、卡片菜单、错误净化与核心 UI 契约联动冒烟（R02–R08 / R11）', () => {
  it('安全 Markdown 表格/嵌套任务清单/长 URL/XSS 拦截且无占位符泄露', () => {
    const md = [
      '## 真实标题',
      '| 名称 | 数量 |',
      '| :--- | ---: |',
      '| `a \\| b` | 2 |',
      '- [x] 主任务',
      '  - [ ] 子任务',
      '参考 https://example.com/very/long/path/alpha/beta/gamma 与 [安全](https://example.org/ok) 伪造\u0002A0\u0002',
      '[坏1](javascript:alert(1)) [坏2](data:text/html,<svg>) [坏3](vbscript:msg(1))',
      '![alt with `code`](https://example.com/pic.png) ![坏图](data:image/svg+xml,<svg onload=1>)',
      '````md',
      '## 代码内假标题',
      '````',
    ].join('\n')

    const headings = extractMarkdownHeadings(md)
    assert.equal(headings.length, 1)
    assert.equal(headings[0].text, '真实标题')

    const html = renderToStaticMarkup(renderSafeMarkdown({ md }))
    assert.ok(html.includes('class="ms-md-table-wrap"'))
    assert.ok(html.includes('<code class="ms-md-inline-code">a | b</code>'))
    assert.ok(html.includes('data-task-checked="true"'))
    assert.ok(html.includes('data-task-checked="false"'))
    assert.equal(/<label[^>]*>(?:(?!<\/label>).)*<ul/.test(html), false)
    assert.ok(html.includes('overflow-wrap:anywhere'))
    assert.equal(html.includes('href="javascript:'), false)
    assert.equal(html.includes('href="data:'), false)
    assert.equal(html.includes('href="vbscript:'), false)
    assert.equal(/<img[^>]*src="data:/i.test(html), false)
    assert.equal(html.includes('<svg'), false)
    assert.equal((html.match(/<img\b/g) ?? []).length, 1, '仅允许渲染安全 https 图片')
    assert.equal(html.includes('alt="alt with code"'), true)
    assert.equal(html.includes('\u0002'), false)
    assert.equal((html.match(/href="https:\/\/example\.org\/ok"/g) ?? []).length, 1, '伪造占位符不得复制安全链接')
    const cleanInlineHtml = renderToStaticMarkup(
      renderSafeMarkdown({ md: '[`code`](https://example.com) ![alt with `code`](https://example.com/a.png)' }),
    )
    assert.ok(cleanInlineHtml.includes('<code class="ms-md-inline-code">code</code></a>'))
    assert.ok(cleanInlineHtml.includes('alt="alt with code"'))
    assert.equal(cleanInlineHtml.includes('\u0002'), false)
    assert.equal(cleanInlineHtml.includes('A0'), false)
    assert.equal(/#[0-9a-f]{3,6}\b/i.test(html), false)
    assert.equal(sanitizeMarkdownUrl('javascript&#58;alert(1)', true), null)
    assert.equal(sanitizeMarkdownUrl('http://example.com/a.png', false), null)
  })

  it('CardMoreMenu 同屏互斥、外部点击收起不抢焦点、跳过组词态 Escape 并回焦', async () => {
    await withMiniDom(async ({ document, rootEl }) => {
      const { createRoot } = await import('react-dom/client')
      const clicked: string[] = []
      const root = createRoot(rootEl as unknown as Element)
      try {
        await React.act(async () => {
          root.render(
            React.createElement(
              'div',
              null,
              React.createElement(CardMoreMenu, {
                testId: 'r16-menu-a',
                ariaLabel: '菜单甲',
                items: [{ id: 'a1', label: '动作甲', testId: 'r16-item-a1', onClick: () => clicked.push('a1') }],
              }),
              React.createElement(CardMoreMenu, {
                testId: 'r16-menu-b',
                ariaLabel: '菜单乙',
                items: [{ id: 'b1', label: '动作乙', testId: 'r16-item-b1', onClick: () => clicked.push('b1') }],
              }),
              React.createElement('button', { type: 'button', 'data-testid': 'r16-outside' }, '外部'),
            ),
          )
        })

        const summaryA = rootEl.querySelector('[data-testid="r16-menu-a"]')!
        const summaryB = rootEl.querySelector('[data-testid="r16-menu-b"]')!
        const detailsA = summaryA.parentElement!
        const detailsB = summaryB.parentElement!
        const outsideBtn = rootEl.querySelector('[data-testid="r16-outside"]')!

        await React.act(async () => {
          detailsA.open = true
          detailsA.dispatchEvent(new MiniEvent('toggle'))
        })
        await React.act(async () => {
          detailsB.open = true
          detailsB.dispatchEvent(new MiniEvent('toggle'))
        })
        assert.equal(detailsA.open, false)
        assert.equal(detailsB.open, true)
        assert.equal(summaryA.getAttribute('aria-expanded'), 'false')
        assert.equal(summaryB.getAttribute('aria-expanded'), 'true')

        await React.act(async () => {
          document.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Escape', isComposing: true }))
        })
        assert.equal(detailsB.open, true)

        await React.act(async () => {
          document.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Escape' }))
        })
        assert.equal(detailsB.open, false)
        assert.equal(document.activeElement, summaryB)

        await React.act(async () => {
          detailsA.open = true
          detailsA.dispatchEvent(new MiniEvent('toggle'))
        })
        outsideBtn.focus()
        await React.act(async () => {
          outsideBtn.dispatchEvent(new MiniEvent('pointerdown', { bubbles: true }))
        })
        assert.equal(detailsA.open, false)
        assert.equal(document.activeElement, outsideBtn)

        await React.act(async () => {
          detailsA.open = true
          detailsA.dispatchEvent(new MiniEvent('toggle'))
          rootEl.querySelector('[data-testid="r16-item-a1"]')!.click()
        })
        assert.deepEqual(clicked, ['a1'])
        assert.equal(detailsA.open, false)
      } finally {
        await React.act(async () => { root.unmount() })
      }
    })
  })

  it('API 客户端中文错误净化覆盖超时、断连、取消、5xx 与重连原因', async () => {
    const raw502 = normalizeServerError({ error: { message: 'ECONNREFUSED 127.0.0.1:9000\n    at TCPConnectWrap' } }, 502)
    assert.match(raw502.message, /[\u4e00-\u9fff]/)
    assert.equal(/ECONNREFUSED|at TCP|HTTP/i.test(raw502.message), false)

    const reasons: string[] = []
    const api = createWebApiClient({
      backoffScheduleMs: [50],
      setTimeoutImpl: (() => 1 as unknown as ReturnType<typeof setTimeout>),
      clearTimeoutImpl: () => {},
      onConnectionChange: (status, detail) => {
        if (status === 'reconnecting' && detail?.reason) reasons.push(detail.reason)
      },
      fetchImpl: async (url) => {
        if (url.includes('settings.get')) throw Object.assign(new Error('ETIMEDOUT'), { name: 'TimeoutError' })
        if (url.includes('prefs.get')) throw new TypeError('Failed to fetch')
        return new Response('Bad Gateway', { status: 502 })
      },
    })
    try {
      const timeoutRes = await api.call('/api/v1/settings.get', undefined)
      assert.equal(timeoutRes.ok, false)
      assert.match(timeoutRes.error.message, /[\u4e00-\u9fff]/)
      assert.equal(/ETIMEDOUT|HTTP/i.test(timeoutRes.error.message), false)

      const netRes = await api.call('/api/v1/prefs.get', { key: 'k' })
      assert.equal(netRes.ok, false)
      assert.equal(/Failed to fetch/i.test(netRes.error.message), false)

      const httpRes = await api.call('/api/v1/logs.status', undefined)
      assert.equal(httpRes.ok, false)
      assert.equal(/502|Bad Gateway|HTTP/i.test(httpRes.error.message), false)

      const ac = new AbortController()
      ac.abort()
      const cancelRes = await api.call('/api/v1/logs.status', undefined, { signal: ac.signal })
      assert.equal(cancelRes.ok, false)
      assert.match(cancelRes.error.message, /[\u4e00-\u9fff]/)

      for (const reason of reasons) {
        assert.match(reason, /[\u4e00-\u9fff]/)
        assert.equal(/http-|network-error|ETIMEDOUT|Failed to fetch/i.test(reason), false)
      }
    } finally {
      api.dispose()
    }
    const disposedRes = await api.call('/api/v1/logs.status', undefined)
    assert.equal(disposedRes.ok, false)
    assert.equal(disposedRes.error.message.includes('API'), false)
  })

  it('主壳、检查页、设置页、内联组件与 DetailShell 关键契约联动冒烟', async () => {
    // 1) 主壳：工作区最短唯一后缀消歧 + AppShell 偏好/通知浮层互斥与 Escape 回焦
    const display = formatWorkspaceDisplayNames([
      { cwd: 'D:\\code\\repo\\feat-a', name: 'feat-a' },
      { cwd: 'D:\\code\\worktrees\\feat-a', name: 'feat-a' },
      { cwd: 'D:\\code\\solo', name: 'solo' },
    ])
    assert.deepEqual(display.map((d) => d.label), ['repo/feat-a', 'worktrees/feat-a', 'solo'])

    await withMiniDom(async ({ document, rootEl }) => {
      const { createRoot } = await import('react-dom/client')
      const store = createClientStore({ initialTab: 'board' })
      const wsA = 'D:\\code\\repo\\feat-a'
      const wsB = 'D:\\code\\worktrees\\feat-a'
      store.setWorkspaces([
        { cwd: wsA, name: 'feat-a', backendId: 'markdown', active: true },
        { cwd: wsB, name: 'feat-a', backendId: 'markdown', active: false },
      ], wsA)
      store.setActiveWorkspace(wsA, 'follow', 1)
      store.applyNotifications(wsA, {
        items: [{ id: 'hist-1', title: '历史同步提示', at: Date.now() - 60_000, read: false }],
        unreadCount: 1,
      })
      const apiStub = {
        getSwitchEpoch: () => 1,
        advanceSwitchEpoch: () => 2,
        getConnectionStatus: () => 'connected',
        subscribeConnection: () => () => {},
        subscribeRecovered: () => () => {},
        call: async () => ({ ok: false, error: { code: 'internal', message: 'stub' } }),
        snapshotChanges: async () => ({ ok: false, error: { code: 'internal', message: 'stub' } }),
        healthProbe: async () => ({ ok: false, error: { code: 'internal', message: 'stub' } }),
        dispose: () => {},
      } as unknown as ReturnType<typeof createWebApiClient>
      const hostStub: SidecarHostBridge = {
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
      const syncStub: SyncController = {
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

      const root = createRoot(rootEl as unknown as Element)
      try {
        await React.act(async () => {
          root.render(React.createElement(AppShell, {
            store,
            api: apiStub,
            host: hostStub,
            sync: syncStub,
            featureOverrides: { board: (() => React.createElement('div', { 'data-testid': 'r16-stub-tab' }, 'ok')) as unknown as React.ComponentType<never> },
          }))
          await flushTicks()
        })

        const options = rootEl.querySelectorAll('option')
        assert.deepEqual(options.map((o) => o.textContent), ['repo/feat-a', 'worktrees/feat-a'])

        const prefsBtn = rootEl.querySelector('[data-testid="prefs-popover-btn"]')!
        const notifBtn = rootEl.querySelector('[data-testid="notif-popover-btn"]')!
        const notifPopover = rootEl.querySelector('[data-testid="notif-popover"]')!

        await React.act(async () => { prefsBtn.click(); await flushTicks() })
        assert.equal(prefsBtn.getAttribute('aria-expanded'), 'true')

        await React.act(async () => { notifBtn.click(); await flushTicks() })
        assert.equal(prefsBtn.getAttribute('aria-expanded'), 'false')
        assert.equal(notifBtn.getAttribute('aria-expanded'), 'true')
        assert.equal(rootEl.querySelector('[data-testid="notif-current-status"]')?.getAttribute('data-degraded'), 'false')

        await React.act(async () => {
          store.setWorkspaceSyncState(wsA, 'degraded', '同步暂缓')
          await flushTicks()
        })
        assert.equal(rootEl.querySelector('[data-testid="notif-current-status"]')?.getAttribute('data-degraded'), 'true')

        await React.act(async () => {
          notifPopover.dispatchEvent(new MiniKeyboardEvent('keydown', { key: 'Escape', code: 'Escape' }))
          await flushTicks()
        })
        assert.equal(notifBtn.getAttribute('aria-expanded'), 'false')
        assert.equal(document.activeElement, notifBtn)
      } finally {
        await React.act(async () => { root.unmount() })
      }
    })

    // 2) 检查页：凭据预览脱敏、来源兜底、引导步骤与单条重检播报脱敏
    const preview = redactCredentialPreview(`Authorization: Bearer ${FAKE_GH_TOKEN} password=my-secret path=/repo/ok`)
    assert.equal(preview.includes(FAKE_GH_TOKEN), false)
    assert.equal(preview.includes('my-secret'), false)
    assert.ok(preview.includes('/repo/ok'))
    assert.equal(formatDetectSource('unknown_source', (k) => k, 'zh'), '其他来源')
    const guide = buildOnboardingGuideSteps({
      activeBackendId: null,
      candidates: [{ id: 'markdown', label: '本地文档', available: true, active: false, reason: '' }],
      steps: [],
      locale: 'zh',
    })
    assert.equal(guide.length, 3)
    const feedback = buildChecksRunFeedback({
      data: {
        cwd: '/ws',
        backendId: 'github',
        passed: 0,
        total: 1,
        items: [{ id: 'gh:authed', title: '登录状态', status: 'fail', detail: `token=${FAKE_GH_TOKEN}` }],
      },
      targetStep: { id: 'gh:authed', title: '登录状态', status: 'fail', tone: 'fail', detail: 'old', hint: '' },
      locale: 'zh',
      tr: (k) => k,
    })
    assert.equal(feedback.feedback.tone, 'fail')
    assert.equal(feedback.feedback.text.includes(FAKE_GH_TOKEN), false)

    // 3) 设置页：子页签键盘导航、组词态 Escape 过滤、模板草稿脏态与双语键可用
    assert.equal(resolveNextSubtabIndex(0, 'ArrowRight', 4), 1)
    assert.equal(resolveNextSubtabIndex(0, 'ArrowLeft', 4), 3)
    assert.equal(isCancelEscapeKey({ key: 'Escape', isComposing: true }), false)
    assert.equal(isCancelEscapeKey({ key: 'Escape' }), true)
    assert.equal(isTemplateDraftDirty('new', 'old'), true)
    assert.ok(tr('zh', 'cfg.tabNavLabel').length > 0 && tr('zh', 'cfg.tabNavLabel') !== 'cfg.tabNavLabel')
    assert.ok(tr('en', 'cfg.tabNavLabel').length > 0 && tr('en', 'cfg.tabNavLabel') !== 'cfg.tabNavLabel')

    // 4) 内联组件：工具栏键盘索引、后端名称可读化、偏好窄口、指令投递与宿主主题同步
    assert.equal(resolveToolbarNextIndex('ArrowRight', 2, 3), 0)
    assert.equal(formatBackendLabel('markdown'), '本地文档')
    assert.equal(Object.keys(buildStatusPrompts('demo')).length, 8)
    const unreachable = await requestPrefsNarrow({
      callServerTool: async () => ({ isError: true, structuredContent: { reason: 'sidecar-unreachable' } }),
    } as unknown as App, 'get')
    assert.deepEqual(unreachable, { ok: false, unreachable: true })

    const sent: string[] = []
    const dualOut = await deliverPromptViaApp({
      app: { sendMessage: async (msg: { content: Array<{ text: string }> }) => { sent.push(msg.content[0].text) } } as unknown as App,
      prompt: '检查进度',
      label: '查看进度',
      sendMode: 'send',
      canMessage: true,
      canContext: false,
    })
    assert.deepEqual(sent, ['检查进度'])
    assert.match(dualOut.message, /[\u4e00-\u9fff]/)

    const prevWin = (globalThis as { window?: unknown }).window
    const prevDoc = (globalThis as { document?: unknown }).document
    const dataset: Record<string, string> = {}
    let removed = false
    ;(globalThis as { window?: unknown }).window = {
      matchMedia: () => ({
        matches: true,
        addEventListener: () => {},
        removeEventListener: () => { removed = true },
      }),
    }
    ;(globalThis as { document?: unknown }).document = {
      documentElement: { dataset, style: { setProperty: () => {} }, classList: { toggle: () => {} } },
    }
    try {
      const theme = createHostThemeSync({} as unknown as App)
      assert.equal(dataset.theme, 'dark')
      theme.syncHost({ theme: 'light' })
      assert.equal(dataset.theme, 'light')
      theme.dispose()
      assert.equal(removed, true)
    } finally {
      if (prevWin === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWin
      if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document
      else (globalThis as { document?: unknown }).document = prevDoc
    }

    // 5) DetailShell：返回按钮无障碍属性、吸顶与单行省略截断
    const detailHtml = renderToStaticMarkup(
      React.createElement(
        DetailShell,
        {
          testId: 'r16-detail',
          backTestId: 'r16-back',
          backLabel: '← 返回列表',
          headerTitle: '窄侧栏超长标题单行省略验证',
          onBack: () => {},
        },
        React.createElement('p', null, '详情正文'),
      ),
    )
    assert.ok(detailHtml.includes('aria-label="返回列表"'))
    assert.ok(detailHtml.includes('position:sticky'))
    assert.ok(detailHtml.includes('text-overflow:ellipsis'))
    assert.equal(/#[0-9a-f]{3,6}\b/i.test(detailHtml), false)
  })
})
