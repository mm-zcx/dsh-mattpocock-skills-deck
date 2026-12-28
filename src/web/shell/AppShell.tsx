/**
 * src/web/shell/AppShell.tsx —— 原生模块化 Sidecar 前端应用壳层
 *
 * 严禁在此文件直接 import *.css（样式统一由 src/web/main.tsx 引入），保障 Node 24 测试直载零阻力。
 */

import * as React from 'react'

import type { WebApiClient } from '../api/client.js'
import {
  PREF_KEY_AUTO_INLINE_BAR,
  PREF_KEY_LOCALE,
  PREF_KEY_PANE_BAR_POS,
  PREF_KEY_SEND_MODE,
  serializeAutoInlineBar,
  type LocaleCode,
  type PaneBarPos,
  type SendMode,
} from '../inline/shared-prefs.js'
import {
  canonicalizeWorkspaceCwd,
  summarizeWorkspaceCounts,
  useClientStore,
  type AppTabId,
  type WebClientStore,
} from '../state/store.js'
import type { SyncController } from '../state/sync-controller.js'
import type { DeliverPromptOptions, FeatureTabProps } from './feature-props.js'
import { renderPrompt, tr } from './i18n.js'
import {
  StatusCapsule,
  TabErrorBoundary,
  isEditableElement,
} from './shell-parts.js'
import {
  formatConversationPromptWithTitle,
  type PromptDeliveryOutcome,
  type SidecarHostBridge,
} from './sidecar-host.js'
import {
  LazyBoardFeature,
  LazyChecksFeature,
  LazyMapV2Feature,
  LazySettingsFeature,
  LazySkillsFeature,
} from './tab-loader.js'

export interface AppShellFeatureOverrides {
  readonly board?: React.ComponentType<FeatureTabProps>
  readonly mapV2?: React.ComponentType<FeatureTabProps>
  readonly skills?: React.ComponentType<FeatureTabProps>
  readonly checks?: React.ComponentType<FeatureTabProps>
  readonly settings?: React.ComponentType<FeatureTabProps>
}

export interface AppShellProps {
  readonly store: WebClientStore
  readonly api: WebApiClient
  readonly host: SidecarHostBridge
  readonly sync: SyncController
  readonly featureOverrides?: AppShellFeatureOverrides
}

