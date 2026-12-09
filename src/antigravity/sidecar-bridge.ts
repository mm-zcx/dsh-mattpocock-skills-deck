/**
 * src/antigravity/sidecar-bridge.ts —— Antigravity 原生 Sidecar 前端桥接层
 *
 * 实现与 ui-bridge.ts 完全同构的 AntigravityUiBridge 接口，零改造复用 DeckShell 与原版 React 面板，
 * 同时接入 Sidecar 独有的宿主实时工作区推送通道：
 *   1. window.sidecar.getWorkspaceUris() + window.sidecar.onWorkspaceChange()
 *      —— 切换任意项目或任意历史空闲对话时，宿主瞬间推送最新 workspaceUris，右侧面板毫秒级切仓
 *   2. window.sidecar.fetch('/api/rpc' | '/api/storage' | '/api/workspaces')
 *      —— 携带 X-Sidecar-Token 与本地 Node 后端通信
 *   3. window.sidecar.agent.sendMessage / startConversation 与 window.sidecar.ui.addArtifactComment
 *      —— 点击任务按钮可直发当前对话、附为上下文胶囊或新开并行会话
 *   4. 基于 --background 亮度的实时浅/深色主题同步（与 Antigravity 内置 swarm_board 同口径）
 */

import * as React from 'react'
import * as ReactDOM from 'react-dom'

export type SendMode = 'send' | 'context'
export type WorkspaceView = 'aux_pane' | 'global'
export type WorkspaceMode = 'follow' | 'pinned'

export interface WorkspaceOption {
  cwd: string
  name: string
  source: 'host' | 'mcp-root' | 'recent' | 'active'
}

export interface WorkspaceSnapshot {
  activeCwd: string
  hostCwd: string
  mode?: WorkspaceMode
  view: WorkspaceView
  workspaces: WorkspaceOption[]
}

export interface InitialDeckPayload {
  version?: string
  activeCwd?: string
  hostCwd?: string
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
  app?: unknown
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
  getWorkspaceMode?(): WorkspaceMode
  getHostCwd(): string
  getActiveCwd(): string
  setActiveCwd(cwd: string): void
  getLocale(): string
  setLocale(lang: string): void
  deliverPrompt(text: string, opts?: { newSession?: boolean; label?: string }): Promise<{ ok: boolean; via: string }>
  openExternalOrFile(target: string): Promise<void>
  listWorkspaces(): Promise<WorkspaceSnapshot>
  selectWorkspace(cwd: string): Promise<WorkspaceSnapshot>
  syncToHostWorkspace(): Promise<WorkspaceSnapshot>
  subscribe(fn: () => void): () => void
  onInitialPayload(fn: (payload: InitialDeckPayload) => void): () => void
  onOpenPanel(fn: () => void): () => void
}

interface SidecarWindowApi {
  conversationId?: string | null
  fetch?: (url: string, options?: RequestInit) => Promise<Response>
  getWorkspaceUris?: () => Promise<string[]>
  onWorkspaceChange?: (listener: (uris: string[]) => void) => () => void
  agent?: {
    sendMessage?: (message: string, convId?: string | null) => Promise<any>
    startConversation?: (message: string, title?: string) => Promise<any>
    getConversationMetadata?: (convId?: string | null) => Promise<any>
  }
  ui?: {
    toggleAuxPane?: (request: Record<string, unknown>) => void
    toggleConversation?: (convId: string, options?: Record<string, unknown>) => void
    addArtifactComment?: (payload: Record<string, unknown>) => void
    setTabTitle?: (title: string | null) => void
  }
}

declare global {
  interface Window {
    sidecar?: SidecarWindowApi
  }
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

function samePath(a: string, b: string): boolean {
  if (!a || !b) return false
  return a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase()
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

function detectThemeFromHostCss(): 'light' | 'dark' {
  try {
    const probe = document.createElement('span')
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f7f7f8)'
    document.documentElement.appendChild(probe)
    const c = getComputedStyle(probe).color
    probe.remove()
    const nums = (c.match(/[\d.]+/g) || []).map(Number)
    if (nums.length >= 3) {
      const scale = c.startsWith('color(') ? 1 : 255
      const [r, g, b] = nums.slice(0, 3).map((v) => v / scale)
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
      return lum < 0.5 ? 'dark' : 'light'
    }
  } catch {}
  try {
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'dark'
    }
  } catch {}
  return 'light'
}

