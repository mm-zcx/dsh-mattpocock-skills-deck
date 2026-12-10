/**
 * src/web/shell/sidecar-host.ts —— Antigravity `window.sidecar.*` 原生宿主交互桥
 */

import {
  decodeWorkspaceUri,
  decodeWorkspaceUriList,
  formatConversationPromptWithTitle,
  toFileUri,
} from './uri-utils.js'

export {
  decodeWorkspaceUri,
  decodeWorkspaceUriList,
  formatConversationPromptWithTitle,
  toFileUri,
}

export const WORKSPACE_INIT_TIMEOUT_MS = 900

export interface SidecarWindowAgentApi {
  sendMessage?: (message: string, convId?: string | null) => Promise<unknown>
  startConversation?: (message: string, title?: string) => Promise<unknown>
  getConversationMetadata?: (convId?: string | null) => Promise<unknown>
}

export interface SidecarWindowUiApi {
  toggleAuxPane?: (request: Record<string, unknown>) => void
  toggleConversation?: (convId: string, options?: Record<string, unknown>) => void
  closeConversation?: () => void
  addArtifactComment?: (payload: Record<string, unknown>) => void
  replaceArtifactComment?: (payload: Record<string, unknown>) => void
  onArtifactCommentRemoved?: (listener: (id: string) => void) => () => void
  setTabTitle?: (title: string | null) => void
}

export interface SidecarWindowApi {
  conversationId?: string | null
  fetch?: (url: string, options?: RequestInit) => Promise<Response>
  getWorkspaceUris?: () => Promise<string[]>
  onWorkspaceChange?: (listener: (uris: string[]) => void) => () => void
  agent?: SidecarWindowAgentApi
  ui?: SidecarWindowUiApi
  auth?: { requestCredentialRefresh?: () => void }
}

export interface SidecarHostCapabilities {
  readonly canMessage: boolean
  readonly canContext: boolean
  readonly canReplaceContext: boolean
  readonly canNewSession: boolean
  readonly canOpenFile: boolean
  readonly hasHostBridge: boolean
}

export interface ContextCommentOptions {
  readonly label?: string
  readonly cwd?: string
  readonly commentId?: string
  readonly selection?: string
  readonly sidecarViewLink?: string
}

export interface PromptDeliveryOutcome {
  readonly ok: boolean
  readonly via: 'message' | 'replace-context' | 'add-context' | 'new-session' | 'clipboard' | 'empty' | 'failed'
  readonly id?: string
  readonly error?: string
}

export interface SidecarHostBridgeOptions {
  readonly sidecarApi?: SidecarWindowApi | null
  readonly initTimeoutMs?: number
  readonly windowOpen?: (url: string, target?: string, features?: string) => unknown
  readonly clipboardWrite?: (text: string) => Promise<boolean>
}

export interface SidecarHostBridge {
  getConversationId(): string | null
  getCapabilities(): SidecarHostCapabilities
  initWorkspaces(timeoutMs?: number): Promise<string[]>
  subscribeWorkspaceChanges(listener: (paths: string[], rawUris: string[]) => void): () => void
  setTabTitle(projectName: string | null): void
  openFile(uriOrPath: string): boolean
  openExternal(url: string): boolean
  openConversation(conversationId: string): boolean
  copyText?(text: string): Promise<boolean>
  sendMessage(text: string): Promise<PromptDeliveryOutcome>
  replaceOrAddContext(text: string, opts?: ContextCommentOptions): Promise<PromptDeliveryOutcome>
  startConversation(text: string, title?: string): Promise<PromptDeliveryOutcome>
  getActiveContextCommentId(): string | null
  dispose(): void
}

function resolveDefaultSidecarApi(): SidecarWindowApi {
  if (typeof window === 'undefined') return {}
  const win = window as Window & { sidecar?: SidecarWindowApi }
  return win.sidecar && typeof win.sidecar === 'object' ? win.sidecar : {}
}

