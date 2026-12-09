/**
 * src/antigravity/ui-bridge.ts —— Antigravity MCP App 客户端桥接层
 *
 * 将原有 React 面板（src/client/*）无缝接入 Antigravity MCP App 运行时：
 *   1. 通过 @modelcontextprotocol/ext-apps 的 App 类完成握手、主题同步与宿主能力检测
 *   2. 将 host.call('wf.xxx', args) 透明映射为 app.callServerTool('deck_ui_rpc')
 *   3. 拦截 localStorage 并通过 deck_ui_storage 持久化到 ${PLUGIN_DATA}
 *   4. 将提示词注入映射到 app.sendMessage（直发）或 app.updateModelContext（附上下文），
 *      将「在新会话打开」映射到 target: "new" 并发会话，并在全局视图优雅降级为复制剪贴板
 *   5. 拦截外链跳转（app.openLink）与本地文件打开（com.google.antigravity/toggle-aux-pane）
 *   6. 提供轻量虚拟槽位（slots / sidebarRightTabs / locale / sessions / workspaces），
 *      零改造挂载原有 DeckSidebarTab、StatusBar 与 SettingsPage 三大视图组件
 */

import * as React from 'react'
import * as ReactDOM from 'react-dom'
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps'
import { z } from 'zod'

export type SendMode = 'send' | 'context'
export type WorkspaceView = 'aux_pane' | 'global'
export type WorkspaceMode = 'follow' | 'pinned'

export interface WorkspaceOption {
  cwd: string
  name: string
  source: 'host' | 'mcp-root' | 'pinned' | 'recent' | 'active'
}

export interface WorkspaceSnapshot {
  activeCwd: string
  hostCwd: string
  mode: WorkspaceMode
  view: WorkspaceView
  workspaces: WorkspaceOption[]
}

export interface InitialDeckPayload {
  version?: string
  activeCwd?: string
  hostCwd?: string
  mode?: WorkspaceMode
  workspaces?: WorkspaceOption[]
  initialTab?: string
  initialIssueNumber?: number
}

export interface CapturedDeckComponents {
  DeckSidebarTab: React.ComponentType<any> | null
  StatusBar: React.ComponentType<any> | null
  SettingsPage: React.ComponentType<any> | null
}

export interface AntigravityUiBridge {
  app: App
  host: { call(method: string, args?: Record<string, unknown>): Promise<any> }
  styles: { insert(css: string): void }
  timer: {
    timeout(fn: () => void, ms?: number): () => void
    setTimeout(fn: () => void, ms?: number): () => void
    interval(fn: () => void, ms?: number): () => void
    setInterval(fn: () => void, ms?: number): () => void
  }
  ctx: any
  components: CapturedDeckComponents
  getTheme(): 'light' | 'dark'
  getSendMode(): SendMode
  setSendMode(mode: SendMode): void
  getCapabilities(): { canMessage: boolean; canContext: boolean; canOpenLink: boolean }
  getViewMode(): WorkspaceView
  getWorkspaceMode(): WorkspaceMode
  getHostCwd(): string
  getActiveCwd(): string
  setActiveCwd(cwd: string): void
  getLocale(): string
  setLocale(lang: string): void
  deliverPrompt(text: string, opts?: { newSession?: boolean; label?: string }): Promise<{ ok: boolean; via: string }>
  openExternalOrFile(target: string): Promise<void>
  listWorkspaces(): Promise<WorkspaceSnapshot>
  selectWorkspace(cwd: string): Promise<WorkspaceSnapshot>
  unpinWorkspace(): Promise<WorkspaceSnapshot>
  subscribe(fn: () => void): () => void
  onInitialPayload(fn: (payload: InitialDeckPayload) => void): () => void
  onOpenPanel(fn: () => void): () => void
}

const SEND_MODE_STORAGE_KEY = 'matt-deck:antigravity-send-mode'
const LOCALE_STORAGE_KEY = 'matt-deck:antigravity-locale'