export async function createSidecarUiBridge(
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
  const sidecar: SidecarWindowApi = window.sidecar || {}
  const secureFetch = (url: string, options?: RequestInit) => {
    if (typeof sidecar.fetch === 'function') {
      return sidecar.fetch(url, options)
    }
    return fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options?.headers || {}),
      },
    })
  }

  const postJson = async (url: string, body: Record<string, unknown>): Promise<any> => {
    const res = await secureFetch(url, {
      method: 'POST',
      body: JSON.stringify(body),
    })
    const text = await res.text()
    let data: any = null
    try {
      data = text ? JSON.parse(text) : {}
    } catch {
      throw new Error(text || `请求失败（HTTP ${res.status}）`)
    }
    if (!res.ok || data?.ok === false) {
      throw new Error(String(data?.error || `请求失败（HTTP ${res.status}）`))
    }
    return data
  }

  let currentTheme: 'light' | 'dark' = detectThemeFromHostCss()
  let activeCwd = ''
  let hostCwd = ''
  let pinnedLocally = false
  let latestHostUris: string[] = []
  let knownWorkspaces: WorkspaceOption[] = []
  let currentLocale = 'zh'
  let sendMode: SendMode = 'send'
  const listeners = new Set<() => void>()
  const payloadListeners = new Set<(p: InitialDeckPayload) => void>()
  const openPanelListeners = new Set<() => void>()

  const notify = () => {
    for (const fn of listeners) {
      try { fn() } catch {}
    }
  }

  const syncTheme = () => {
    const next = detectThemeFromHostCss()
    currentTheme = next
    document.documentElement.dataset.theme = next
    document.documentElement.classList.toggle('dark', next === 'dark')
    document.documentElement.classList.toggle('light', next === 'light')
    if (document.body) {
      if (next === 'dark') document.body.setAttribute('data-ds-dark-theme', '')
      else document.body.removeAttribute('data-ds-dark-theme')
    }
    notify()
  }

  syncTheme()
  try {
    const mo = new MutationObserver(() => syncTheme())
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
  } catch {}

  // 预加载持久化偏好并安装内存 localStorage 垫片
  let persistedPrefs: Record<string, string> = {}
  try {
    const loaded = await postJson('/api/storage', { op: 'load' })
    if (loaded?.entries && typeof loaded.entries === 'object') {
      persistedPrefs = loaded.entries as Record<string, string>
    }
  } catch {}

  const storageShim = createMemoryStorageShim(
    persistedPrefs,
    (k, v) => {
      void postJson('/api/storage', { op: 'set', key: k, value: v }).catch(() => {})
    },
    (k) => {
      void postJson('/api/storage', { op: 'remove', key: k }).catch(() => {})
    },
  )

  const sessionStorageShim = createMemoryStorageShim({}, () => {}, () => {})

  try {
    Object.defineProperty(window, 'localStorage', { configurable: true, get: () => storageShim })
  } catch {}
  try {
    Object.defineProperty(window, 'sessionStorage', { configurable: true, get: () => sessionStorageShim })
  } catch {}

  const savedSendMode = storageShim.getItem(SEND_MODE_STORAGE_KEY)
  if (savedSendMode === 'send' || savedSendMode === 'context') {
    sendMode = savedSendMode
  }
  const savedLocale = storageShim.getItem(LOCALE_STORAGE_KEY)
  if (savedLocale === 'zh' || savedLocale === 'en') {
    currentLocale = savedLocale
  }

  const applyWorkspaceSnapshot = (res: any, adoptActive: boolean): WorkspaceSnapshot => {
    const serverActive = typeof res?.activeCwd === 'string' ? res.activeCwd : ''
    const nextHost = typeof res?.hostCwd === 'string' ? res.hostCwd : ''
    const nextList: WorkspaceOption[] = Array.isArray(res?.workspaces) ? res.workspaces : knownWorkspaces
    const nextActive = adoptActive || !activeCwd ? serverActive || activeCwd : activeCwd

    if (pinnedLocally && nextHost && samePath(nextActive, nextHost)) {
      pinnedLocally = false
    }

    const changed =
      nextActive !== activeCwd ||
      nextHost !== hostCwd ||
      nextList.length !== knownWorkspaces.length ||
      nextList.some((w, i) => w.cwd !== knownWorkspaces[i]?.cwd || w.source !== knownWorkspaces[i]?.source)

    activeCwd = nextActive
    hostCwd = nextHost
    knownWorkspaces = nextList
    if (changed) notify()

    return {
      activeCwd,
      hostCwd,
      mode: pinnedLocally ? 'pinned' : 'follow',
      view: 'aux_pane',
      workspaces: knownWorkspaces,
    }
  }

  const resolveFromHostUris = async (uris: string[], forceAdopt: boolean): Promise<WorkspaceSnapshot> => {
    latestHostUris = Array.isArray(uris) ? [...uris] : []
    const res = await postJson('/api/workspaces', {
      op: forceAdopt || !pinnedLocally ? 'syncHost' : 'resolve',
      workspaceUris: latestHostUris,
      conversationId: sidecar.conversationId || '',
      ...(pinnedLocally && !forceAdopt && activeCwd ? { cwd: activeCwd } : {}),
    })
    return applyWorkspaceSnapshot(res, forceAdopt || !pinnedLocally)
  }

  // 订阅 Antigravity 宿主实时 workspace-change 推送：切换项目或点击任意历史对话时毫秒级同步
  if (typeof sidecar.onWorkspaceChange === 'function') {
    sidecar.onWorkspaceChange((uris) => {
      void resolveFromHostUris(uris, !pinnedLocally).catch(() => {})
    })
  }

  // 首屏等待宿主首次推送 workspaceUris（最多等待 900ms，独立打开时快速兜底）
  try {
    let initialUris: string[] = []
    if (typeof sidecar.getWorkspaceUris === 'function') {
      initialUris = await Promise.race([
        sidecar.getWorkspaceUris().catch(() => []),
        new Promise<string[]>((resolve) => window.setTimeout(() => resolve([]), 900)),
      ])
    }
    await resolveFromHostUris(initialUris, true)
  } catch {}

  const getCapabilities = () => ({
    canMessage: Boolean(sidecar.agent?.sendMessage),
    canContext: Boolean(sidecar.ui?.addArtifactComment),
    canOpenLink: true,
  })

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

    if (opts?.newSession && sidecar.agent?.startConversation) {
      try {
        await sidecar.agent.startConversation(clean, opts.label || 'MattSkillsDeck')
        return { ok: true, via: 'new-session' }
      } catch {}
    }

    if (sendMode === 'context' && sidecar.ui?.addArtifactComment) {
      try {
        const label = opts?.label || clean.split(/\r?\n/)[0].slice(0, 48)
        sidecar.ui.addArtifactComment({
          uri: toFileUri(activeCwd || '.'),
          comment: clean,
          pageTitle: label,
          ...(sidecar.conversationId ? { fallbackConversationId: sidecar.conversationId } : {}),
        })
        return { ok: true, via: 'context' }
      } catch {}
    }

    if (sidecar.agent?.sendMessage) {
      try {
        await sidecar.agent.sendMessage(clean, sidecar.conversationId || undefined)
        return { ok: true, via: 'message' }
      } catch {}
    }

    if (sidecar.ui?.addArtifactComment) {
      try {
        sidecar.ui.addArtifactComment({
          uri: toFileUri(activeCwd || '.'),
          comment: clean,
          pageTitle: opts?.label || 'MattSkillsDeck',
        })
        return { ok: true, via: 'context' }
      } catch {}
    }

    const copied = await copyToClipboard(clean)
    return { ok: copied, via: copied ? 'clipboard' : 'failed' }
  }

  const origWindowOpen = window.open?.bind(window)
  const openExternalOrFile = async (target: string): Promise<void> => {
    const raw = String(target || '').trim()
    if (!raw) return
    if (/^https?:\/\//i.test(raw)) {
      try {
        if (origWindowOpen) {
          origWindowOpen(raw, '_blank', 'noopener,noreferrer')
          return
        }
      } catch {}
    }
    if (sidecar.ui?.toggleAuxPane) {
      try {
        sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: toFileUri(raw) })
        return
      } catch {}
    }
    await copyToClipboard(raw)
  }

  window.open = ((url?: string | URL) => {
    if (url) {
      void openExternalOrFile(String(url))
      return null
    }
    return origWindowOpen ? origWindowOpen() : null
  }) as typeof window.open

  const host = {
    async call(method: string, args?: Record<string, unknown>) {
      const cleanArgs = args && typeof args === 'object' ? { ...args } : {}
      if (!cleanArgs.cwd && activeCwd) {
        cleanArgs.cwd = activeCwd
      }
      if (method === 'wf.openPath' && typeof cleanArgs.path === 'string' && cleanArgs.path) {
        await openExternalOrFile(cleanArgs.path)
        return { ok: true }
      }
      const res = await postJson('/api/rpc', { method, args: cleanArgs })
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
      return { active: currentLocale === 'en' ? 'en-US' : 'zh-CN', locale: currentLocale }
    },
    getLocale() {
      return currentLocale
    },
    register(ns: string, dict: Record<string, Record<string, string>>) {
      localeDicts[ns] = dict
    },
    t(key: string, params?: Record<string, unknown>) {
      const lang = currentLocale === 'en' ? 'en' : 'zh'
      let raw = key
      for (const ns of Object.values(localeDicts)) {
        const hit = ns?.[lang]?.[key] ?? ns?.zh?.[key] ?? ns?.en?.[key]
        if (typeof hit === 'string') {
          raw = hit
          break
        }
      }
      if (!params) return raw
      return raw.replace(/\{(\w+)\}/g, (_m, k) => (params[k] !== undefined ? String(params[k]) : `{${k}}`))
    },
    subscribe(fn: () => void) {
      localeListeners.add(fn)
      return () => { localeListeners.delete(fn) }
    },
  }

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
        session: { rename: async () => {} },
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
    openTab: () => {
      notifyOpenPanel()
      return true
    },
    openTabIn: () => {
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
    app: null as any,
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
    getViewMode: () => 'aux_pane',
    getWorkspaceMode: () => (pinnedLocally ? 'pinned' : 'follow'),
    getHostCwd: () => hostCwd,
    getActiveCwd: () => activeCwd,
    setActiveCwd(cwd: string) {
      activeCwd = cwd
      notify()
    },
    getLocale: () => currentLocale,
    setLocale(lang: string) {
      currentLocale = lang === 'en' ? 'en' : 'zh'
      storageShim.setItem(LOCALE_STORAGE_KEY, currentLocale)
      for (const fn of localeListeners) {
        try { fn() } catch {}
      }
      notify()
    },
    deliverPrompt,
    openExternalOrFile,
    async listWorkspaces() {
      return resolveFromHostUris(latestHostUris, false)
    },
    async selectWorkspace(cwd: string) {
      const res = await postJson('/api/workspaces', {
        op: 'select',
        cwd,
        workspaceUris: latestHostUris,
        conversationId: sidecar.conversationId || '',
      })
      const nextHost = typeof res?.hostCwd === 'string' ? res.hostCwd : hostCwd
      pinnedLocally = Boolean(nextHost && !samePath(String(res?.activeCwd || cwd), nextHost))
      return applyWorkspaceSnapshot(res, true)
    },
    async syncToHostWorkspace() {
      pinnedLocally = false
      let uris = latestHostUris
      if (typeof sidecar.getWorkspaceUris === 'function') {
        try {
          uris = await sidecar.getWorkspaceUris()
        } catch {}
      }
      return resolveFromHostUris(uris, true)
    },
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    onInitialPayload(fn: (payload: InitialDeckPayload) => void) {
      payloadListeners.add(fn)
      return () => { payloadListeners.delete(fn) }
    },
    onOpenPanel(fn: () => void) {
      openPanelListeners.add(fn)
      return () => { openPanelListeners.delete(fn) }
    },
  }
}