export function AppShell({
  store,
  api,
  host,
  sync,
  featureOverrides,
}: AppShellProps) {
  const view = useClientStore(store, (s) => s.view)
  const activeBucket = useClientStore(
    store,
    (s) => s.byWorkspace[canonicalizeWorkspaceCwd(s.view.activeCwd)] ?? null,
  )
  const locale = view.prefs.locale
  const activeCwd = view.activeCwd

  const [toast, setToast] = React.useState<string>('')
  const [showPathEditor, setShowPathEditor] = React.useState<boolean>(false)
  const [manualPath, setManualPath] = React.useState<string>('')
  const [prefsOpen, setPrefsOpen] = React.useState<boolean>(false)
  const shellRootRef = React.useRef<HTMLDivElement | null>(null)
  const prefsAnchorRef = React.useRef<HTMLDivElement | null>(null)
  const toastTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  React.useEffect(() => {
    sync.setContainerElement(shellRootRef.current)
  }, [sync])

  React.useEffect(() => {
    if (!prefsOpen || typeof document === 'undefined') return
    const handlePointerDown = (ev: Event) => {
      const target = ev.target as Node | null
      if (prefsAnchorRef.current && target && prefsAnchorRef.current.contains(target)) {
        return
      }
      setPrefsOpen(false)
    }
    const handleDocKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
        setPrefsOpen(false)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleDocKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleDocKeyDown)
    }
  }, [prefsOpen])

  React.useEffect(() => () => {
    if (toastTimerRef.current !== null) globalThis.clearTimeout(toastTimerRef.current)
  }, [])

  const flashToast = React.useCallback((message: string) => {
    setToast(message)
    if (toastTimerRef.current !== null) globalThis.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = globalThis.setTimeout(() => {
      setToast((cur) => (cur === message ? '' : cur))
    }, 2600)
  }, [])

  const trFn = React.useCallback(
    (key: Parameters<typeof tr>[1], vars?: Parameters<typeof tr>[2]) => tr(locale, key, vars),
    [locale],
  )

  const renderPromptFn = React.useCallback(
    (id: Parameters<typeof renderPrompt>[1], vars?: Parameters<typeof renderPrompt>[2]) => renderPrompt(locale, id, vars),
    [locale],
  )

  const deliverPrompt = React.useCallback(
    async (text: string, opts: DeliverPromptOptions = {}): Promise<PromptDeliveryOutcome> => {
      const targetMode = opts.mode && opts.mode !== 'auto' ? opts.mode : view.prefs.sendMode
      if (targetMode === 'new-session') {
        const cleanText = String(text || '').trim()
        if (!cleanText) return { ok: false, via: 'empty' }
        const targetCwd = (opts.cwd || activeCwd || '').trim()
        const cleanTitle = (opts.title || opts.label || '').trim() || 'MattSkillsDeck'
        if (targetCwd) {
          const res = await api.call(
            '/api/v1/shell.startConversation',
            { cwd: targetCwd, message: cleanText, title: cleanTitle },
            { workspaceScoped: false, domain: 'start-conversation', skipReconnectProbe: true },
          )
          if (res.ok) {
            if (res.data.conversationId) {
              host.openConversation?.(res.data.conversationId)
            }
            flashToast(tr(locale, 'toast.newSessionOpened'))
            return { ok: true, via: 'new-session', id: res.data.conversationId }
          }

          const hostCanon = view.hostCwd ? canonicalizeWorkspaceCwd(view.hostCwd) : ''
          const targetCanon = canonicalizeWorkspaceCwd(targetCwd)
          const isCrossProjectBlocked =
            res.error.detail?.reason === 'project_id_not_found'
            || (Boolean(hostCanon) && hostCanon !== targetCanon)

          if (isCrossProjectBlocked) {
            const payloadToCopy = formatConversationPromptWithTitle(cleanText, cleanTitle)
            const copied = host.copyText ? await host.copyText(payloadToCopy) : false
            flashToast(
              locale === 'zh'
                ? (copied
                    ? '未找到目标项目的会话映射，已复制提示词，避免串台到其他项目'
                    : '未找到目标项目的会话映射，且复制提示词失败，避免串台到其他项目')
                : (copied
                    ? 'Target project conversation mapping not found; prompt copied to avoid cross-project mix-up'
                    : 'Target project conversation mapping not found; failed to copy prompt'),
            )
            return { ok: copied, via: copied ? 'clipboard' : 'failed', error: res.error.message }
          }
        }

        const fallback = await host.startConversation(cleanText, cleanTitle)
        if (fallback.ok) flashToast(tr(locale, 'toast.newSessionOpened'))
        return fallback
      }
      if (targetMode === 'context') {
        const res = await host.replaceOrAddContext(text, { label: opts.label, cwd: opts.cwd || activeCwd, commentId: opts.commentId })
        if (res.ok) flashToast(tr(locale, 'toast.injected'))
        return res
      }
      const res = await host.sendMessage(text)
      if (res.ok) flashToast(res.via === 'clipboard' ? tr(locale, 'toast.copiedFallback') : tr(locale, 'toast.injected'))
      return res
    },
    [activeCwd, api, flashToast, host, locale, view.hostCwd, view.prefs.sendMode],
  )

  const handleToggleSendMode = async () => {
    const next: SendMode = view.prefs.sendMode === 'send' ? 'context' : 'send'
    await sync.updatePref(PREF_KEY_SEND_MODE, next)
    flashToast(
      locale === 'zh'
        ? (next === 'send' ? '发送方式：直发对话' : '发送方式：附为待编辑上下文')
        : (next === 'send' ? 'Delivery: Send directly' : 'Delivery: Attach as context'),
    )
  }

  const handleToggleLocale = async () => {
    const next: LocaleCode = locale === 'zh' ? 'en' : 'zh'
    await sync.updatePref(PREF_KEY_LOCALE, next)
  }

  const handleCyclePaneBarPos = async () => {
    const cur = view.prefs.paneBarPos
    const next: PaneBarPos = cur === 'bottom' ? 'top' : cur === 'top' ? 'hidden' : 'bottom'
    await sync.updatePref(PREF_KEY_PANE_BAR_POS, next)
  }

  const handleToggleAutoInlineBar = async () => {
    await sync.updatePref(PREF_KEY_AUTO_INLINE_BAR, serializeAutoInlineBar(!view.prefs.autoInlineBar))
  }

  const handlePickDirectory = async () => {
    const picked = await api.call('/api/v1/shell.pickDirectory', { initialDir: activeCwd || undefined }, { workspaceScoped: false, domain: 'shell-pick' })
    if (picked.ok && !picked.data.cancelled && picked.data.selectedPath) {
      await sync.addManualWorkspace(picked.data.selectedPath)
      setShowPathEditor(false)
      return
    }
    setShowPathEditor((prev) => !prev)
  }

  const handleSubmitManualPath = async (e: React.FormEvent) => {
    e.preventDefault()
    const clean = manualPath.trim()
    if (!clean) return
    await sync.addManualWorkspace(clean)
    setManualPath('')
    setShowPathEditor(false)
  }

  const handleRootKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey || e.altKey) && !isEditableElement(e.target)) {
      return
    }
    if (prefsOpen && e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      setPrefsOpen(false)
    }
  }

  const syncStatusLabel = view.connectionStatus === 'reconnecting' || activeBucket?.syncState === 'reconnecting'
    ? (locale === 'zh' ? '重连中…' : 'Reconnecting…')
    : view.connectionStatus === 'disconnected'
      ? (locale === 'zh' ? '已断开' : 'Disconnected')
      : activeBucket?.syncState === 'loading'
        ? tr(locale, 'list.refreshing')
        : activeBucket?.syncState === 'degraded'
          ? tr(locale, 'list.fallbackMark')
          : (locale === 'zh' ? '已同步' : 'Synced')

  const counts = summarizeWorkspaceCounts(activeBucket)
  const paneBarPos = view.prefs.paneBarPos
  const activeCanon = canonicalizeWorkspaceCwd(activeCwd)
  const matchingActiveWorkspace = activeCanon
    ? view.workspaces.find((w) => canonicalizeWorkspaceCwd(w.cwd) === activeCanon)
    : undefined
  const hasActiveInList = Boolean(matchingActiveWorkspace)
  const selectedWorkspaceValue = matchingActiveWorkspace ? matchingActiveWorkspace.cwd : activeCwd

  const featureProps: FeatureTabProps = {
    store,
    api,
    host,
    sync,
    locale,
    tr: trFn,
    renderPrompt: renderPromptFn,
    activeCwd,
    flashToast,
    deliverPrompt,
    navigateTab: (tab) => store.setActiveTab(tab),
  }

  const BoardComp = featureOverrides?.board ?? LazyBoardFeature
  const MapV2Comp = featureOverrides?.mapV2 ?? LazyMapV2Feature
  const SkillsComp = featureOverrides?.skills ?? LazySkillsFeature
  const ChecksComp = featureOverrides?.checks ?? LazyChecksFeature
  const SettingsComp = featureOverrides?.settings ?? LazySettingsFeature

  const tabs: ReadonlyArray<{ readonly id: AppTabId; readonly label: string }> = [
    { id: 'board', label: tr(locale, 'panel.tabList') },
    { id: 'map-v2', label: `${tr(locale, 'type.map')} V2` },
    { id: 'skills', label: tr(locale, 'panel.tabSkills') },
    { id: 'checks', label: tr(locale, 'panel.tabChecks') },
    { id: 'settings', label: tr(locale, 'cfg.status') },
  ]

  return (
    <div
      ref={shellRootRef}
      className="ms-shell-root"
      data-pane-bar-pos={paneBarPos}
      data-connection-status={view.connectionStatus}
      data-switch-epoch={view.switchEpoch}
      onKeyDown={handleRootKeyDown}
    >
      <header className="ms-topbar">
        <select
          className="ms-ws-select"
          aria-label={locale === 'zh' ? '工作区' : 'Workspace'}
          value={selectedWorkspaceValue}
          onChange={(e) => void sync.switchWorkspace(e.target.value)}
        >
          {view.workspaces.length === 0 && !activeCwd && (
            <option value="">{locale === 'zh' ? '未选择工作区…' : 'Select workspace…'}</option>
          )}
          {activeCwd && !hasActiveInList && <option value={activeCwd}>{activeCwd}</option>}
          {view.workspaces.map((ws) => (
            <option key={ws.cwd} value={ws.cwd}>{ws.name} — {ws.cwd}</option>
          ))}
        </select>

        <button type="button" className={`ms-btn ${view.mode === 'pinned' ? 'is-pinned' : 'is-follow'}`} data-testid="follow-toggle" onClick={() => void sync.syncToHostWorkspace()}>
          {view.mode === 'pinned' ? (locale === 'zh' ? '已固定 · 恢复跟随' : 'Pinned · Follow') : (locale === 'zh' ? '跟随当前' : 'Following')}
        </button>
        <button type="button" className="ms-btn" data-testid="pick-dir-btn" onClick={() => void handlePickDirectory()}>
          {locale === 'zh' ? '切换目录' : 'Dir'}
        </button>
        <span
          className={`ms-sync-badge is-${view.connectionStatus !== 'connected' ? view.connectionStatus : (activeBucket?.syncState ?? 'idle')}`}
          data-testid="sync-status-badge"
          data-sync-state={activeBucket?.syncState ?? 'idle'}
          title={syncStatusLabel}
        >
          <span className="ms-sync-dot" aria-hidden="true" />
          <span className="ms-sync-label">{syncStatusLabel}</span>
        </span>
        <button type="button" className="ms-btn" data-testid="refresh-btn" onClick={() => void sync.refreshCurrent(true)}>
          {tr(locale, 'nav.refresh')}
        </button>

        <div className="ms-prefs-anchor" ref={prefsAnchorRef}>
          <button
            type="button"
            className={`ms-btn is-icon ${prefsOpen ? 'is-active' : ''}`}
            data-testid="prefs-popover-btn"
            aria-expanded={prefsOpen}
            aria-haspopup="dialog"
            aria-label={tr(locale, 'shell.prefsOpen')}
            title={tr(locale, 'shell.prefsOpen')}
            onClick={() => setPrefsOpen((prev) => !prev)}
          >
            <svg className="ms-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <line x1="2.5" y1="4.5" x2="13.5" y2="4.5" />
              <circle cx="5.5" cy="4.5" r="1.5" fill="currentColor" />
              <line x1="2.5" y1="8" x2="13.5" y2="8" />
              <circle cx="10.5" cy="8" r="1.5" fill="currentColor" />
              <line x1="2.5" y1="11.5" x2="13.5" y2="11.5" />
              <circle cx="6.5" cy="11.5" r="1.5" fill="currentColor" />
            </svg>
          </button>

          <div
            className="ms-prefs-popover"
            role="dialog"
            aria-label={tr(locale, 'shell.prefsTitle')}
            hidden={!prefsOpen}
            aria-hidden={!prefsOpen}
            data-testid="prefs-popover"
          >
            <div className="ms-prefs-popover-title">{tr(locale, 'shell.prefsTitle')}</div>
            <div className="ms-prefs-popover-list">
              <button type="button" className={`ms-btn ${view.prefs.sendMode === 'context' ? 'is-active' : ''}`} data-testid="send-mode-btn" onClick={() => void handleToggleSendMode()}>
                {view.prefs.sendMode === 'send' ? (locale === 'zh' ? '直发对话' : 'Send') : (locale === 'zh' ? '附上下文' : 'Context')}
              </button>
              <button type="button" className="ms-btn" data-testid="locale-toggle-btn" onClick={() => void handleToggleLocale()}>
                {locale === 'zh' ? '中' : 'EN'}
              </button>
              <button type="button" className={`ms-btn ${paneBarPos !== 'hidden' ? 'is-active' : ''}`} data-testid="pane-bar-pos-btn" onClick={() => void handleCyclePaneBarPos()}>
                {paneBarPos === 'bottom' ? (locale === 'zh' ? '侧条:底' : 'Bar:Bot') : paneBarPos === 'top' ? (locale === 'zh' ? '侧条:顶' : 'Bar:Top') : (locale === 'zh' ? '侧条:隐' : 'Bar:Off')}
              </button>
              <button type="button" className={`ms-btn ${view.prefs.autoInlineBar ? 'is-active' : ''}`} data-testid="auto-inline-btn" onClick={() => void handleToggleAutoInlineBar()}>
                {view.prefs.autoInlineBar ? (locale === 'zh' ? '中间条:开' : 'Inline:On') : (locale === 'zh' ? '中间条:关' : 'Inline:Off')}
              </button>
            </div>
            <div className="ms-prefs-popover-divider" />
            <div className="ms-prefs-popover-footer">
              <button
                type="button"
                className="ms-btn is-ghost"
                data-testid="prefs-open-settings-btn"
                onClick={() => {
                  store.setActiveTab('settings')
                  setPrefsOpen(false)
                }}
              >
                {tr(locale, 'shell.prefsMoreSettings')}
              </button>
            </div>
          </div>
        </div>
      </header>

      {showPathEditor && (
        <form className="ms-pathbar" onSubmit={(e) => void handleSubmitManualPath(e)}>
          <input className="ms-path-input" value={manualPath} onChange={(e) => setManualPath(e.target.value)} placeholder={locale === 'zh' ? '输入工作区绝对路径…' : 'Enter workspace absolute path…'} />
          <button type="submit" className="ms-btn is-active">{tr(locale, 'switch.confirm')}</button>
        </form>
      )}

      <nav className="ms-tabbar" role="tablist">
        {tabs.map((tab) => (
          <button key={tab.id} type="button" role="tab" aria-selected={view.activeTab === tab.id} className={`ms-tab ${view.activeTab === tab.id ? 'is-active' : ''}`} data-tab-id={tab.id} onClick={() => store.setActiveTab(tab.id)}>
            {tab.label}
          </button>
        ))}
      </nav>

      {paneBarPos === 'top' && activeCwd && (
        <aside className="ms-pane-bar is-top" data-testid="sidebar-status-capsule">
          <StatusCapsule counts={counts} locale={locale} onNavigate={(tab, qf) => { if (qf && activeCwd) store.updateWorkspaceDraft(activeCwd, { quickFilter: qf }); store.setActiveTab(tab) }} onRefresh={() => void sync.refreshCurrent(true)} />
        </aside>
      )}

      <main className="ms-main">
        {!activeCwd ? (
          <div className="ms-empty-state" data-testid="empty-workspace">
            <h3>{locale === 'zh' ? 'MattSkillsDeck 已就绪' : 'MattSkillsDeck Ready'}</h3>
            <p className="ms-muted-text">{locale === 'zh' ? '请选择或打开一个工作区目录以加载任务板与环境检查。' : 'Select or open a workspace folder to load the board and environment checks.'}</p>
          </div>
        ) : (
          <TabErrorBoundary resetKey={`${activeCwd}:${view.activeTab}`} title={tr(locale, 'panel.snapErr')} retryLabel={tr(locale, 'pr.retry')}>
            <React.Suspense fallback={<div className="ms-loading">{tr(locale, 'panel.loading')}</div>}>
              {view.activeTab === 'board' && <BoardComp {...featureProps} />}
              {view.activeTab === 'map-v2' && <MapV2Comp {...featureProps} />}
              {view.activeTab === 'skills' && <SkillsComp {...featureProps} />}
              {view.activeTab === 'checks' && <ChecksComp {...featureProps} />}
              {view.activeTab === 'settings' && <SettingsComp {...featureProps} />}
            </React.Suspense>
          </TabErrorBoundary>
        )}
      </main>

      {paneBarPos === 'bottom' && activeCwd && (
        <footer className="ms-pane-bar is-bottom" data-testid="sidebar-status-capsule">
          <StatusCapsule counts={counts} locale={locale} onNavigate={(tab, qf) => { if (qf && activeCwd) store.updateWorkspaceDraft(activeCwd, { quickFilter: qf }); store.setActiveTab(tab) }} onRefresh={() => void sync.refreshCurrent(true)} />
        </footer>
      )}

      {toast && <div className="ms-toast" role="status" data-testid="shell-toast">{toast}</div>}
    </div>
  )
}