function toFileUri(localPath: string): string {
  const raw = String(localPath || '').trim()
  if (/^file:\/\//i.test(raw)) return raw
  const norm = raw.replace(/\\/g, '/')
  if (/^[A-Za-z]:\//.test(norm)) {
    return 'file:///' + encodeURI(norm)
  }
  return 'file://' + encodeURI(norm.startsWith('/') ? norm : '/' + norm)
}

function createMemoryStorageShim(
  initialEntries: Record<string, string>,
  onSet: (k: string, v: string) => void,
  onRemove: (k: string) => void,
): Storage {
  const map = new Map<string, string>(Object.entries(initialEntries || {}))
  return {
    get length() {
      return map.size
    },
    clear() {
      for (const k of Array.from(map.keys())) {
        map.delete(k)
        onRemove(k)
      }
    },
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) as string) : null
    },
    key(index: number): string | null {
      const keys = Array.from(map.keys())
      return index >= 0 && index < keys.length ? keys[index] : null
    },
    removeItem(key: string): void {
      map.delete(key)
      onRemove(key)
    },
    setItem(key: string, value: string): void {
      const str = String(value)
      map.set(key, str)
      onSet(key, str)
    },
  }
}

export async function createAntigravityUiBridge(
  mountClientPlugin: (deps: {
    React: typeof React
    RDOM: typeof ReactDOM
    host: any
    styles: any
    timer: any
    ctx: any
    localStorage: Storage
    sessionStorage: Storage
  }) => void,
): Promise<AntigravityUiBridge> {
  const app = new App({ name: 'MattSkillsDeck', version: '2.0.0' }, {})

  let currentTheme: 'light' | 'dark' = 'dark'
  let activeCwd = ''
  let hostCwd = ''
  let workspaceMode: WorkspaceMode = 'follow'
  let knownWorkspaces: WorkspaceOption[] = []
  let currentLocale = 'zh'
  let userPickedLocale = false
  let sendMode: SendMode = 'send'
  const listeners = new Set<() => void>()
  const payloadListeners = new Set<(p: InitialDeckPayload) => void>()
  const openPanelListeners = new Set<() => void>()
  let lastInitialPayload: InitialDeckPayload | null = null
  let syncWorkspacesNow: (() => Promise<WorkspaceSnapshot>) | null = null

  const notify = () => {
    for (const fn of listeners) {
      try { fn() } catch {}
    }
  }

  const applyThemeFromContext = (hostCtx: any) => {
    if (!hostCtx) return
    if (hostCtx.theme === 'light' || hostCtx.theme === 'dark') {
      currentTheme = hostCtx.theme
      try { applyDocumentTheme(hostCtx.theme) } catch {}
      document.documentElement.dataset.theme = hostCtx.theme
      document.documentElement.classList.toggle('dark', hostCtx.theme === 'dark')
      document.documentElement.classList.toggle('light', hostCtx.theme === 'light')
      if (document.body) {
        if (hostCtx.theme === 'dark') document.body.setAttribute('data-ds-dark-theme', '')
        else document.body.removeAttribute('data-ds-dark-theme')
      }
    }
    if (hostCtx.styles?.variables) {
      try { applyHostStyleVariables(hostCtx.styles.variables) } catch {}
    }
    if (typeof hostCtx.locale === 'string' && hostCtx.locale && !userPickedLocale) {
      currentLocale = hostCtx.locale.toLowerCase().startsWith('en') ? 'en' : 'zh'
    }
    notify()
  }

  // 在 connect() 之前先注册全部回调，避免错过宿主首帧推送
  app.ontoolresult = (result: any) => {
    const sc = result?.structuredContent as InitialDeckPayload | undefined
    if (sc && typeof sc === 'object') {
      lastInitialPayload = sc
      if (typeof sc.activeCwd === 'string' && sc.activeCwd) {
        activeCwd = sc.activeCwd
      }
      if (typeof sc.hostCwd === 'string') {
        hostCwd = sc.hostCwd
      }
      if (sc.mode === 'follow' || sc.mode === 'pinned') {
        workspaceMode = sc.mode
      }
      if (Array.isArray(sc.workspaces)) {
        knownWorkspaces = sc.workspaces
      }
      for (const fn of payloadListeners) {
        try { fn(sc) } catch {}
      }
      notify()
    }
  }

  app.onhostcontextchanged = (hostCtx: any) => {
    applyThemeFromContext(hostCtx)
    if (syncWorkspacesNow) {
      void syncWorkspacesNow().catch(() => {})
    }
  }

  await app.connect()
  applyThemeFromContext(app.getHostContext())

  // 工具调用封装（统一走 app.callServerTool）
  const callAppTool = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const res = await app.callServerTool({ name, arguments: args })
    if (res?.isError) {
      const firstText = Array.isArray(res.content)
        ? res.content.find((c: any) => c?.type === 'text')?.text
        : ''
      throw new Error(String((res.structuredContent as any)?.error || firstText || `工具调用失败：${name}`))
    }
    return res?.structuredContent
  }

  // 预加载持久化偏好并安装内存 localStorage 垫片（MCP App 独立 origin 不保留浏览器 localStorage）
  let persistedPrefs: Record<string, string> = {}
  try {
    const loaded = await callAppTool('deck_ui_storage', { op: 'load' })
    if (loaded?.entries && typeof loaded.entries === 'object') {
      persistedPrefs = loaded.entries as Record<string, string>
    }
  } catch {}

  const storageShim = createMemoryStorageShim(
    persistedPrefs,
    (k, v) => {
      void callAppTool('deck_ui_storage', { op: 'set', key: k, value: v }).catch(() => {})
    },
    (k) => {
      void callAppTool('deck_ui_storage', { op: 'remove', key: k }).catch(() => {})
    },
  )

  const sessionStorageShim = createMemoryStorageShim(
    {},
    () => {},
    () => {},
  )

  try {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get: () => storageShim,
    })
  } catch {}
  try {
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      get: () => sessionStorageShim,
    })
  } catch {}

  const savedSendMode = storageShim.getItem(SEND_MODE_STORAGE_KEY)
  if (savedSendMode === 'send' || savedSendMode === 'context') {
    sendMode = savedSendMode
  }
  const savedLocale = storageShim.getItem(LOCALE_STORAGE_KEY)
  if (savedLocale === 'zh' || savedLocale === 'en') {
    currentLocale = savedLocale
    userPickedLocale = true
  }

  const getCapabilities = () => {
    const caps = (app.getHostCapabilities?.() || {}) as Record<string, unknown>
    return {
      canMessage: Boolean(caps.message),
      canContext: Boolean(caps.updateModelContext),
      canOpenLink: Boolean(caps.openLinks),
    }
  }

  // 根据宿主开放能力可靠区分当前视图：aux_pane 具备对话发送/上下文能力，global 全页无绑定对话
  const getViewMode = (): WorkspaceView => {
    const caps = getCapabilities()
    return caps.canMessage || caps.canContext ? 'aux_pane' : 'global'
  }

  const applyWorkspaceSnapshot = (res: any): WorkspaceSnapshot => {
    const view = getViewMode()
    const nextActive = typeof res?.activeCwd === 'string' ? res.activeCwd : ''
    const nextHost = typeof res?.hostCwd === 'string' ? res.hostCwd : ''
    const nextMode: WorkspaceMode = res?.mode === 'pinned' ? 'pinned' : 'follow'
    const nextList: WorkspaceOption[] = Array.isArray(res?.workspaces) ? res.workspaces : knownWorkspaces

    const changed =
      nextActive !== activeCwd ||
      nextHost !== hostCwd ||
      nextMode !== workspaceMode ||
      nextList.length !== knownWorkspaces.length ||
      nextList.some((w, i) => w.cwd !== knownWorkspaces[i]?.cwd || w.source !== knownWorkspaces[i]?.source)

    activeCwd = nextActive
    hostCwd = nextHost
    workspaceMode = nextMode
    knownWorkspaces = nextList
    if (changed) notify()

    return {
      activeCwd,
      hostCwd,
      mode: workspaceMode,
      view,
      workspaces: knownWorkspaces,
    }
  }

  const fetchWorkspaces = async (): Promise<WorkspaceSnapshot> => {
    const view = getViewMode()
    const res = await callAppTool('deck_ui_workspaces', { op: 'list', view })
    return applyWorkspaceSnapshot(res)
  }
  syncWorkspacesNow = fetchWorkspaces

  // 拉取初始工作区（aux_pane 默认自动跟随当前对话项目，global 默认最近使用记录）
  try {
    await fetchWorkspaces()
  } catch {}

  const copyToClipboard = async (text: string): Promise<boolean> => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        return true
      }
    } catch {}
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(ta)
      return ok
    } catch {
      return false
    }
  }

  const deliverPrompt = async (
    text: string,
    opts?: { newSession?: boolean; label?: string },
  ): Promise<{ ok: boolean; via: string }> => {
    const clean = String(text || '').trim()
    if (!clean) return { ok: false, via: 'empty' }
    const caps = getCapabilities()

    // 新会话并发处理（多 Issue 并发执行）
    if (opts?.newSession && caps.canMessage) {
      try {
        await (app as any).sendMessage({
          role: 'user',
          content: [{ type: 'text', text: clean }],
          _meta: {
            'com.google.antigravity/message': { target: 'new' },
          },
        })
        return { ok: true, via: 'new-session' }
      } catch {}
    }

    // 附为上下文胶囊（用户可继续编辑再发送）
    if (sendMode === 'context' && caps.canContext) {
      try {
        const label = opts?.label || clean.split(/\r?\n/)[0].slice(0, 48)
        await (app as any).updateModelContext({
          content: [
            {
              type: 'text',
              text: clean,
              _meta: {
                'com.google.antigravity/ui': { label },
              },
            },
          ],
        })
        return { ok: true, via: 'context' }
      } catch {}
    }

    // 直接发送到当前对话
    if (caps.canMessage) {
      try {
        await app.sendMessage({
          role: 'user',
          content: [{ type: 'text', text: clean }],
        })
        return { ok: true, via: 'message' }
      } catch {}
    }

    // 全局视图或无对话能力时：退回附上下文或剪贴板
    if (caps.canContext) {
      try {
        await (app as any).updateModelContext({
          content: [{ type: 'text', text: clean }],
        })
        return { ok: true, via: 'context' }
      } catch {}
    }

    const copied = await copyToClipboard(clean)
    return { ok: copied, via: copied ? 'clipboard' : 'failed' }
  }

  const openExternalOrFile = async (target: string): Promise<void> => {
    const raw = String(target || '').trim()
    if (!raw) return
    if (/^https?:\/\//i.test(raw)) {
      try {
        await app.openLink({ url: raw })
        return
      } catch {}
    }
    try {
      const uri = toFileUri(raw)
      await app.request(
        {
          method: 'com.google.antigravity/toggle-aux-pane',
          params: { tabType: 'fileView', uri },
        },
        z.object({ isError: z.boolean().optional() }).passthrough(),
      )
    } catch {
      await copyToClipboard(raw)
    }
  }

  // 拦截 window.open，让原有组件中所有外链跳转自动走 Antigravity openLink / toggle-aux-pane
  const origWindowOpen = window.open?.bind(window)
  window.open = ((url?: string | URL) => {
    if (url) {
      void openExternalOrFile(String(url))
      return null
    }
    return origWindowOpen ? origWindowOpen() : null
  }) as typeof window.open

  // 宿主 RPC 代理：兼容原有 host.call('wf.xxx', args) 与 skill.readDoc
  const host = {
    async call(method: string, args?: Record<string, unknown>) {
      const cleanArgs = args && typeof args === 'object' ? { ...args } : {}
      if (!cleanArgs.cwd && activeCwd) {
        cleanArgs.cwd = activeCwd
      }
      // 拦截打开本地路径，优先在 Antigravity 侧栏文件视图中打开
      if (method === 'wf.openPath' && typeof cleanArgs.path === 'string' && cleanArgs.path) {
        await openExternalOrFile(cleanArgs.path)
        return { ok: true }
      }
      const res = await callAppTool('deck_ui_rpc', { method, args: cleanArgs })
      return res?.value
    },
  }

  const styles = {
    insert(css: string) {
      if (!css || typeof document === 'undefined') return
      const el = document.createElement('style')
      el.setAttribute('data-matt-deck-style', '1')
      el.textContent = String(css)
      document.head.appendChild(el)
    },
  }

  const timer = {
    timeout(fn: () => void, ms?: number) {
      const id = window.setTimeout(fn, ms ?? 0)
      return () => window.clearTimeout(id)
    },
    setTimeout(fn: () => void, ms?: number) {
      const id = window.setTimeout(fn, ms ?? 0)
      return () => window.clearTimeout(id)
    },
    interval(fn: () => void, ms?: number) {
      const id = window.setInterval(fn, ms ?? 1000)
      return () => window.clearInterval(id)
    },
    setInterval(fn: () => void, ms?: number) {
      const id = window.setInterval(fn, ms ?? 1000)
      return () => window.clearInterval(id)
    },
  }

  // 捕获原有 panelAssembly 注册的三大 React 组件
  const components: CapturedDeckComponents = {
    DeckSidebarTab: null,
    StatusBar: null,
    SettingsPage: null,
  }

  const slotsService = {
    inject(_slotName: string, factory: () => (() => void) | void) {
      try { factory() } catch {}
      return () => {}
    },
    register(meta: { name?: string; key?: string }, Comp: React.ComponentType<any>) {
      if (meta?.name === 'sidebar.right.pane.tab') {
        components.DeckSidebarTab = Comp
      } else if (meta?.name === 'conversation.input.dock') {
        components.StatusBar = Comp
      } else if (meta?.name === 'settings.section' || meta?.name === 'settings.plugins.tab') {
        components.SettingsPage = Comp
      }
      return () => {}
    },
  }

  const localeDicts: Record<string, Record<string, Record<string, string>>> = {}
  const localeListeners = new Set<() => void>()
  const localeService = {
    getSnapshot() {
      return {
        active: currentLocale,
        locales: [
          { id: 'zh', label: '中文', fallback: 'en' },
          { id: 'en', label: 'English', fallback: 'zh' },
        ],
      }
    },
    addLanguage() {
      return () => {}
    },
    register(ns: string, loc: string, dict: Record<string, string>) {
      if (!localeDicts[ns]) localeDicts[ns] = {}
      localeDicts[ns][loc] = { ...(localeDicts[ns][loc] || {}), ...(dict || {}) }
      return () => {}
    },
    bind(ns: string) {
      return (key: string, params?: Record<string, unknown>) => {
        const primary = localeDicts[ns]?.[currentLocale]?.[key]
        const fallback = localeDicts[ns]?.[currentLocale === 'zh' ? 'en' : 'zh']?.[key]
        let out = primary ?? fallback ?? key
        if (params && typeof params === 'object') {
          for (const [k, v] of Object.entries(params)) {
            out = out.replace(new RegExp(`\\{\\s*${k}\\s*\\}`, 'g'), String(v ?? ''))
          }
        }
        return out
      }
    },
    subscribe(fn: () => void) {
      localeListeners.add(fn)
      return () => { localeListeners.delete(fn) }
    },
  }

  // 会话与工作区垫片：让「在新会话打开」直接新开 Antigravity 并行会话
  const sessionsService = {
    getSnapshot() {
      const sid = activeCwd ? `ag-ws:${activeCwd}` : 'ag-ws:default'
      return {
        current: sid,
        items: activeCwd ? [{ id: sid, cwd: activeCwd, blank: false }] : [],
        byId: activeCwd ? { [sid]: { id: sid, cwd: activeCwd, blank: false } } : {},
      }
    },
    list() {
      const sid = activeCwd ? `ag-ws:${activeCwd}` : 'ag-ws:default'
      return activeCwd ? [{ id: sid, cwd: activeCwd, blank: false }] : []
    },
    async create(_opts?: Record<string, unknown>) {
      return `ag-new-${Date.now()}`
    },
    open(_sid: string) {},
    scope(sid: string) {
      const isNew = String(sid || '').startsWith('ag-new-')
      return {
        get(k: string) {
          if (k === 'inputActions') {
            return {
              setDraft: (draft: string) => {
                void deliverPrompt(draft, { newSession: isNew })
              },
            }
          }
          return undefined
        },
        session: {
          rename: async () => {},
        },
      }
    },
    sessionOf() {
      return { rename: async () => {} }
    },
  }

  const workspacesService = {
    getSnapshot() {
      const items: Array<{ id: string; path: string; cwd: string; name?: string }> = []
      const seen = new Set<string>()
      const add = (p: string, name?: string) => {
        if (!p) return
        const key = p.toLowerCase()
        if (seen.has(key)) return
        seen.add(key)
        items.push({ id: `ag-ws-${items.length}`, path: p, cwd: p, name })
      }
      if (activeCwd) add(activeCwd)
      for (const w of knownWorkspaces) add(w.cwd, w.name)
      return { items }
    },
    async create(arg?: { path?: string; cwd?: string }) {
      return { id: 'ag-workspace-active', path: arg?.path || arg?.cwd || activeCwd }
    },
  }

  const notifyOpenPanel = () => {
    for (const fn of openPanelListeners) {
      try { fn() } catch {}
    }
  }

  const sidebarRightService = {
    open: () => { notifyOpenPanel() },
    close: () => {},
    toggle: () => { notifyOpenPanel() },
    openTab: (_kind?: string, _opts?: Record<string, unknown>) => {
      notifyOpenPanel()
      return true
    },
    openTabIn: (_sid?: string, _kind?: string, _opts?: Record<string, unknown>) => {
      notifyOpenPanel()
      return true
    },
  }

  const services = new Map<string, any>([
    ['slots', slotsService],
    ['sidebarRightTabs', { register: () => () => {} }],
    ['sidebarRight', sidebarRightService],
    ['locale', localeService],
    ['i18n', localeService],
    ['sessions', sessionsService],
    ['workspaces', workspacesService],
    ['uiWorkspace', { getSnapshot: () => ({ cwd: activeCwd }) }],
  ])

  const ctx = {
    get(key: string) {
      return services.get(key)
    },
    inject(_keys: string[], fn: () => void) {
      try { fn() } catch {}
      return () => {}
    },
    effect(fn: () => (() => void) | void) {
      try { fn() } catch {}
      return () => {}
    },
  }

  // 挂载原版 src/client/index.ts 插件，收集三大组件与全部样式（显式传入沙箱安全的 storage 垫片）
  mountClientPlugin({
    React,
    RDOM: ReactDOM,
    host,
    styles,
    timer,
    ctx,
    localStorage: storageShim,
    sessionStorage: sessionStorageShim,
  })

  return {
    app,
    host,
    styles,
    timer,
    ctx,
    components,
    getTheme: () => currentTheme,
    getSendMode: () => sendMode,
    setSendMode(mode: SendMode) {
      sendMode = mode
      storageShim.setItem(SEND_MODE_STORAGE_KEY, mode)
      notify()
    },
    getCapabilities,
    getViewMode,
    getWorkspaceMode: () => workspaceMode,
    getHostCwd: () => hostCwd,
    getActiveCwd: () => activeCwd,
    setActiveCwd(cwd: string) {
      activeCwd = cwd
      notify()
    },
    getLocale: () => currentLocale,
    setLocale(lang: string) {
      currentLocale = lang === 'en' ? 'en' : 'zh'
      userPickedLocale = true
      storageShim.setItem(LOCALE_STORAGE_KEY, currentLocale)
      for (const fn of localeListeners) {
        try { fn() } catch {}
      }
      notify()
    },
    deliverPrompt,
    openExternalOrFile,
    listWorkspaces: fetchWorkspaces,
    async selectWorkspace(cwd: string) {
      const view = getViewMode()
      const op = view === 'global' ? 'select' : 'pin'
      const res = await callAppTool('deck_ui_workspaces', { op, cwd, view })
      return applyWorkspaceSnapshot(res)
    },
    async unpinWorkspace() {
      const view = getViewMode()
      const res = await callAppTool('deck_ui_workspaces', { op: 'unpin', view })
      return applyWorkspaceSnapshot(res)
    },
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    onInitialPayload(fn: (payload: InitialDeckPayload) => void) {
      payloadListeners.add(fn)
      if (lastInitialPayload) {
        try { fn(lastInitialPayload) } catch {}
      }
      return () => { payloadListeners.delete(fn) }
    },
    onOpenPanel(fn: () => void) {
      openPanelListeners.add(fn)
      return () => { openPanelListeners.delete(fn) }
    },
  }
}