async function defaultClipboardWrite(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {}
  try {
    if (typeof document !== 'undefined' && document.body) {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
      document.body.removeChild(ta)
      return Boolean(ok)
    }
  } catch {}
  return false
}

export function createSidecarHostBridge(options: SidecarHostBridgeOptions = {}): SidecarHostBridge {
  const sidecar = options.sidecarApi ?? resolveDefaultSidecarApi()
  const defaultTimeoutMs = options.initTimeoutMs ?? WORKSPACE_INIT_TIMEOUT_MS
  const writeClipboard = options.clipboardWrite ?? defaultClipboardWrite

  let activeCommentId: string | null = null
  let commentSeq = 0
  let disposed = false

  const offRemoved =
    typeof sidecar.ui?.onArtifactCommentRemoved === 'function'
      ? sidecar.ui.onArtifactCommentRemoved((removedId) => {
          if (removedId && removedId === activeCommentId) activeCommentId = null
        })
      : () => {}

  return {
    getConversationId() {
      return typeof sidecar.conversationId === 'string' && sidecar.conversationId.trim()
        ? sidecar.conversationId.trim()
        : null
    },
    getCapabilities() {
      return {
        canMessage: typeof sidecar.agent?.sendMessage === 'function',
        canContext: typeof sidecar.ui?.addArtifactComment === 'function',
        canReplaceContext: typeof sidecar.ui?.replaceArtifactComment === 'function',
        canNewSession: typeof sidecar.agent?.startConversation === 'function',
        canOpenFile: typeof sidecar.ui?.toggleAuxPane === 'function',
        hasHostBridge: Boolean(sidecar.fetch || sidecar.getWorkspaceUris || sidecar.agent?.sendMessage || sidecar.ui?.addArtifactComment),
      }
    },
    async initWorkspaces(timeoutMs = defaultTimeoutMs): Promise<string[]> {
      if (disposed || typeof sidecar.getWorkspaceUris !== 'function') return []
      let timerId: ReturnType<typeof setTimeout> | null = null
      try {
        const rawUris = await Promise.race([
          sidecar.getWorkspaceUris().catch(() => [] as string[]),
          new Promise<string[]>((resolve) => {
            timerId = globalThis.setTimeout(() => resolve([]), Math.max(1, timeoutMs))
          }),
        ])
        return Array.isArray(rawUris) ? decodeWorkspaceUriList(rawUris) : []
      } finally {
        if (timerId !== null) globalThis.clearTimeout(timerId)
      }
    },
    subscribeWorkspaceChanges(listener) {
      if (disposed || typeof sidecar.onWorkspaceChange !== 'function') return () => {}
      return sidecar.onWorkspaceChange((uris) => {
        const rawList = Array.isArray(uris) ? uris : []
        listener(decodeWorkspaceUriList(rawList), rawList)
      })
    },
    setTabTitle(projectName) {
      if (disposed || typeof sidecar.ui?.setTabTitle !== 'function') return
      const clean = typeof projectName === 'string' ? projectName.trim() : ''
      sidecar.ui.setTabTitle(clean || null)
    },
    openFile(uriOrPath) {
      const clean = String(uriOrPath || '').trim()
      if (!clean || typeof sidecar.ui?.toggleAuxPane !== 'function') return false
      sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: toFileUri(clean) })
      return true
    },
    openExternal(url) {
      const clean = String(url || '').trim()
      if (!/^https?:\/\//i.test(clean)) return false
      const openFn = options.windowOpen ?? (typeof window !== 'undefined' && typeof window.open === 'function' ? window.open.bind(window) : null)
      if (!openFn) return false
      try {
        openFn(clean, '_blank', 'noopener,noreferrer')
        return true
      } catch {
        return false
      }
    },
    openConversation(conversationId) {
      const clean = String(conversationId || '').trim()
      if (disposed || !clean || typeof sidecar.ui?.toggleConversation !== 'function') return false
      try {
        sidecar.ui.toggleConversation(clean)
        return true
      } catch {
        return false
      }
    },
    async copyText(text) {
      const clean = String(text || '')
      if (!clean.trim()) return false
      return writeClipboard(clean)
    },
    async sendMessage(text) {
      const clean = String(text || '').trim()
      if (!clean) return { ok: false, via: 'empty' }
      if (typeof sidecar.agent?.sendMessage === 'function') {
        try {
          const convId = typeof sidecar.conversationId === 'string' && sidecar.conversationId ? sidecar.conversationId : undefined
          await sidecar.agent.sendMessage(clean, convId)
          return { ok: true, via: 'message' }
        } catch (err) {
          return { ok: false, via: 'failed', error: err instanceof Error ? err.message : String(err) }
        }
      }
      const copied = await writeClipboard(clean)
      return { ok: copied, via: copied ? 'clipboard' : 'failed' }
    },
    async replaceOrAddContext(text, opts = {}) {
      const clean = String(text || '').trim()
      if (!clean) return { ok: false, via: 'empty' }
      const pageTitle = (opts.label && opts.label.trim()) || clean.split(/\r?\n/, 1)[0].slice(0, 48) || 'MattSkillsDeck'
      const uri = toFileUri(opts.cwd || '.')
      const convId = typeof sidecar.conversationId === 'string' && sidecar.conversationId ? sidecar.conversationId : undefined

      if (activeCommentId && typeof sidecar.ui?.replaceArtifactComment === 'function') {
        try {
          sidecar.ui.replaceArtifactComment({
            id: activeCommentId,
            uri,
            comment: clean,
            pageTitle,
            ...(opts.selection !== undefined ? { selection: opts.selection } : {}),
            ...(opts.sidecarViewLink !== undefined ? { sidecarViewLink: opts.sidecarViewLink } : {}),
          })
          return { ok: true, via: 'replace-context', id: activeCommentId }
        } catch {
          activeCommentId = null
        }
      }
      if (typeof sidecar.ui?.addArtifactComment === 'function') {
        try {
          commentSeq += 1
          const nextId = (opts.commentId && opts.commentId.trim()) || `matt-deck-ctx-${commentSeq}`
          sidecar.ui.addArtifactComment({
            id: nextId,
            uri,
            comment: clean,
            pageTitle,
            ...(opts.selection !== undefined ? { selection: opts.selection } : {}),
            ...(opts.sidecarViewLink !== undefined ? { sidecarViewLink: opts.sidecarViewLink } : {}),
            ...(convId ? { fallbackConversationId: convId } : {}),
          })
          activeCommentId = nextId
          return { ok: true, via: 'add-context', id: nextId }
        } catch (err) {
          return { ok: false, via: 'failed', error: err instanceof Error ? err.message : String(err) }
        }
      }
      const copied = await writeClipboard(clean)
      return { ok: copied, via: copied ? 'clipboard' : 'failed' }
    },
    async startConversation(text, title) {
      const clean = String(text || '').trim()
      if (!clean) return { ok: false, via: 'empty' }
      const cleanTitle = typeof title === 'string' && title.trim() ? title.trim() : 'MattSkillsDeck'
      const formatted = formatConversationPromptWithTitle(clean, cleanTitle)
      if (typeof sidecar.agent?.startConversation === 'function') {
        try {
          await sidecar.agent.startConversation(formatted, cleanTitle)
          return { ok: true, via: 'new-session' }
        } catch (err) {
          return { ok: false, via: 'failed', error: err instanceof Error ? err.message : String(err) }
        }
      }
      const copied = await writeClipboard(formatted)
      return { ok: copied, via: copied ? 'clipboard' : 'failed' }
    },
    getActiveContextCommentId: () => activeCommentId,
    dispose() {
      disposed = true
      try { offRemoved() } catch {}
      activeCommentId = null
    },
  }
}
